/**
 * Browser-side PowerPoint (`.pptx`) importer.
 *
 * Parses OOXML presentation XML, theme colors/fonts, slides, text/lists,
 * shapes, connectors, tables (including merged cells), native charts
 * (`<x-chart>`), embedded images, audio/video media, transitions, and speaker
 * notes directly into native `Slide` models plus pending media assets and
 * user-facing summary notes.
 */

import {
  BASIC_FACES,
  chartFitsLimits,
  countMarks,
  normalizeChartSpec,
  normalizeRuns,
  parseChartNumber,
  runsLength,
  runsText,
  sliceRuns,
  LIMITS,
  formatFamilies,
  isSlideHref,
  oneLine,
  tidyAlt,
  canLinkNode,
  type ChartKind,
  type ChartNode,
  type ChartSeriesSpec,
  type ChartSpec,
  type ConnectorNode,
  type Crop,
  type HeadKind,
  type ImageNode,
  type ListNode,
  type Run,
  type ShapeKind,
  type ShapeNode,
  type Slide,
  type SlideNode,
  type StyleMap,
  type TableCell,
  type TableNode,
  type TableRow,
  type TextNode,
  type TextTabStop,
} from '@openartifactsai/slides-core';
import type { ImportMessage, ReportLoss } from './import-messages.ts';
import { DeckImportError, pageNames, type PageNames, type ImportedAsset, type ImportedDeck, type ImportedLayout, type ImportSummaryNote } from './import-model.ts';
import { allByLocal, firstByLocal, localChildren, parseXml, readRels, type RelEntry } from './presentation-xml.ts';
import { namedColor, readColorNode, USUAL_NAMES, withColorMap, type ThemePalette } from './presentation-colors.ts';
import { presentationComments } from './presentation-comments.ts';
import { shapeFill, shapeLine } from './presentation-paint.ts';
import {
  boldByDefault, boxSeatStyle, cellPadding, fromLevels, levelOf, pointsOf, shapeSeat, sideOf, sizeByDefault, textLevels, textSeat, type Side,
} from './presentation-text.ts';
import { objectTimings, slidePlayback } from './presentation-playback.ts';
import { importSize } from './import-size.ts';
import { relatedPart, placeholder, placeholderDefaults, showMaster, slideTemplates, type PresentationPart } from './presentation-layouts.ts';
import { isOleCompoundFile, ZipArchive, ZipReadError } from './zip-read.ts';

export { DeckImportError as PptxImportError } from './import-model.ts';

const EMU_PER_INCH = 914400;
const MAX_IMPORT_SLIDES = LIMITS.slides;

function mimeForExt(name: string): { mime: string; kind: 'image' | 'video' | 'sound' } | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'png':
      return { mime: 'image/png', kind: 'image' };
    case 'jpg':
    case 'jpeg':
      return { mime: 'image/jpeg', kind: 'image' };
    case 'gif':
      return { mime: 'image/gif', kind: 'image' };
    case 'webp':
      return { mime: 'image/webp', kind: 'image' };
    case 'svg':
      return { mime: 'image/svg+xml', kind: 'image' };
    case 'mp4':
    case 'm4v':
      return { mime: 'video/mp4', kind: 'video' };
    case 'webm':
      return { mime: 'video/webm', kind: 'video' };
    case 'mov':
      return { mime: 'video/quicktime', kind: 'video' };
    case 'mp3':
      return { mime: 'audio/mpeg', kind: 'sound' };
    case 'wav':
      return { mime: 'audio/wav', kind: 'sound' };
    case 'm4a':
      return { mime: 'audio/mp4', kind: 'sound' };
    default:
      return null;
  }
}

async function readTheme(zip: ZipArchive, path?: string): Promise<ThemePalette> {
  const palette: ThemePalette = {
    colors: {
      dk1: '#141413',
      lt1: '#ffffff',
      dk2: '#333333',
      lt2: '#f4f4f2',
      accent1: '#257de0',
      accent2: '#f47230',
      accent3: '#00b894',
      accent4: '#f2a600',
      accent5: '#6a4ce2',
      accent6: '#ec4647',
    },
    names: USUAL_NAMES,
    fills: [],
    backdrops: [],
    lines: [],
  };
  const themePath = path ?? zip.list('ppt/theme/').find((p) => p.endsWith('.xml'));
  if (!themePath) return palette;
  const xml = await zip.readText(themePath);
  if (!xml) return palette;
  const doc = parseXml(xml);
  const clrScheme = firstByLocal(doc, 'clrScheme');
  if (clrScheme) {
    for (const child of localChildren(clrScheme)) {
      const hex = readColorNode(child, palette);
      if (hex) palette.colors[child.localName] = hex;
    }
  }
  const entries = (name: string): Element[] => {
    const list = firstByLocal(doc, name);
    return list ? localChildren(list) : [];
  };
  palette.fills = entries('fillStyleLst');
  palette.backdrops = entries('bgFillStyleLst');
  palette.lines = entries('lnStyleLst');
  const major = firstByLocal(doc, 'majorFont');
  const minor = firstByLocal(doc, 'minorFont');
  palette.headingFont = major ? (firstByLocal(major, 'latin')?.getAttribute('typeface') ?? undefined) : undefined;
  palette.bodyFont = minor ? (firstByLocal(minor, 'latin')?.getAttribute('typeface') ?? undefined) : undefined;
  return palette;
}

interface Coordinates {
  sx: number;
  sy: number;
  left: number;
  top: number;
}

function groupSpace(group: Element, parent: Coordinates): Coordinates {
  const props = localChildren(group, 'grpSpPr')[0];
  const xfrm = props && firstByLocal(props, 'xfrm');
  if (!xfrm) return parent;
  const box = readXfrm(props, parent);
  const offset = firstByLocal(xfrm, 'chOff');
  const extent = firstByLocal(xfrm, 'chExt');
  const w = Number(extent?.getAttribute('cx'));
  const h = Number(extent?.getAttribute('cy'));
  if (!box || !(w > 0 && h > 0)) return parent;
  const sx = box.w / w;
  const sy = box.h / h;
  return { sx, sy, left: box.x - sx * Number(offset?.getAttribute('x') ?? 0), top: box.y - sy * Number(offset?.getAttribute('y') ?? 0) };
}

function readXfrm(
  el: Element,
  { sx, sy, left, top }: Coordinates,
): { x: number; y: number; w: number; h: number; rot?: number; flipH?: boolean; flipV?: boolean } | null {
  const xfrm = firstByLocal(el, 'xfrm');
  if (!xfrm) return null;
  const off = firstByLocal(xfrm, 'off');
  const ext = firstByLocal(xfrm, 'ext');
  if (!off || !ext) return null;
  const x = Math.round(left + Number(off.getAttribute('x') ?? 0) * sx);
  const y = Math.round(top + Number(off.getAttribute('y') ?? 0) * sy);
  const w = Math.max(4, Math.round(Number(ext.getAttribute('cx') ?? 0) * sx));
  const h = Math.max(4, Math.round(Number(ext.getAttribute('cy') ?? 0) * sy));
  const rotRaw = xfrm.getAttribute('rot');
  const rot = rotRaw ? Math.round(Number(rotRaw) / 60000) : undefined;
  const flipH = xfrm.getAttribute('flipH') === '1' || xfrm.getAttribute('flipH') === 'true';
  const flipV = xfrm.getAttribute('flipV') === '1' || xfrm.getAttribute('flipV') === 'true';
  return { x, y, w, h, ...(rot ? { rot } : {}), ...(flipH ? { flipH } : {}), ...(flipV ? { flipV } : {}) };
}

/** Source rectangles trim a fraction of each edge of the full bitmap.
 * Convert these to zoom and position independently for both axes. */
function pictureCrop(picture: Element, warn: ReportLoss): Crop | undefined {
  const rect = firstByLocal(picture, 'srcRect');
  if (!rect) return;
  const edge = (key: string): number => {
    const raw = rect.getAttribute(key) ?? '0';
    return raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw) / 100000;
  };
  const left = edge('l'), right = edge('r'), top = edge('t'), bottom = edge('b');
  if (![left, right, top, bottom].some(value => value !== 0)) return;
  if (![left, right, top, bottom].every(value => Number.isFinite(value) && value >= 0) ||
      left + right > 0.98 || top + bottom > 0.98) {
    warn('style');
    return;
  }
  warn('crop');
  const position = (start: number, end: number) => start + end ? 100 * start / (start + end) : 50;
  return {
    zoom: 1 / (1 - left - right), down: 1 / (1 - top - bottom),
    x: position(left, right), y: position(top, bottom),
  };
}

function mapPresetShape(prst: string | null): ShapeKind {
  switch (prst) {
    case 'roundRect':
      return 'rounded';
    case 'ellipse':
      return 'ellipse';
    case 'diamond':
      return 'diamond';
    case 'rightArrow':
      return 'arrow-right';
    case 'leftArrow':
      return 'arrow-left';
    case 'upArrow':
      return 'arrow-up';
    case 'downArrow':
      return 'arrow-down';
    case 'line':
    case 'straightConnector1':
      return 'line';
    default:
      return 'rect';
  }
}

/** The corners of a rounded rectangle, as far as its yellow handle was dragged: a share of its shorter side. */
function cornerRadius(props: Element, box: { w: number; h: number }): number {
  const own = allByLocal(props, 'gd').find(guide => guide.getAttribute('name') === 'adj')?.getAttribute('fmla');
  const share = Number(own?.match(/^val (\d+)$/)?.[1] ?? 16667);
  return Math.round(Math.min(box.w, box.h) * Math.min(share, 50000) / 100000);
}

function readHeadKind(el: Element | null): HeadKind {
  const t = el?.getAttribute('type') ?? 'none';
  if (t === 'triangle' || t === 'stealth') return 'filled';
  if (t === 'arrow') return 'open';
  if (t === 'oval') return 'dot';
  if (t === 'diamond') return 'diamond';
  return 'none';
}

/** Resolve theme references before comparing a run with the rest of its text box. */
function familyFor(
  name: string | undefined, theme: ThemePalette, replaced: (from: string, to: string) => void,
): string | undefined {
  const face = (name === '+mj-lt' ? theme.headingFont : name === '+mn-lt' ? theme.bodyFont : name)?.trim();
  if (!face) return;
  const known = BASIC_FACES.find(candidate => candidate.toLowerCase() === face.toLowerCase());
  if (known) return formatFamilies([known]);
  const fallback = /mono|courier|consolas|menlo/i.test(face) ? 'Courier New'
    : /cambria|garamond|baskerville|^times\b|palatino|\bserif$/i.test(face) && !/sans[ -]serif/i.test(face)
      ? 'Times New Roman' : 'Arial';
  replaced(face, fallback);
  return formatFamilies([fallback]);
}

/** Keep addresses before decorative marks when a text element is too complex. */
function fitParagraphs(items: Array<{ runs: Run[] }>, warn: ReportLoss): Run[] {
  let available: number = LIMITS.textChars;
  for (const [i, item] of items.entries()) {
    if (i && available > 0) available--;
    if (runsLength(item.runs) > available) {
      const clipped = sliceRuns(item.runs, 0, available);
      const last = clipped.at(-1);
      if (last && /[\ud800-\udbff]$/.test(last.text)) last.text = last.text.slice(0, -1);
      item.runs = clipped;
      items.length = i + (clipped.length ? 1 : 0);
      warn('complex');
      break;
    }
    available -= runsLength(item.runs);
  }

  const runs = items.flatMap(item => item.runs);
  if (countMarks(runs) > LIMITS.inlineMarks) {
    warn('longText');
    const links = runs.filter(run => run.marks?.href).length;
    let spare = Math.max(0, LIMITS.inlineMarks - links);
    let kept = 0;
    for (const run of runs) {
      if (!run.marks) continue;
      const href = run.marks.href;
      if (href && ++kept > LIMITS.inlineMarks) {
        warn('links');
        delete run.marks;
        continue;
      }
      const cost = countMarks([run]) - (href ? 1 : 0);
      if (cost <= spare) spare -= cost;
      else if (href) run.marks = { href };
      else delete run.marks;
    }
    for (const item of items) item.runs = normalizeRuns(item.runs);
  }
  return items.flatMap(({ runs }, i) => i ? [{ text: '\n' }, ...runs] : runs);
}

function extractParagraphs(
  txBody: Element,
  theme: ThemePalette,
  rels: Map<string, RelEntry>,
  sizeOf: (points: number) => number,
  /** The size in points and the color of words of a level that state none. Without a color they take that of the slide. */
  usual: (level: number) => { points: number; color?: string },
  warn: ReportLoss,
  family: (name: string | undefined) => string | undefined,
  defaultFont?: string,
  shapeLink?: string | null,
): { runs: Run[]; fontFamily?: string; fontSize?: number; color?: string; align?: Side; isList?: 'ul' | 'ol'; items?: Array<{ runs: Run[] }> } {
  const ps = localChildren(txBody, 'p');
  const items: Array<{ runs: Run[] }> = [];
  let firstFamily: string | undefined;
  let firstSize: number | undefined;
  let firstAlign: Side | undefined;
  let listKind: 'ul' | 'ol' | undefined;
  const painted: Array<{ run: Run; color?: string; stated: boolean }> = [];

  ps.forEach(p => {
    const pPr = localChildren(p, 'pPr')[0];
    if (pPr) {
      if (firstByLocal(pPr, 'buFont') || firstByLocal(pPr, 'buBlip') || firstByLocal(pPr, 'buClr')) warn('text');
      if (firstByLocal(pPr, 'buAutoNum')) listKind = 'ol';
      else if (firstByLocal(pPr, 'buChar')) listKind = listKind ?? 'ul';
    }

    const paragraphFont = (pPr && firstByLocal(pPr, 'latin')?.getAttribute('typeface')) || defaultFont;
    const paragraphWords = pPr && localChildren(pPr, 'defRPr')[0];
    const normal = usual(levelOf(pPr));
    const paragraphSize = pointsOf(paragraphWords) || normal.points;
    const paragraphFill = paragraphWords && localChildren(paragraphWords, 'solidFill')[0];
    const pRuns: Run[] = [];
    for (const child of localChildren(p)) {
      if (child.localName === 'fld' && /^(datetime|date)/i.test(child.getAttribute('type') ?? '')) warn('date');
      if (child.localName === 'r' || child.localName === 'fld') {
        const t = localChildren(child, 't')[0]?.textContent ?? '';
        if (!t) continue;
        const rPr = localChildren(child, 'rPr')[0];
        const marks: NonNullable<Run['marks']> = {};
        const face = family((rPr && firstByLocal(rPr, 'latin')?.getAttribute('typeface')) || paragraphFont);
        firstFamily ??= face;
        if (face && face !== firstFamily) marks.look = { 'font-family': face };
        const size = sizeOf(pointsOf(rPr) || paragraphSize);
        firstSize ??= size;
        if (size !== firstSize) (marks.look ??= {})['font-size'] = `${size}px`;
        const stated = readColorNode((rPr && localChildren(rPr, 'solidFill')[0]) ?? paragraphFill ?? null, theme);
        if (rPr) {
          if (/^(1|true)$/.test(rPr.getAttribute('b') ?? '')) marks.b = true;
          if (/^(1|true)$/.test(rPr.getAttribute('i') ?? '')) marks.i = true;
          if (rPr.getAttribute('u') && rPr.getAttribute('u') !== 'none') marks.u = true;
          const baseline = Number(rPr.getAttribute('baseline'));
          if (baseline > 0) marks.sup = true;
          if (baseline < 0) marks.sub = true;
          const highlight = readColorNode(firstByLocal(rPr, 'highlight'), theme);
          if (highlight) (marks.look ??= {}).background = highlight;
          const strike = rPr.getAttribute('strike');
          if (strike && strike !== 'noStrike') (marks.look ??= {})['text-decoration-line'] = 'line-through';
          if (rPr.getAttribute('cap') === 'small') (marks.look ??= {})['font-variant-caps'] = 'small-caps';
          if (rPr.getAttribute('cap') === 'all') (marks.look ??= {})['text-transform'] = 'uppercase';
          const hlink = localChildren(rPr, 'hlinkClick')[0];
          const rId = hlink?.getAttribute('r:id') ?? hlink?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
          if (rId && rId !== shapeLink) {
            const rel = rels.get(rId);
            if (rel?.external && isSlideHref(rel.target)) marks.href = rel.target;
            else warn('links');
          }
        }
        const run: Run = Object.keys(marks).length > 0 ? { text: t, marks } : { text: t };
        pRuns.push(run);
        if (t.trim()) painted.push({ run, color: stated ?? normal.color, stated: Boolean(stated) });
      } else if (child.localName === 'oMath' || child.localName === 'oMathPara' || child.localName === 'm') {
        const text = allByLocal(child, 't').map(t => t.textContent).join('');
        if (text) pRuns.push({ text });
        warn('equation');
      } else if (child.localName === 'br') {
        pRuns.push({ text: '\n' });
      }
    }

    if (!pRuns.length) return;
    if (!items.length) firstAlign = sideOf(pPr);
    items.push({ runs: pRuns });
  });

  // The box takes the color of the words that state none. Those with another keep it to themselves.
  const { color } = painted.find(words => !words.stated) ?? painted[0] ?? usual(1);
  const text = namedColor('tx1', theme);
  for (const { run, color: own = text } of painted) {
    if (own !== (color ?? text)) run.marks = { ...run.marks, color: own };
  }
  for (const item of items) item.runs = normalizeRuns(item.runs);

  return {
    runs: fitParagraphs(items, warn),
    ...(firstFamily ? { fontFamily: firstFamily } : {}),
    ...(firstSize !== undefined ? { fontSize: firstSize } : {}),
    ...(color !== undefined ? { color } : {}),
    ...(firstAlign !== undefined ? { align: firstAlign } : {}),
    ...(listKind && items.length > 1 ? { isList: listKind, items } : {}),
  };
}

function textLayout(body: Element, scale: number, warn: ReportLoss): Pick<TextNode, 'columns' | 'tabs'> {
  const props = localChildren(body, 'bodyPr')[0];
  const result: Pick<TextNode, 'columns' | 'tabs'> = {};
  const count = Number(props?.getAttribute('numCol'));
  if (count > 1) {
    const gap = Math.round(Number(props?.getAttribute('spcCol') ?? 0) * scale);
    if (Number.isInteger(count) && count <= 8 && gap >= 0 && gap <= 400) result.columns = { count, gap };
    else warn('columns');
  }
  const tabs: TextTabStop[] = [];
  for (const stop of allByLocal(body, 'tab')) {
    const at = Math.round(Number(stop.getAttribute('pos')) * scale);
    const align = stop.getAttribute('algn');
    if (!at || at < 0 || at > 10000 || tabs.length >= 16) {
      warn('tabs');
      continue;
    }
    const to = align === 'ctr' ? 'c' : align === 'dec' ? 'd' : align === 'r' ? 'r' : undefined;
    if (!tabs.some(tab => tab.at === at)) tabs.push({ at, to });
  }
  if (tabs.length) result.tabs = tabs;
  return result;
}

function tableSpan(cell: Element, name: 'gridSpan' | 'rowSpan', room: number, warn: ReportLoss): number {
  const span = Number(cell.getAttribute(name) ?? 1);
  if (Number.isInteger(span) && span >= 1 && span <= room) return span;
  warn('table');
  return 1;
}

/** A chart cache can skip blank cells and store its points in any order. */
function chartCells(cache: Element, series: number): string[] | null {
  const points = allByLocal(cache, 'pt');
  const total = Number(firstByLocal(cache, 'ptCount')?.getAttribute('val'));
  if (!Number.isSafeInteger(total) || total < 0 || !chartFitsLimits(Math.max(1, total, points.length), series)) return null;
  const cells: string[] = Array(total).fill('');
  for (const [n, point] of points.entries()) {
    const index = Number(point.getAttribute('idx') ?? n);
    if (!Number.isSafeInteger(index) || index < 0 || !chartFitsLimits(index + 1, series)) return null;
    while (cells.length <= index) cells.push('');
    cells[index] = firstByLocal(point, 'v')?.textContent?.trim() ?? '';
  }
  return cells;
}

function readChartXml(xml: string, theme: ThemePalette, warn: ReportLoss): ChartSpec | null {
  const doc = parseXml(xml);
  const colors = withColorMap(theme, doc);
  const plotArea = firstByLocal(doc, 'plotArea');
  if (!plotArea) return null;

  const chartKindTag = localChildren(plotArea).find((el) => el.localName.endsWith('Chart'));
  if (!chartKindTag) return null;

  let kind: ChartKind = 'column';
  let stack: 'stacked' | 'percent' | undefined;
  let radar: 'lines' | 'filled' | undefined;

  switch (chartKindTag.localName) {
    case 'barChart':
    case 'bar3DChart': {
      const dir = firstByLocal(chartKindTag, 'barDir')?.getAttribute('val');
      kind = dir === 'bar' ? 'bar' : 'column';
      const grouping = firstByLocal(chartKindTag, 'grouping')?.getAttribute('val');
      if (grouping === 'stacked') stack = 'stacked';
      else if (grouping === 'percentStacked') stack = 'percent';
      break;
    }
    case 'lineChart':
    case 'line3DChart':
      kind = 'line';
      break;
    case 'areaChart':
    case 'area3DChart':
      kind = 'area';
      break;
    case 'pieChart':
    case 'pie3DChart':
      kind = 'pie';
      break;
    case 'doughnutChart':
      kind = 'doughnut';
      break;
    case 'scatterChart':
    case 'bubbleChart':
      kind = 'scatter';
      break;
    case 'radarChart':
      kind = 'line';
      radar = 'lines';
      break;
    default:
      warn('chartDetail');
  }

  const titleEl = firstByLocal(doc, 'title');
  const titleText = titleEl
    ? allByLocal(titleEl, 't')
        .map((t) => t.textContent ?? '')
        .join('')
        .trim()
    : undefined;

  const serEls = localChildren(chartKindTag, 'ser');
  if (!chartFitsLimits(1, serEls.length)) return null;
  let categories: string[] = [];
  const series: ChartSeriesSpec[] = [];

  for (let sIdx = 0; sIdx < serEls.length; sIdx++) {
    const ser = serEls[sIdx]!;
    const tx = localChildren(ser, 'tx')[0];
    const serName =
      (tx ? allByLocal(tx, 'v')[0]?.textContent ?? allByLocal(tx, 't')[0]?.textContent : null)?.trim() ||
      `Series ${sIdx + 1}`;
    const spPr = localChildren(ser, 'spPr')[0];
    const color = readColorNode(spPr ? localChildren(spPr, 'solidFill')[0] ?? null : null, colors);

    if (categories.length === 0) {
      const catEl = localChildren(ser, 'cat')[0] ?? localChildren(ser, 'xVal')[0];
      if (catEl) {
        const labels = chartCells(catEl, serEls.length);
        if (!labels) return null;
        categories = labels;
      }
    }
    const valEl = localChildren(ser, 'val')[0] ?? localChildren(ser, 'yVal')[0];
    if (!valEl) continue;
    const data = chartCells(valEl, serEls.length);
    if (!data) return null;
    const values = data.map(value => {
      const parsed = value ? parseChartNumber(value) : null;
      if (value && parsed === null) warn('chartDetail');
      return parsed;
    });
    if (values.length > 0) {
      series.push({ name: serName, values, ...(color ? { color } : {}) });
    }
  }

  if (series.length === 0) return null;
  const maxLen = Math.max(...series.map((s) => s.values.length));
  while (categories.length < maxLen) categories.push(`${categories.length + 1}`);
  if ((kind === 'pie' || kind === 'doughnut') &&
      (series.length > 1 || series[0]!.values.some(value => value !== null && value < 0))) {
    warn('chartValues');
  }

  return normalizeChartSpec({
    kind,
    ...(titleText ? { title: titleText } : {}),
    ...(stack ? { stack } : {}),
    ...(radar ? { radar } : {}),
    categories,
    series,
  });
}

export async function parsePptxFile(bytes: Uint8Array, filename: string, nameOf: PageNames = pageNames('', [])): Promise<ImportedDeck> {
  if (isOleCompoundFile(bytes)) {
    throw new DeckImportError(filename.toLowerCase().endsWith('.ppt') ? 'old' : 'locked');
  }

  let zip: ZipArchive;
  try {
    zip = new ZipArchive(bytes);
  } catch (err) {
    if (err instanceof ZipReadError) {
      throw new DeckImportError(err.code === 'locked' ? 'locked' : err.code === 'too_large' ? 'big' : 'damaged');
    }
    throw new DeckImportError('damaged');
  }

  const presXml = await zip.readText('ppt/presentation.xml');
  if (!presXml) throw new DeckImportError('damaged');

  const presDoc = parseXml(presXml);
  const presRels = await readRels(zip, 'ppt/presentation.xml');
  const themes = new Map<string, ThemePalette>();

  const sldSz = firstByLocal(presDoc, 'sldSz');
  const cxEmu = Number(sldSz?.getAttribute('cx') ?? 12192000);
  const cyEmu = Number(sldSz?.getAttribute('cy') ?? 6858000);
  if (!(cxEmu > 0 && cyEmu > 0 && Number.isFinite(cxEmu + cyEmu))) throw new DeckImportError('damaged');
  const { size, width, height, padded } = importSize(cxEmu, cyEmu);
  const scale = Math.min(width / cxEmu, height / cyEmu);
  const canvas = { sx: scale, sy: scale, left: (width - cxEmu * scale) / 2, top: (height - cyEmu * scale) / 2 };
  const ptScale = scale * EMU_PER_INCH / 72;
  const sizeOf = (points: number) => Math.max(8, Math.min(1000, Math.round(points * ptScale)));
  const lineWidth = (emu: number) => Math.max(1, Math.round(emu * scale));

  if (presDoc.documentElement.localName !== 'presentation') throw new DeckImportError('damaged');
  const list = firstByLocal(presDoc, 'sldIdLst');
  const sldIdEls = list ? localChildren(list, 'sldId') : [];
  if (sldIdEls.length === 0) throw new DeckImportError('empty');

  const noteMap = new Map<ImportMessage, Set<number>>();
  const recordNote = (key: ImportMessage, slideNumber: number): void => {
    let set = noteMap.get(key);
    if (!set) {
      set = new Set();
      noteMap.set(key, set);
    }
    if (slideNumber > 0) set.add(slideNumber);
  };

  if (padded) recordNote('size', 0);
  if (sldIdEls.length > MAX_IMPORT_SLIDES) {
    recordNote('end', 0);
  }

  if (firstByLocal(presDoc, 'custShowLst')) recordNote('show', 0);
  if (firstByLocal(presDoc, 'embeddedFont')) recordNote('fonts', 0);
  const substitutions = new Map<string, { to: string; slides: Set<number> }>();
  const assetsByPath = new Map<string, ImportedAsset>();
  const assets: ImportedAsset[] = [];
  const registerAsset = async (zipPath: string, slideNum: number): Promise<ImportedAsset | null> => {
    const existing = assetsByPath.get(zipPath);
    if (existing) return existing;
    const info = mimeForExt(zipPath);
    if (!info) return null;
    const mediaBytes = await zip.readBytes(zipPath);
    if (!mediaBytes) {
      recordNote('image', slideNum);
      return null;
    }
    const baseName = zipPath.split('/').pop() ?? `media-${assets.length + 1}`;
    const token = `__import_asset_${assets.length + 1}__`;
    const asset: ImportedAsset = {
      token,
      name: baseName,
      mime: info.mime,
      bytes: mediaBytes,
      kind: info.kind,
    };
    assetsByPath.set(zipPath, asset);
    assets.push(asset);
    return asset;
  };

  const templates = slideTemplates(zip);
  // Resolve forward links before reading the first slide. The part name and
  // the position in the presentation need not share the same number.
  const comments = presentationComments(zip, presRels);
  const destinations = new Map<string, string>();
  const sources = sldIdEls.slice(0, MAX_IMPORT_SLIDES).map((entry, index) => {
    const key = entry.getAttribute('r:id') ??
      entry.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const rel = key ? presRels.get(key) : undefined;
    const slideNum = index + 1;
    const slideId = nameOf(slideNum);
    if (rel && !rel.external) destinations.set(rel.target, slideId);
    return { rel, slideNum, slideId };
  });

  async function compose(
    master: PresentationPart | null, layout: PresentationPart | null, page: PresentationPart | null, slideNum: number,
  ): Promise<Pick<Slide, 'children' | 'style'>> {
    const path = master && relatedPart(master, 'theme');
    const palette = themes.get(path ?? '') ?? await readTheme(zip, path ?? undefined);
    themes.set(path ?? '', palette);
    const theme = withColorMap(palette, page?.doc, layout?.doc, master?.doc);
    const children: SlideNode[] = [];
    const style: StyleMap = { background: theme.colors.lt1 ?? '#ffffff', color: namedColor('tx1', theme) ?? '#141413' };
    const masterShape = placeholderDefaults(master);
    const layoutShape = placeholderDefaults(layout);
    const warn = (message: ImportMessage) => recordNote(message, slideNum);

    let standIn = false; // Whether a font of the shape being read had to be replaced.
    const family = (name: string | undefined) => familyFor(name, theme, (from, to) => {
      standIn = true;
      if (from.length > 100 || (!substitutions.has(from) && substitutions.size >= LIMITS.faces)) {
        warn('text');
        return;
      }
      const entry = substitutions.get(from) ?? { to, slides: new Set<number>() };
      if (slideNum > 0) entry.slides.add(slideNum);
      substitutions.set(from, entry);
    });
    const timings = page && objectTimings(page.doc, warn);
    const spanningAudio = new Set<string>();
    if (page) {
      for (const audio of allByLocal(page.doc, 'audio')) {
        const media = firstByLocal(audio, 'cMediaNode');
        const id = media && firstByLocal(media, 'spTgt')?.getAttribute('spid');
        if (media && id && Number(media.getAttribute('numSld')) > 1) spanningAudio.add(id);
      }
    }
    const addShape = async (el: Element, part: PresentationPart, space: Coordinates, shapeLink?: string | null): Promise<void> => {
      const slideRels = part.rels;
      if (firstByLocal(el, 'oleObj')) {
        warn('embed');
        return;
      }
      if (firstByLocal(el, 'relIds')) {
        warn('smartArt');
        return;
      }
      const slot = placeholder(el);
      if (slot && (part === master || (part === layout && page))) return;
      if (slot && !page && ['dt', 'ftr', 'sldNum', 'hdr'].includes(slot.getAttribute('type') ?? '')) return;
      const parent = slot && part === page ? layoutShape(slot) : undefined;
      const inherited = parent && placeholder(parent);
      const base = slot && masterShape(inherited ?? slot, true);
      const geometry = [el, parent, base].find(item => item && firstByLocal(item, 'xfrm'));
      const box = geometry ? readXfrm(geometry, space) : null;
      if (!box) {
        if (page && ['sp', 'pic', 'cxnSp', 'graphicFrame'].includes(el.localName)) warn('objects');
        return;
      }
      if (!box.rot && (box.x > width || box.y > height || box.x + box.w < 0 || box.y + box.h < 0)) {
        warn('outside');
        return;
      }
      if (el.localName === 'sp') {
        const warp = firstByLocal(el, 'prstTxWarp')?.getAttribute('prst');
        if (warp && warp !== 'textNoShape') warn('wordArt');
        const spPr = localChildren(el, 'spPr')[0];
        const prst = spPr ? firstByLocal(spPr, 'prstGeom')?.getAttribute('prst') ?? null : null;
        const shapes = [el, parent, base || null];
        const { color: fillHex, plain } = shapeFill(shapes, theme);
        const line = shapeLine(shapes, theme);
        const { color: strokeHex } = line;
        if (!plain || !line.plain || firstByLocal(el, 'effectLst') || firstByLocal(el, 'blipFill')) warn('style');
        if ((prst && prst !== 'rect' && mapPresetShape(prst) === 'rect') || firstByLocal(el, 'custGeom')) {
          warn('rect');
        }
        const txBody = localChildren(el, 'txBody')[0];
        const role = slot?.getAttribute('type') ?? inherited?.getAttribute('type');
        const heading = role === 'title' || role === 'ctrTitle';
        const levelsAt = (level?: number) => textLevels(shapes, master?.doc, slot ? role ?? 'obj' : undefined, level);
        const levels = levelsAt();
        const pointsAt = (level?: number) => sizeByDefault(levelsAt(level), presDoc, level);
        const colorAt = (level: number) => fromLevels(levelsAt(level), words => readColorNode(localChildren(words, 'solidFill')[0] ?? null, theme))
          ?? readColorNode(firstByLocal(el, 'fontRef'), theme);
        const usual = (level: number) => ({ points: pointsAt(level), color: colorAt(level) });
        const bold = boldByDefault(el, levels);
        // A heading of the deck is semibold unless told otherwise, other text regular.
        const weightAs = (tag: TextNode['tag'] | ListNode['tag']): StyleMap =>
          bold ? { 'font-weight': '700' } : tag === 'h2' ? { 'font-weight': '400' } : {};
        const ref = firstByLocal(el, 'fontRef')?.getAttribute('idx');
        const defaultFont = fromLevels(levels, words => firstByLocal(words, 'latin')?.getAttribute('typeface'))
          || (ref === 'major' || (!ref && heading) ? theme.headingFont : theme.bodyFont);
        standIn = false;
        const textInfo = txBody ? extractParagraphs(txBody, theme, slideRels, sizeOf, usual, warn, family, defaultFont, shapeLink) : null;
        const textProps = txBody ? textLayout(txBody, scale, warn) : {};
        const size = textInfo?.fontSize ?? sizeOf(pointsAt());
        const shapeKind = mapPresetShape(prst);
        const radius = shapeKind === 'rounded' ? cornerRadius(spPr!, box) : 0;
        const border = strokeHex ? lineWidth(line.width) : 0;
        const painted = Boolean(fillHex || strokeHex);
        const seat = textSeat(shapes, levels, textInfo?.align, scale);
        const placed = (list = false): StyleMap => boxSeatStyle(seat, box, { size, border, radius, list });
        // Words in a stand-in font may be wider than they were, so they may shrink to stay in their box.
        const fit = seat.runsOver && !standIn ? { fit: 'none' as const } : {};
        const baseStyle: StyleMap = {
          position: 'absolute',
          left: `${box.x}px`,
          top: `${box.y}px`,
          width: `${box.w}px`,
          height: `${box.h}px`,
          ...(fillHex ? { background: fillHex } : {}),
          ...(strokeHex ? { border: `${border}px solid ${strokeHex}` } : {}),
          ...(radius && painted ? { 'border-radius': `${radius}px` } : {}),
          ...(box.rot ? { transform: `rotate(${box.rot}deg)` } : {}),
        };

        const face: StyleMap = textInfo?.fontFamily ? { 'font-family': textInfo.fontFamily } : {};
        if (slot && !page) {
          if (!textInfo?.fontFamily) {
            const font = family(defaultFont);
            if (font) face['font-family'] = font;
          }
          const words = textInfo?.runs.length ? textInfo.runs : [{ text: heading ? 'Title' : 'Text' }];
          children.push({
            kind: 'text', tag: heading ? 'h2' : 'p', starter: runsText(words), ...textProps,
            runs: words,
            style: { ...baseStyle, ...face, 'font-size': `${size}px`, ...weightAs(heading ? 'h2' : 'p'),
              ...(textInfo?.color ? { color: textInfo.color } : {}), ...placed() },
          });
          return;
        }
        const hasText = Boolean(textInfo && textInfo.runs.length > 0);
        if (hasText && (shapeKind === 'rect' || shapeKind === 'rounded')) {
          const { runs, items, isList, color } = textInfo!;
          const styled = (tag: TextNode['tag'] | ListNode['tag']): StyleMap => ({
            ...baseStyle, ...face, 'font-size': `${size}px`, ...weightAs(tag), ...(color ? { color } : {}), ...placed(tag === isList),
          });
          if (isList && items) children.push({ kind: 'list', tag: isList, ...textProps, ...fit, style: styled(isList), items });
          else {
            // Large words make a heading, except in a placeholder that is there for other text.
            const tag = size >= 40 && !painted && (!slot || heading) ? 'h2' : 'p';
            children.push({ kind: 'text', tag, ...textProps, ...fit, style: styled(tag), runs });
          }
        } else if (painted || hasText) {
          const inside = hasText ? shapeSeat(seat, shapeKind, box, size) : null;
          const shape: ShapeNode = {
            kind: 'shape',
            shape: shapeKind,
            style: baseStyle,
            ...(inside
              ? {
                  textInset: inside.textInset,
                  label: {
                    kind: 'text',
                    tag: 'p',
                    ...fit,
                    style: {
                      ...face,
                      'font-size': `${size}px`,
                      ...weightAs('p'),
                      ...(textInfo!.color ? { color: textInfo!.color } : {}),
                      ...inside.style,
                    },
                    runs: textInfo!.runs,
                  },
                }
              : {}),
          };
          children.push(shape);
        }
      } else if (el.localName === 'pic') {
        const blip = firstByLocal(el, 'blip');
        const rId =
          blip?.getAttribute('r:embed') ??
          blip?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed');
        const relImg = rId ? slideRels.get(rId) : undefined;
        const asset = relImg && !relImg.external ? await registerAsset(relImg.target, slideNum) : null;
        if (!asset) {
          warn('image');
          return;
        }
        const cNvPr = firstByLocal(el, 'cNvPr');
        const description = cNvPr?.getAttribute('descr') || cNvPr?.getAttribute('name') || '';
        const alt = tidyAlt(description);
        if (oneLine(description).length > LIMITS.alt) warn('alt');

        // Check for audio/video media linked from this pic.
        const audioEl = firstByLocal(el, 'audioFile') ?? firstByLocal(el, 'wavAudioFile');
        const videoEl = firstByLocal(el, 'videoFile');
        // A recorded wave is embedded; every other sound and clip is linked.
        const mediaRelId = [audioEl, videoEl].flatMap((media) => ['link', 'embed'].map((name) =>
          media?.getAttribute(`r:${name}`) ??
          media?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name))).find(Boolean);
        const mediaRel = mediaRelId ? slideRels.get(mediaRelId) : undefined;
        const mediaAsset = mediaRel && !mediaRel.external ? await registerAsset(mediaRel.target, slideNum) : null;
        if (audioEl && !mediaAsset) warn('audio');
        if (audioEl && mediaAsset && part === page && spanningAudio.has(firstByLocal(el, 'cNvPr')?.getAttribute('id') ?? '')) {
          warn('soundEnd');
        }
        if (videoEl && !mediaAsset) warn('video');
        if (mediaAsset && firstByLocal(el, 'trim')) {
          warn('trim');
          if (videoEl) warn('full');
        }

        const flip = box.flipH && box.flipV ? 'xy' : box.flipH ? 'x' : box.flipV ? 'y' : undefined;
        const imgNode: ImageNode = {
          kind: 'image',
          src: asset.token,
          crop: pictureCrop(el, warn),
          alt,
          ...(flip ? { flip } : {}),
          ...(mediaAsset ? { video: { src: mediaAsset.token, sound: true, loop: false } } : {}),
          style: {
            position: 'absolute',
            left: `${box.x}px`,
            top: `${box.y}px`,
            width: `${box.w}px`,
            height: `${box.h}px`,
            'object-fit': firstByLocal(el, 'stretch') ? 'fill' : 'cover',
            ...(box.rot ? { transform: `rotate(${box.rot}deg)` } : {}),
          },
        };
        children.push(imgNode);
      } else if (el.localName === 'cxnSp') {
        const line = shapeLine([el], theme);
        if (!line.color) return; // Nothing to see in PowerPoint either.
        if (!line.plain) warn('style');
        if (firstByLocal(el, 'stCxn') || firstByLocal(el, 'endCxn')) warn('connector');
        const spPr = localChildren(el, 'spPr')[0];
        const ln = spPr ? localChildren(spPr, 'ln')[0] : null;
        const headStart = readHeadKind(ln ? localChildren(ln, 'headEnd')[0] ?? null : null);
        const headEnd = readHeadKind(ln ? localChildren(ln, 'tailEnd')[0] ?? null : null);
        const x1 = box.flipH ? box.x + box.w : box.x;
        const y1 = box.flipV ? box.y + box.h : box.y;
        const x2 = box.flipH ? box.x : box.x + box.w;
        const y2 = box.flipV ? box.y : box.y + box.h;
        const conn: ConnectorNode = {
          kind: 'connector',
          points: {
            x1: { value: x1, unit: 'px' },
            y1: { value: y1, unit: 'px' },
            x2: { value: x2, unit: 'px' },
            y2: { value: y2, unit: 'px' },
          },
          headStart,
          headEnd,
          route: 'straight',
          style: { color: line.color, 'border-width': `${lineWidth(line.width)}px` },
        };
        children.push(conn);
      } else if (el.localName === 'graphicFrame') {
        const tblEl = firstByLocal(el, 'tbl');
        if (tblEl) {
          const grid = localChildren(tblEl, 'tblGrid')[0];
          const widths = grid ? localChildren(grid, 'gridCol').map(col => Number(col.getAttribute('w'))) : [];
          const total = widths.reduce((sum, width) => sum + width, 0);
          const validGrid = total > 0 && Number.isFinite(total) && widths.every(width => width > 0) && widths.length <= LIMITS.tableColumns;
          if (widths.length && !validGrid) warn('table');
          const trEls = localChildren(tblEl, 'tr');
          if (trEls.length > LIMITS.tableRows) warn('table');
          const usual = (level: number) => ({ points: sizeByDefault(textLevels([], master?.doc, 'cell', level), presDoc, level) });
          const rows: TableRow[] = [];
          for (let r = 0; r < trEls.length && r < LIMITS.tableRows; r++) {
            const tcEls = localChildren(trEls[r]!, 'tc');
            if (tcEls.length > LIMITS.tableColumns) warn('table');
            const cells: TableCell[] = [];
            for (let c = 0; c < tcEls.length && c < LIMITS.tableColumns; c++) {
              const tc = tcEls[c]!;
              if (['hMerge', 'vMerge'].some(name => ['1', 'true'].includes(tc.getAttribute(name) ?? ''))) continue;
              const txBody = localChildren(tc, 'txBody')[0];
              const info = txBody ? extractParagraphs(txBody, theme, slideRels, sizeOf, usual, warn, family, theme.bodyFont) : null;
              const tcPr = localChildren(tc, 'tcPr')[0];
              if (tcPr && localChildren(tcPr).some(prop => prop.localName !== 'solidFill')) {
                warn('cell');
              }
              const fill = tcPr ? readColorNode(localChildren(tcPr, 'solidFill')[0] ?? null, theme) : undefined;
              const anchor = tcPr?.getAttribute('anchor');
              const { padding, whole } = cellPadding(tcPr, scale);
              if (!whole) warn('cell');
              const colspan = tableSpan(tc, 'gridSpan', LIMITS.tableColumns - c, warn);
              const rowspan = tableSpan(tc, 'rowSpan', Math.min(LIMITS.tableRows, trEls.length) - r, warn);
              cells.push({
                tag: r === 0 ? 'th' : 'td',
                runs: info?.runs.length ? info.runs : [{ text: '' }],
                ...(colspan > 1 ? { colspan } : {}),
                ...(rowspan > 1 ? { rowspan } : {}),
                style: {
                  padding,
                  ...(fill ? { background: fill } : {}),
                  ...(info?.color ? { color: info.color } : {}),
                  ...(info?.fontFamily ? { 'font-family': info.fontFamily } : {}),
                  ...(info?.fontSize ? { 'font-size': `${info.fontSize}px` } : {}),
                  ...(info?.align === 'center' || info?.align === 'right' ? { 'text-align': info.align } : {}),
                  ...(anchor === 'ctr' || anchor === 'b' ? { 'vertical-align': anchor === 'b' ? 'bottom' : 'middle' } : {}),
                },
              });
            }
            const height = Math.round(Number(trEls[r]!.getAttribute('h')) * space.sy);
            if (height > 2000) warn('cell');
            if (tcEls.length) rows.push({ style: {}, cells, ...(height > 0 ? { height: Math.min(height, 2000) } : {}) });
          }
          if (rows.length > 0) {
            const tableNode: TableNode = {
              kind: 'table',
              ownCells: true,
              ...(validGrid ? { colWidths: widths.map(w => `${Math.round(w / total * 10000) / 100}%`) } : {}),
              rows,
              style: {
                position: 'absolute',
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.w}px`,
                height: `${box.h}px`,
                'font-size': '24px',
              },
            };
            children.push(tableNode);
          }
          return;
        }

        const chartRef = firstByLocal(el, 'chart');
        if (chartRef) {
          const rId =
            chartRef.getAttribute('r:id') ??
            chartRef.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
          const chartRel = rId ? slideRels.get(rId) : undefined;
          const chartXml = chartRel && !chartRel.external ? await zip.readText(chartRel.target) : null;
          const parsedChart = chartXml ? readChartXml(chartXml, theme, warn) : null;
          if (parsedChart) {
            if (chartXml && /<(?:\w+:)?(?:dLbls|trendline|errBars|view3D|[a-z]+3DChart|bubbleChart)\b/.test(chartXml)) {
              warn('chartDetail');
            }
            const chartNode: ChartNode = {
              kind: 'chart',
              chart: parsedChart,
              style: {
                position: 'absolute',
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.w}px`,
                height: `${box.h}px`,
              },
            };
            children.push(chartNode);
          } else {
            warn('chart');
          }
        } else warn('objects');
      } else warn('objects');
    };

    const addTree = async (tree: Element, part: PresentationPart, space = canvas): Promise<void> => {
      for (const el of localChildren(tree)) {
        const meta = firstByLocal(el, 'cNvPr');
        if (['true', '1'].includes(meta?.getAttribute('hidden') ?? '')) {
          warn('hidden');
          continue;
        }
        if (el.localName === 'grpSp') {
          await addTree(el, part, groupSpace(el, space));
          continue;
        }
        if (['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(el.localName)) continue;
        const position = children.length;
        const link = meta && firstByLocal(meta, 'hlinkClick');
        await addShape(el, part, space, link?.getAttribute('r:id'));
        const node = children[position];
        if (node && page && part !== page) warn('decoration');
        if (link && node) {
          const rel = part.rels.get(link.getAttribute('r:id') ?? '');
          const action = link.getAttribute('action') ?? '';
          const jump = /^ppaction:\/\/hlinkshowjump\?jump=(next|previous|first|last)slide$/i.exec(action)?.[1]?.toLowerCase();
          if (!canLinkNode(node)) warn('tableLinks');
          else if (jump) node.link = jump;
          else if (rel?.external && isSlideHref(rel.target)) node.link = rel.target;
          else if (rel && !rel.external && destinations.has(rel.target)) node.link = '#' + destinations.get(rel.target);
          else warn('links');
        }
        const id = meta?.getAttribute('id');
        const timing = part === page && id && timings?.get(id);
        if (timing && id && timings && children[position]) {
          children[position].timing = timing;
          timings.delete(id);
        }
      }
    };
    for (const layer of [master, layout, page]) {
      if (!layer) continue;
      const bg = firstByLocal(layer.doc, 'bg');
      const color = bg && readColorNode(bg, theme);
      if (color) style.background = color;
      if (layer === master && (!showMaster(layout) || !showMaster(page))) continue;
      const tree = firstByLocal(layer.doc, 'spTree');
      if (tree) await addTree(tree, layer);
    }
    if (timings?.size) warn('animation');
    if (children.length > LIMITS.elementsHard) warn('complex');
    return { children: children.slice(0, LIMITS.elementsHard), style };
  }

  const slides: Slide[] = [];
  for (const { rel, slideNum, slideId } of sources) {
    const slideXml = rel && !rel.external ? await zip.readText(rel.target) : null;
    const slideDoc = slideXml && parseXml(slideXml);
    if (!slideDoc || !rel || slideDoc.documentElement.localName !== 'sld' || firstByLocal(slideDoc, 'parsererror')) {
      recordNote('page', slideNum);
      slides.push({ id: slideId, hidden: false, style: { background: '#ffffff' }, children: [], notes: '' });
      continue;
    }

    const warn = (message: ImportMessage) => recordNote(message, slideNum);
    const slideRels = await readRels(zip, rel.target, warn);
    const sldEl = slideDoc.documentElement;
    const hidden = ['0', 'false'].includes(sldEl.getAttribute('show') ?? '');
    if (hidden) recordNote('retained', slideNum);
    const page = { doc: slideDoc, rels: slideRels };
    const { layout, master } = await templates.forSlide(page, message => recordNote(message, slideNum));
    const content = await compose(master, layout, page, slideNum);
    if (await comments.collect(slideRels, slideNum)) warn('comments');

    // Speaker notes
    let notes = '';
    const notesRel = [...slideRels.values()].find((r) => r.type.endsWith('/notesSlide'));
    if (notesRel) {
      const notesXml = notesRel.external ? null : await zip.readText(notesRel.target);
      if (notesXml) {
        const notesDoc = parseXml(notesXml);
        const bodies = allByLocal(notesDoc, 'sp')
          .filter(shape => !['sldNum', 'hdr', 'ftr', 'dt', 'sldImg'].includes(placeholder(shape)?.getAttribute('type') ?? ''))
          .flatMap(shape => localChildren(shape, 'txBody'));
        const lines: string[] = [];
        for (const body of bodies) {
          const text = allByLocal(body, 'p')
            .map((p) =>
              allByLocal(p, 't')
                .map((t) => t.textContent ?? '')
                .join(''),
            )
            .filter(line => line.trim() !== '')
            .join('\n');
          if (text) lines.push(text);
        }
        const text = lines.join('\n');
        if (text.length > LIMITS.notes || firstByLocal(notesDoc, 'parsererror')) warn('notes');
        notes = text.slice(0, (text.codePointAt(LIMITS.notes - 1) ?? 0) > 0xffff ? LIMITS.notes - 1 : LIMITS.notes);
      } else warn('notes');
    }

    // PowerPoint sets the effect on the arriving page. The player reads it
    // from the page being left. An advance timer always belongs to its own page.
    const { advance, ...arrival } = slidePlayback(slideDoc, warn);
    if (!hidden) {
      const outgoing = slides.findLast(slide => !slide.hidden);
      if (outgoing) Object.assign(outgoing, arrival);
      else if (arrival.transition || arrival.transitionStyle?.as) warn('transition');
    }
    slides.push({ id: slideId, hidden, advance, ...content, notes });
  }

  const layouts: ImportedLayout[] = [];
  const choices = await templates.all({ doc: presDoc, rels: presRels }, message => recordNote(message, 0));
  for (const { layout, master, name } of choices) {
    const content = await compose(master, layout, null, 0);
    layouts.push({ name, slide: { ...content, id: `layout-${layouts.length + 1}`, hidden: false, notes: '' } });
  }
  const title = filename.replace(/\.[^.]+$/, '') || 'Imported presentation';
  const summaryNotes: ImportSummaryNote[] = [...noteMap.entries()].map(([key, set]) => ({
    key,
    slides: [...set].sort((a, b) => a - b),
  }));

  for (const [from, { to, slides: affected }] of substitutions) {
    summaryNotes.push({ key: 'substitution', from, to, slides: [...affected] });
  }
  return { title, size, slides, layouts, assets, notes: [...summaryNotes, ...comments.previews] };
}

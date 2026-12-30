/**
 * PowerPoint export.
 *
 * Each slide is rendered offscreen and read back element by element (every
 * drawn element carries `data-open-artifacts-path` and `data-open-artifacts-kind`), so positions,
 * sizes and text formatting are what the browser laid out, after text
 * fitting. Most things become native, editable objects:
 *
 * - text, lists and text boxes → text boxes with formatted runs, bullets and links;
 * - box, frame and rectangle backgrounds → shapes (solid or linear-gradient fill, outline, shadow);
 * - polygon shapes, lines, icons and simple drawings → custom shapes;
 * - straight and right-angled connectors → connectors attached to the shapes they touch;
 * - tables → native tables; pictures → cropped pictures; speaker notes → notes.
 *
 * What PowerPoint cannot draw natively becomes a picture of just that
 * element: free outlines, shading, other drawings, embedded pages, and
 * picture or patterned backgrounds. Anything that cannot carry over is recorded as an export note.
 */

import { uiText } from '../../i18n/locale.ts';
import { clipPathPoints, isSafeHref, isSoundFile, nodeAt, parseClipPath, parsePathKey, parseTextTabs, SLIDE_HEIGHT, SLIDE_WIDTH, tableCellStyles, type ChartLook, type CellPicture, type ChartNode, type ConnectorNode, type EmbedNode, type HeadKind, type ImageNode, type LineLook, type ListNode, type NodePath, type ShapeNode, type SlideNode, type StyleMap, type TableCell as CellNode, type TableNode, type TextBoxNode, type TextNode } from '@openartifactsai/slides-core';
import { chartTextWidth } from '../../charts/text-width.ts';
import { chartLookAt } from '../../lib/chart-look.ts';
import { svgPicture } from '../../lib/svg-files.ts';
import { localSlide } from '../location.ts';
import { paintOrder } from '../../lib/paint-order.ts';
import { drawnConnector } from '../../render/anchors.ts';
import { TABS_ATTR } from '../../render/tab-stops.ts';
import { isLetter, isRtlLetter } from '../../lib/letters.ts';
import { boxBlocks, cellLines, cellListMarker, CELL_MARKER_ROOM, drawnLines } from '../../lib/text-lines.ts';
import { connectorGeometry, connectorStroke, parseStroke, SHAPE_POLYGONS, type Point } from '../../render/geometry.ts';
import { mountSlide, refit, slidePicture, type MountedSlide } from '../capture.ts';
import { shapeAnimations } from './pptx-playback.ts';
import {
  cornerRadii,
  cornerRadius,
  intersect,
  objectContentRect,
  officeShadow,
  parseBoxShadow,
  parseColor,
  parseLinearGradient,
  pictureOutline,
  polygonOutline,
  px,
  splitTop,
  withOpacity,
  type CssColor,
  type FontChoice,
  type Rect,
} from './css.ts';
import { basicFontsFor } from './basic-fonts.ts';
import { NO_CUTS, readFontCuts, writtenFont, type FontCuts, type WrittenFont } from './font-cuts.ts';
import { setEastAsianFonts, collectFontUses, embedDeckFonts, fontNoticeText, networkFetchers, noteFontEmbedding, type EmbeddedFont } from './font-embedding.ts';
import { breathe, noteStill, type ExportJob, type ExportSlide } from './job.ts';
import { parseAnimations } from '../motion.ts';
import {
  collapseGaps,
  edgeSpaceAsInset,
  type Arrowhead,
  type Box,
  type ConnectorElement,
  type Fill,
  type Geometry,
  type Line,
  type Paragraph,
  type PictureElement,
  type PptxMedia,
  type PptxSlide,
  type Shadow,
  type ShapeElement,
  type SlideElement,
  type TableCell,
  type TableElement,
  type TextBody,
  type TextRun,
} from './ooxml.ts';
import { LINE_MARKER_ROOM, markerPercent } from './measure-lists.ts';
import { breaksClosely, holdsNarrower, lineCount, linesOnPage, listHanging, turnAndScale, type HungItem } from './measure-text.ts';
import { linkOfObject, type LinkTarget } from './object-links.ts';
import { wholeClip, writeWithClips, type ClipCover } from './pptx-clips.ts';
import { cellLineIndent, cellMarkers, countPlaces, listMarker, outsideMarker, type Marker } from './pptx-lists.ts';
import { arrowSize, attachConnectors, connectorFrame, connectorOutset, lineDash, pictureScale, shapeOutset } from './pptx-shapes.ts';
import { lighterStill } from './still-format.ts';
import { DRAWINGS_PER_FILE, svgDrawing, traceOutline } from './svg-drawing.ts';
import { IDENTITY } from './svg-markup.ts';
import { LetterCase } from './text-case.ts';
import { proofingLanguage } from './text-language.ts';
import {
  addEdges,
  anchorOf,
  besidePicture,
  cellSpacing,
  commonSide,
  firstLine,
  flowOf,
  holdHanging,
  keptTabs,
  moveEdges,
  NO_EDGES,
  ownSpacing,
  scaleEdges,
  scaleText,
  seatText,
  sideRoom,
  startSide,
  tablePlace,
  textColumns,
  withinEdges,
  type Edges,
} from './text-lines.ts';

/**
 * Current fonts include embeddable faces. The older embed request is an alias.
 * Basic fonts use Arial, Georgia or Courier New.
 */
export type PptxFonts = FontChoice | 'embed';

/** Options of a PPTX export. */
export interface PptxOptions {
  fonts: PptxFonts;
}

const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
/** Device pixels per slide px of element pictures. */
const RASTER_SCALE = 2;
/** Room drawn around an element picture for shadows and filters, px. */
const EFFECT_PAD = 48;
/** How much wider text boxes are than their element, as a share of the width (office text measures wider). */
const TEXT_SLACK = 0.03;
const WHITE: CssColor = { hex: 'FFFFFF', alpha: 1 };
const BLACK: CssColor = { hex: '000000', alpha: 1 };

/* -------------------------------------------------------------------------- */
/* Colors                                                                      */
/* -------------------------------------------------------------------------- */

const hex2 = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();

const probed = new Map<string, CssColor | null>();
let probe: CanvasRenderingContext2D | null | undefined;

/**
 * Any CSS color as sRGB: parsed when the spelling is a known one, else
 * painted onto a one-pixel canvas and read back (wide-gamut and `oklch()`
 * colors, `color-mix()`).
 */
function resolveColor(value: string | null | undefined): CssColor | null {
  if (!value || value === 'none') return null;
  const parsed = parseColor(value);
  if (parsed) return parsed;
  if (probed.has(value)) return probed.get(value)!;
  let result: CssColor | null = null;
  try {
    if (probe === undefined) {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      probe = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (probe) {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = '#00000000';
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
      result = { hex: `${hex2(r)}${hex2(g)}${hex2(b)}`, alpha: a / 255 };
    }
  } catch {
    result = null;
  }
  probed.set(value, result);
  return result;
}

/** A cell in the file has one fill. Combine it with any fill behind it on the row. */
function overlay(top: CssColor, under: CssColor): CssColor {
  if (top.alpha >= 1 || !under.alpha) return top;
  if (!top.alpha) return under;
  const weight = (1 - top.alpha) * under.alpha;
  const alpha = top.alpha + weight;
  const mix = (at: number): string => {
    const channel = (color: CssColor) => parseInt(color.hex.slice(at, at + 2), 16);
    return hex2((channel(top) * top.alpha + channel(under) * weight) / alpha);
  };
  return { hex: mix(0) + mix(2) + mix(4), alpha };
}

function overWhite(color: CssColor): CssColor {
  return overlay(color, { hex: 'FFFFFF', alpha: 1 });
}

/** A CSS line style as a dash. */
function dashOf(style: string | undefined): Line['dash'] {
  if (style === 'dashed') return 'dash';
  if (style === 'dotted') return 'dot';
  return 'solid';
}

/** An arrowhead kind as a DrawingML line end. */
function headOf(kind: HeadKind): Arrowhead | undefined {
  if (kind === 'filled') return 'triangle';
  if (kind === 'open') return 'arrow';
  if (kind === 'dot') return 'oval';
  if (kind === 'diamond') return 'diamond';
  return undefined;
}

function alignOf(value: string, rtl = false): Paragraph['align'] {
  if (value === 'center') return 'ctr';
  if (value === 'justify') return 'just';
  if (value === 'right') return 'r';
  if (value === 'left') return 'l';
  return (value === 'end') !== rtl ? 'r' : 'l';
}

const DIGITS = '0123456789';
const isDigit = (char: string | undefined): boolean => char !== undefined && char !== '' && DIGITS.includes(char);
const only = (text: string, allowed: string): boolean => [...text].every((char) => isDigit(char) || allowed.includes(char));

/** An amount or a count: a sign, a currency sign, digits with their separators, a percent sign. */
function isAmount(text: string): boolean {
  let rest = text;
  if (rest !== '' && '+-\u2212\u00b1'.includes(rest[0]!)) rest = rest.slice(1);
  if (rest !== '' && rest[0]!.trim() === '') rest = rest.slice(1);
  if (rest !== '' && '$\u20ac\u00a3\u00a5'.includes(rest[0]!)) rest = rest.slice(1);
  if (rest.endsWith('%')) {
    rest = rest.slice(0, -1);
    if (rest !== '' && ' \u00a0\u202f'.includes(rest.at(-1)!)) rest = rest.slice(0, -1);
  }
  return isDigit(rest[0]) && !'., '.includes(rest.at(-1)!) && only(rest, '., ');
}

/** A phone number with its area code in brackets: `+1 (555) 123-4567`. */
function isPhoneNumber(text: string): boolean {
  const rest = text.startsWith('+') ? text.slice(1) : text;
  const open = rest.indexOf('(');
  const close = rest.indexOf(')', open);
  if (open < 0 || open > 5 || close < 0 || !only(rest.slice(0, open), ' ')) return false;
  const area = rest.slice(open + 1, close);
  if (area.length < 1 || area.length > 5 || !only(area, '')) return false;
  const local = rest[close + 1] === ' ' ? rest.slice(close + 2) : rest.slice(close + 1);
  return local.length >= 4 && local.length <= 16 && isDigit(local[0]) && isDigit(local.at(-1)) && only(local, ' -');
}

const LRM = '\u200e';

/**
 * In a right-to-left paragraph, a line written only in a left-to-right script
 * (or a number) is wrapped in left-to-right marks, so PowerPoint keeps its
 * punctuation where the page shows it.
 */
function keepLtrLines(runs: TextRun[]): TextRun[] {
  const out = runs.map((run) => ({ ...run }));
  let start = 0;
  const close = (end: number): void => {
    const line = out.slice(start, end).filter((run) => !run.lineBreak && run.text);
    const text = line.map((run) => run.text).join('');
    const trimmed = text.trim();
    if (line.length && (([...text].some(isLetter) && ![...text].some(isRtlLetter)) || isAmount(trimmed) || isPhoneNumber(trimmed))) {
      line[0]!.text = LRM + line[0]!.text;
      line[line.length - 1]!.text += LRM;
    }
  };
  out.forEach((run, i) => {
    if (!run.lineBreak) return;
    close(i);
    start = i + 1;
  });
  close(out.length);
  return out;
}

/** Collapses white space the way normal CSS text does, across a paragraph's runs. */
function collapseRuns(runs: TextRun[], preserve: boolean): TextRun[] {
  if (preserve) return dropLastBreak(runs.filter((run) => run.lineBreak || run.text || run.math));
  const out: TextRun[] = [];
  let lineStart = true;
  for (const run of runs) {
    if (run.lineBreak) {
      const last = out[out.length - 1];
      if (last && !last.lineBreak && !last.math) last.text = last.text.replace(/ +$/, '');
      out.push(run);
      lineStart = true;
      continue;
    }
    if (run.math) {
      out.push(run);
      lineStart = false;
      continue;
    }
    let text = run.text.replace(/[ \t\n\r\f]+/g, ' ');
    const last = out[out.length - 1];
    if (lineStart || (last && !last.lineBreak && !last.math && last.text.endsWith(' '))) text = text.replace(/^ +/, '');
    if (!text) continue;
    out.push({ ...run, text });
    lineStart = false;
  }
  const last = out[out.length - 1];
  if (last && !last.lineBreak && !last.math) last.text = last.text.replace(/ +$/, '');
  return dropLastBreak(out).filter((run) => run.lineBreak || run.text || run.math);
}

/** A final line break draws no line of its own in HTML. */
const dropLastBreak = (runs: TextRun[]): TextRun[] => (runs.at(-1)?.lineBreak ? runs.slice(0, -1) : runs);

/** The tab stops of a text, measured from the left of its box; a list's are measured from its text. */
function tabStopsOf(el: HTMLElement): Paragraph['tabs'] {
  const text = el.closest<HTMLElement>(`[${TABS_ATTR}]`);
  if (!text) return undefined;
  const indent = text.matches('ul, ol') ? px(getComputedStyle(text).paddingInlineStart) : 0;
  return parseTextTabs(text.getAttribute(TABS_ATTR) ?? undefined)?.map(({ at, to }) => ({ at: at + indent, align: to === 'c' ? 'ctr' : to === 'd' ? 'dec' : to ?? 'l' }));
}

/* -------------------------------------------------------------------------- */
/* Media                                                                       */
/* -------------------------------------------------------------------------- */

/** The picture files of the package, shared by every slide. */
class MediaStore {
  readonly items: PptxMedia[] = [];
  /** How many drawings of the file are shapes instead of pictures. */
  drawings = 0;
  /** The covers of clips the file may carry. */
  readonly covers: ClipCover[] = [];
  private readonly byUrl = new Map<string, string>();

  add(data: Uint8Array, type: PptxMedia['type'], url?: string): string {
    if (url) {
      const known = this.byUrl.get(url);
      if (known) return known;
    }
    const key = `image${this.items.length + 1}`;
    this.items.push({ key, data, type });
    if (url) this.byUrl.set(url, key);
    return key;
  }

  known(url: string): string | undefined {
    return this.byUrl.get(url);
  }
}

/* -------------------------------------------------------------------------- */
/* Reading one slide                                                           */
/* -------------------------------------------------------------------------- */

/** Where an element sits: its placed box and a map from its own px to slide px. */
interface Frame {
  box: Box;
  /** Unscaled size (the element's own px). */
  w: number;
  h: number;
  sx: number;
  sy: number;
  toSlide(x: number, y: number): Point;
}

/** The look of each line of a text, or of each item among all the items of an element. */
type LineLooks = ReadonlyArray<LineLook | null | undefined>;

/** Paragraphs, each with the element it was read from. */
interface LaidText {
  paragraphs: Paragraph[];
  elements: HTMLElement[];
}

type Borders = Partial<Record<'l' | 'r' | 't' | 'b', Line>>;

/** Reads one mounted slide into PPTX elements. */
class SlideReader {
  readonly elements: SlideElement[] = [];
  readonly shapesByChild = new Map<number, number[]>();
  /** The points each connector runs through, slide px. */
  private readonly routes = new Map<ConnectorElement, Point[]>();
  private readonly root: HTMLElement;
  private readonly origin: DOMRect;
  private readonly styles = new Map<Element, CSSStyleDeclaration>();
  private readonly counts = new Map<string, number>();

  private readonly mounted: MountedSlide;
  private readonly job: ExportJob;
  private readonly entry: ExportSlide;
  private readonly media: MediaStore;
  private readonly fonts: FontChoice;
  private readonly cuts: FontCuts;

  constructor(mounted: MountedSlide, job: ExportJob, entry: ExportSlide, media: MediaStore, fonts: FontChoice, cuts: FontCuts = NO_CUTS) {
    this.mounted = mounted;
    this.job = job;
    this.entry = entry;
    this.media = media;
    this.fonts = fonts;
    this.cuts = cuts;
    this.root = mounted.root;
    this.origin = mounted.root.getBoundingClientRect();
  }

  private style(el: Element): CSSStyleDeclaration {
    let style = this.styles.get(el);
    if (!style) {
      style = getComputedStyle(el);
      this.styles.set(el, style);
    }
    return style;
  }

  private font(style: CSSStyleDeclaration, weight: string | number = style.fontWeight): WrittenFont {
    return writtenFont(style.fontFamily, weight, this.fonts, this.cuts);
  }

  private name(label: string): string {
    const n = (this.counts.get(label) ?? 0) + 1;
    this.counts.set(label, n);
    return `${label} ${n}`;
  }

  /** Product of the opacities of the element and its ancestors. */
  private opacity(el: Element): number {
    let value = 1;
    for (let at: Element | null = el; at && at !== this.root.parentElement; at = at.parentElement) {
      const opacity = parseFloat(this.style(at).opacity);
      if (Number.isFinite(opacity)) value *= opacity;
    }
    return value;
  }

  /** The element's placed box, from its layout size and the transforms above it. */
  private frame(el: Element): Frame {
    const rect = el.getBoundingClientRect();
    const { sx, sy, ...turned } = turnAndScale(el, this.root, (at) => this.style(at));
    let rot = turned.degrees;
    rot = ((rot % 360) + 360) % 360;
    if (Math.abs(rot) < 0.01 || Math.abs(rot - 360) < 0.01) rot = 0;
    let w = el instanceof HTMLElement ? el.offsetWidth : (el as SVGSVGElement).clientWidth;
    let h = el instanceof HTMLElement ? el.offsetHeight : (el as SVGSVGElement).clientHeight;
    if (!w && !h) {
      // No layout size of its own (an inline SVG, say): fall back to what is drawn.
      w = rect.width / (sx || 1);
      h = rect.height / (sy || 1);
      rot = 0;
    }
    const cx = rect.left - this.origin.left + rect.width / 2;
    const cy = rect.top - this.origin.top + rect.height / 2;
    const bw = w * sx;
    const bh = h * sy;
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      box: { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, rot: rot || undefined },
      w,
      h,
      sx,
      sy,
      toSlide(x, y) {
        const dx = (x - w / 2) * sx;
        const dy = (y - h / 2) * sy;
        return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
      },
    };
  }

  /** Reads every drawn element, in paint order. */
  async read(): Promise<void> {
    const slide = this.entry.slide;
    // The last element drawn with its polygon clip: whatever it holds was drawn with it.
    let clipRoot: Element | undefined;
    const drawn = Array.from(this.root.querySelectorAll('[data-open-artifacts-kind]'), (el) => ({
      el,
      path: parsePathKey(el.getAttribute('data-open-artifacts-path') ?? ''),
      beneath: Number(this.style(el).zIndex) < 0,
    }));
    for (const { el, path } of paintOrder(drawn)) {
      if (clipRoot?.contains(el)) continue;
      const kind = el.getAttribute('data-open-artifacts-kind') as SlideNode['kind'];
      const node = nodeAt(slide, path);
      if (el.getClientRects().length === 0 || this.style(el).visibility !== 'visible') continue;
      const alpha = this.opacity(el);
      if (alpha <= 0.001) continue;
      const frame = this.frame(el);
      if (frame.box.w < 0.5 && frame.box.h < 0.5 && kind !== 'rule' && kind !== 'connector') continue;
      const clipPath = node?.style['clip-path'];
      const emitStart = this.elements.length;
      if (node && clipPath && clipPath !== 'none') {
        const clip = parseClipPath(clipPath);
        if (clip.ok && clip.value) {
          await this.clippedElement(el, node, frame, alpha, clipPathPoints(clip.value, frame.w, frame.h));
          this.linkObjects(path, emitStart);
          this.recordShapes(path[0], emitStart);
          clipRoot = el;
          continue;
        }
      }
      const parent = nodeAt(slide, path.slice(0, -1));
      // What closes the seams of a table's grid on screen is drawn as a shadow, which is none of the cell's.
      const shadow = parent?.kind !== 'box' || !parent.wasTable || Boolean(node?.style['box-shadow']);
      switch (kind) {
        case 'text':
        case 'list':
        case 'textbox':
          await this.panel(el as HTMLElement, frame, alpha, this.name('Shape'), { shadow });
          if (node?.kind === 'text' || node?.kind === 'list' || node?.kind === 'textbox') await this.text(el as HTMLElement, node, frame, alpha);
          break;
        case 'box':
          await this.panel(el as HTMLElement, frame, alpha, this.name(node?.kind === 'box' && node.group ? 'Group' : 'Shape'), { shadow });
          break;
        case 'table':
          await this.table(el as HTMLElement, frame, alpha, node?.kind === 'table' ? node : undefined);
          break;
        case 'image':
          if (node?.kind === 'image' && node.outline) await this.outlinedPicture(el as HTMLElement, frame, alpha, node);
          else await this.image(el as HTMLElement, frame, alpha, node?.kind === 'image' ? node : undefined);
          break;
        case 'shape': {
          const begin = this.elements.length;
          const face = el instanceof SVGSVGElement ? el : el.querySelector<SVGSVGElement>('[data-shape-face]');
          if (face && node?.kind === 'shape') await this.shape(face, frame, alpha, node);
          else if (el instanceof HTMLElement) await this.plainShape(el, frame, alpha);
          const block = el.querySelector<HTMLElement>('[data-shape-label] > *');
          if (block && node?.kind === 'shape' && node.label) {
            const owner = this.elements[begin];
            await this.text(block, node.label, this.frame(block), this.opacity(block), owner?.type === 'shape' ? owner : undefined);
          }
          const drawing = this.elements[begin];
          if (node?.kind === 'shape' && node.ariaLabel && (drawing?.type === 'shape' || drawing?.type === 'picture')) drawing.description ??= node.ariaLabel;
          break;
        }
        case 'connector':
          if (node?.kind === 'connector') await this.connector(el as SVGSVGElement, frame, alpha, node);
          break;
        case 'rule':
          this.rule(el as HTMLElement, frame, alpha);
          break;
        case 'embed':
          if (node?.kind === 'embed') await this.embed(el, node, frame, alpha);
          break;
        case 'svg': {
          const name = this.name('Graphic');
          const words = node?.kind === 'svg' ? { description: node.alt, decorative: node.decorative } : {};
          if (!this.drawing(el, el, frame, alpha, name, words)) await this.raster(el, name, words);
          break;
        }
        case 'icon': {
          const name = this.name('Icon');
          const glyph = el.querySelector('svg');
          const description = node?.kind === 'icon' ? node.ariaLabel ?? node.name : undefined;
          if (!glyph || !this.drawing(el, glyph, frame, alpha, name, { description })) await this.raster(el, name, { fonts: false, description });
          break;
        }
        case 'chart':
          if (node?.kind === 'chart') await this.chart(el as HTMLElement, frame, alpha, node, chartLookAt(slide, path), { shadow });
          break;
      }
      if (node) {
        this.linkObjects(path, emitStart);
        // An empty box or shape that links is there to be clicked.
        if (node.link && emitStart === this.elements.length && (node.kind === 'shape' || (node.kind === 'box' && node.children.length === 0))) this.hotspot(path, frame);
        this.recordShapes(path[0], emitStart);
      }
    }
    attachConnectors(this.elements, this.routes);
  }

  private linkAt(path: NodePath): LinkTarget | undefined {
    const ids = this.job.slides.map(({ slide }) => slide.id);
    return linkOfObject(this.entry.slide, path, { ids, at: ids.indexOf(this.entry.slide.id), linkedSlide: localSlide });
  }

  /** Gives what an element was drawn as the link a click on it follows. */
  private linkObjects(path: NodePath, from: number): void {
    const link = from < this.elements.length ? this.linkAt(path) : undefined;
    if (!link) return;
    for (const element of this.elements.slice(from)) {
      if (element.type === 'shape' || element.type === 'picture' || element.type === 'group') element.link ??= link;
    }
  }

  /** Something to click where nothing is drawn. */
  private hotspot(path: NodePath, { box }: Frame): void {
    const link = this.linkAt(path);
    if (link) this.elements.push({ type: 'shape', name: this.name('Link'), box, geometry: { preset: 'rect' }, fill: { type: 'solid', color: { ...WHITE, alpha: 0 } }, link });
  }

  /** An embedded page as its still. The place of one that has none stays empty; mounting the slide has noted it. */
  private async embed(el: Element, node: EmbedNode, frame: Frame, alpha: number): Promise<void> {
    const image = el.querySelector('img');
    const still = image && (await this.job.capture.assets.blob(image.src));
    if (!still) return;
    if (!node.scene) this.job.notes.add('embed', this.entry.number);
    const picture = node.scene || (alpha === 1 && this.unframed(el)) ? await lighterStill(still) : still;
    if (!node.scene && picture.type !== 'image/jpeg') {
      await this.raster(el, this.name('Embedded page'), { fonts: false });
      return;
    }
    this.elements.push({
      type: 'picture',
      name: this.name(node.scene ? 'Code slide' : 'Embedded page'),
      box: frame.box,
      media: this.media.add(new Uint8Array(await picture.arrayBuffer()), picture.type === 'image/jpeg' ? 'jpeg' : 'png'),
      description: node.ariaLabel || undefined,
    });
  }

  /** Whether nothing of an element's own style changes how a picture that fills it looks. */
  private unframed(el: Element): boolean {
    const style = this.style(el);
    return (
      !Object.values(this.borders(style, 1)).some(Boolean) &&
      [style.boxShadow, style.filter, style.backdropFilter].every((value) => !value || value === 'none') &&
      [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius, style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom].every((value) => !px(value))
    );
  }

  /** PresentationML reserves shape 1 for the root group. */
  private recordShapes(child: number | undefined, from: number): void {
    if (child === undefined || from === this.elements.length) return;
    const ids = this.shapesByChild.get(child) ?? [];
    for (let i = from; i < this.elements.length; i++) ids.push(i + 2);
    this.shapesByChild.set(child, ids);
  }

  /**
   * An element with a polygon `clip-path` (points in px of its border box):
   * a plain panel as a custom shape, a picture cut to the polygon, and
   * anything an office shape cannot carry (children, borders, effects,
   * rounded corners, a crossing outline) as a picture of what shows.
   */
  private async clippedElement(el: Element, node: SlideNode, frame: Frame, alpha: number, points: [number, number][]): Promise<void> {
    const style = this.style(el);
    const borders = this.borders(style, alpha);
    const effects = [style.boxShadow, style.filter, style.backdropFilter].some((value) => value && value !== 'none');
    const rounded = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].some((value) => parseFloat(value) > 0);
    const composition = node.kind === 'textbox' || (node.kind === 'box' && node.children.length > 0);
    const outline = polygonOutline(points, { x: 0, y: 0, w: frame.w, h: frame.h });
    if (outline === null || !(el instanceof HTMLElement) || composition || effects || rounded || Object.values(borders).some(Boolean)) {
      await this.clippedPicture(el, node, frame, points);
    } else if (outline.length && node.kind === 'image') {
      await this.image(el, frame, alpha, node, outline);
    } else if (outline.length) {
      await this.panel(el, frame, alpha, this.name('Shape'), { outline });
    }
  }

  /** A clipped element as a picture of what its polygon shows, noted as such. */
  private async clippedPicture(el: Element, node: SlideNode, frame: Frame, points: [number, number][]): Promise<void> {
    const placed = points.map(([x, y]) => frame.toSlide(x, y));
    const xs = placed.map(([x]) => x);
    const ys = placed.map(([, y]) => y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    this.job.notes.add('polygonPicture', this.entry.number);
    if (node.kind === 'image' && node.video) noteStill(this.job.notes, this.entry.number, node, Boolean(node.src));
    await this.raster(el, this.name('Clipped element'), {
      bounds: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
      description: node.kind === 'image' || node.kind === 'svg' ? node.alt : undefined,
      decorative: (node.kind === 'image' || node.kind === 'svg') && node.decorative,
    });
  }

  /**
   * A picture of just this element (or of its own background and border,
   * `bare`). `outset` is the room a drawing needs around its box.
   */
  private async raster(el: Element, name: string, options: { bare?: boolean; fonts?: boolean; description?: string; decorative?: boolean; bounds?: Rect; outset?: number }): Promise<void> {
    const rect = el.getBoundingClientRect();
    const bounds = options.bounds ?? { x: rect.left - this.origin.left, y: rect.top - this.origin.top, w: rect.width, h: rect.height };
    const style = this.style(el);
    const effects = (style.filter && style.filter !== 'none') || (style.boxShadow && style.boxShadow !== 'none');
    const pad = (effects ? EFFECT_PAD : 2) + (options.outset ?? 0);
    const left = Math.floor(bounds.x - pad);
    const top = Math.floor(bounds.y - pad);
    const area = intersect(
      { x: left, y: top, w: Math.ceil(bounds.x + bounds.w + pad) - left, h: Math.ceil(bounds.y + bounds.h + pad) - top },
      { x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT },
    );
    if (area.w < 1 || area.h < 1) return;
    const picture = await slidePicture(this.mounted, this.job.capture, {
      scale: options.outset === undefined ? RASTER_SCALE : pictureScale(area.w, area.h),
      type: 'image/png',
      only: el,
      bare: options.bare,
      area,
      fonts: options.fonts,
    });
    const key = this.media.add(new Uint8Array(await picture.blob.arrayBuffer()), 'png');
    this.elements.push({ type: 'picture', name, box: area, media: key, description: options.description, decorative: options.decorative ?? options.bare });
  }

  /** The four borders of an element. */
  private borders(style: CSSStyleDeclaration, alpha: number): Borders {
    const side = (name: 'Top' | 'Right' | 'Bottom' | 'Left'): Line | undefined => {
      const width = px(style[`border${name}Width`]);
      const lineStyle = style[`border${name}Style`];
      const color = resolveColor(style[`border${name}Color`]);
      if (width <= 0 || !color || color.alpha <= 0 || lineStyle === 'none' || lineStyle === 'hidden') return undefined;
      return { width, color: withOpacity(color, alpha), dash: dashOf(lineStyle) };
    };
    return { t: side('Top'), r: side('Right'), b: side('Bottom'), l: side('Left') };
  }

  /**
   * An element's own painting: background, border and shadow, as one
   * shape. Picture and patterned backgrounds are drawn as a picture.
   */
  private async panel(el: HTMLElement, frame: Frame, alpha: number, name: string, options: { shadow?: boolean; outline?: Point[]; border?: boolean } = {}): Promise<void> {
    const style = this.style(el);
    const image = style.backgroundImage;
    let fill: Fill = { type: 'none' };
    this.noteEffects(style, options.shadow !== false);
    if (image && image !== 'none') {
      const gradient = image.includes('url(') ? null : parseLinearGradient(image);
      if (!gradient) {
        this.job.notes.add('backgroundPicture', this.entry.number);
        await this.raster(el, name, { bare: true, fonts: false });
        return;
      }
      fill = { type: 'gradient', angle: gradient.angle, stops: gradient.stops.map((stop) => ({ pos: stop.pos, color: withOpacity(stop.color, alpha) })) };
    } else {
      const color = resolveColor(style.backgroundColor);
      if (color && color.alpha > 0) fill = { type: 'solid', color: withOpacity(color, alpha) };
    }
    const borders: Borders = options.border === false ? {} : this.borders(style, alpha);
    const sides = [borders.t, borders.r, borders.b, borders.l];
    const uniform = sides.every((line) => line && sides[0] && line.width === sides[0].width && line.color.hex === sides[0].color.hex && line.color.alpha === sides[0].color.alpha && line.dash === sides[0].dash);
    const shadow = options.shadow === false ? undefined : this.shadow(style.boxShadow, frame, alpha);
    const line = uniform ? borders.t : undefined;
    if (fill.type !== 'none' || line || shadow) {
      // CSS borders lie inside the box; office outlines straddle the edge.
      const inset = line ? line.width / 2 : 0;
      const box: Box = { ...frame.box, x: frame.box.x + inset, y: frame.box.y + inset, w: Math.max(0, frame.box.w - 2 * inset), h: Math.max(0, frame.box.h - 2 * inset) };
      const radiusValue = style.borderTopLeftRadius;
      const radius = cornerRadius(radiusValue, frame.w, frame.h) * frame.sx - inset;
      let geometry: Geometry = { preset: 'rect' };
      if (options.outline) geometry = { path: options.outline.map(([x, y]) => [x * frame.sx, y * frame.sy]), closed: true };
      else if (/%$/.test(radiusValue.trim()) && parseFloat(radiusValue) >= 50) geometry = { preset: 'ellipse' };
      else if (radius > 0.5) geometry = { preset: 'roundRect', radius };
      this.elements.push({ type: 'shape', name, box, geometry, fill, line, shadow });
    }
    if (!uniform) {
      if (sides.some(Boolean) && cornerRadius(style.borderTopLeftRadius, frame.w, frame.h) > 0.5) this.job.notes.add('borderSides', this.entry.number);
      const { w, h } = frame.box;
      const edges: [Line | undefined, Point, Point][] = [
        [borders.t, [0, (borders.t?.width ?? 0) / 2], [w, (borders.t?.width ?? 0) / 2]],
        [borders.r, [w - (borders.r?.width ?? 0) / 2, 0], [w - (borders.r?.width ?? 0) / 2, h]],
        [borders.b, [w, h - (borders.b?.width ?? 0) / 2], [0, h - (borders.b?.width ?? 0) / 2]],
        [borders.l, [(borders.l?.width ?? 0) / 2, h], [(borders.l?.width ?? 0) / 2, 0]],
      ];
      for (const [edge, a, b] of edges) {
        if (!edge) continue;
        this.elements.push({ type: 'shape', name: `${name} border`, box: frame.box, geometry: { path: [a, b], closed: false }, fill: { type: 'none' }, line: edge });
      }
    }
  }

  /** A chart over the fill and border of its frame, laid out as large as it is drawn. */
  private async chart(el: HTMLElement, frame: Frame, alpha: number, node: ChartNode, look: ChartLook, options: { shadow: boolean }): Promise<void> {
    await this.panel(el, frame, alpha, this.name('Shape'), options);
    const drawing = el.lastElementChild ?? el;
    const { box, w, h, sx } = this.frame(drawing);
    if (w < 1 || h < 1) return;
    const style = this.style(drawing);
    this.elements.push({
      type: 'chart',
      name: node.chart.title || this.name('Chart'),
      box,
      chart: node.chart,
      shown: {
        width: box.w,
        height: box.h,
        look: { ...look, size: look.size * sx },
        typeface: this.font(style, 400).font,
        boldFace: this.font(style, 600),
        opacity: alpha,
        measure: chartTextWidth(style.fontFamily),
      },
      description: node.alt || el.getAttribute('aria-label') || undefined,
    });
  }

  /** The outer `box-shadow` of an element that reaches furthest, as an office shadow. */
  private shadow(value: string | undefined, frame: Frame, alpha: number): Shadow | undefined {
    const css = parseBoxShadow(value);
    const own = css ? officeShadow(css, { w: frame.w, h: frame.h }) : null;
    return css && own ? { ...own, color: withOpacity(css.color, alpha) } : undefined;
  }

  /** Notes what an element's own painting loses as an office shape: inner, layered or growing shadows, double borders, blend modes, filters. */
  private noteEffects(style: CSSStyleDeclaration, shadow: boolean): void {
    const n = this.entry.number;
    if (shadow && style.boxShadow && style.boxShadow !== 'none') {
      const layers = splitTop(style.boxShadow);
      if (layers.some((layer) => /\binset\b/.test(layer))) this.job.notes.add('shadowInset', n);
      if (layers.filter((layer) => !/\binset\b/.test(layer)).length > 1) this.job.notes.add('shadowLayers', n);
      if ((parseBoxShadow(style.boxShadow)?.spread ?? 0) > 0) this.job.notes.add('shadowSpread', n);
    }
    if ([style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle].includes('double')) this.job.notes.add('borderDouble', n);
    if (style.mixBlendMode && style.mixBlendMode !== 'normal') this.job.notes.add('blend', n);
    if (style.filter && style.filter !== 'none' && !/^drop-shadow\(/.test(style.filter.trim())) this.job.notes.add('filter', n);
  }

  /** The color text is drawn in (gradient-clipped text takes its first stop). */
  private textColor(el: Element, alpha: number): CssColor | undefined {
    const style = this.style(el);
    let color = resolveColor(style.getPropertyValue('-webkit-text-fill-color') || style.color);
    if (color && color.alpha === 0) {
      for (let at: Element | null = el; at && at !== this.root; at = at.parentElement) {
        const own = this.style(at);
        if (own.backgroundClip === 'text' || own.getPropertyValue('-webkit-background-clip') === 'text') {
          color = parseLinearGradient(own.backgroundImage)?.stops[0]?.color ?? resolveColor(style.color);
          this.job.notes.add(own.backgroundImage.startsWith('url(') ? 'textPicture' : 'textGradient', this.entry.number);
          break;
        }
      }
    }
    return color ? withOpacity(color, alpha) : undefined;
  }

  /** Where the link around an element leads; undefined outside a link. */
  private linkAround(el: Element, block: Element): Pick<TextRun, 'href' | 'slide'> | undefined {
    const link = el.closest('a');
    const href = link && block.contains(link) ? link.getAttribute('href') : undefined;
    if (!href) return undefined;
    const target = localSlide(href);
    if (!target) return { href: isSafeHref(href) ? href : undefined };
    return { slide: this.job.slides.findIndex((item) => item.slide.id === target) + 1 || undefined };
  }

  /** The line around letters without a fill. Around filled ones PowerPoint's covers half its width of them, so theirs is left out. */
  private textOutline(style: CSSStyleDeclaration, fill: CssColor | undefined, alpha: number): TextRun['outline'] {
    const width = px(style.getPropertyValue('-webkit-text-stroke-width'));
    if (!width || !fill || fill.alpha > 0) return undefined;
    const color = resolveColor(style.getPropertyValue('-webkit-text-stroke-color'));
    return color?.alpha ? { width, color: withOpacity(color, alpha) } : undefined;
  }

  /** The runs of one paragraph element. */
  private runs(block: Element, alpha: number): TextRun[] {
    const runs: TextRun[] = [];
    const letters = new LetterCase();
    // Lines under and through the words come from as far out as the element itself.
    const outermost = block.closest('[data-open-artifacts-kind]') ?? block;
    const visit = (parent: Node): void => {
      for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.nodeValue ?? '';
          const el = child.parentElement;
          if (!text || !el) continue;
          const style = this.style(el);
          let underline = false;
          let strike = false;
          for (let at: Element | null = el; at && at !== outermost.parentElement; at = at.parentElement) {
            const decoration = this.style(at).textDecorationLine;
            underline ||= decoration.includes('underline');
            strike ||= decoration.includes('line-through');
          }
          const link = this.linkAround(el, block);
          const spacing = style.letterSpacing === 'normal' ? 0 : px(style.letterSpacing);
          const { font, bold } = this.font(style);
          const color = this.textColor(el, alpha);
          const script = el.closest('sup, sub');
          runs.push({
            text: letters.apply(text, style.textTransform),
            size: px(style.fontSize, 32),
            font,
            bold: bold || undefined,
            italic: style.fontStyle === 'italic' || style.fontStyle.startsWith('oblique') || undefined,
            underline: underline || (link ? false : undefined),
            strike: strike || undefined,
            color,
            outline: this.textOutline(style, color, alpha),
            aside: (script !== null && block.contains(script)) || undefined,
            ...link,
            spacing: spacing || undefined,
            caps: style.textTransform === 'uppercase' ? 'all' : style.fontVariantCaps.includes('small-caps') ? 'small' : undefined,
          });
        } else if (child instanceof HTMLBRElement) {
          letters.breakWord();
          runs.push({ text: '', size: px(this.style(child.parentElement ?? block).fontSize, 32), lineBreak: true });
        } else if (child instanceof HTMLElement && child.dataset.mathSource) {
          letters.breakWord();
          const style = this.style(child);
          const look = {
            size: px(style.fontSize, 32),
            font: this.font(style).font,
            bold: (parseInt(style.fontWeight, 10) || 400) >= 600 || undefined,
            color: this.textColor(child, alpha),
            ...this.linkAround(child, block),
          };
          child.dataset.mathSource.split('\n').forEach((line, at) => {
            if (at) runs.push({ text: '', size: look.size, lineBreak: true });
            if (line.trim()) runs.push({ ...look, text: line, math: line });
          });
        } else if (child instanceof Element) {
          if (this.style(child).display === 'none') continue;
          // A nested list is its own paragraphs (listParagraphs), not part of its item's line.
          if (child instanceof HTMLUListElement || child instanceof HTMLOListElement) continue;
          if (child.hasAttribute('data-open-artifacts-cell-picture')) continue;
          // The marker of a line, drawn among its words.
          if (child.getAttribute('aria-hidden') === 'true' && parent instanceof Element && parent.hasAttribute('data-open-artifacts-line')) continue;
          visit(child);
        }
      }
    };
    visit(block);
    return collapseRuns(runs, /^pre|break-spaces/.test(this.style(block).whiteSpace));
  }

  /** One paragraph from a block (or list item). */
  private paragraph(el: HTMLElement, alpha: number, extra: Partial<Paragraph> = {}): Paragraph {
    const style = this.style(el);
    const lineHeight = style.lineHeight === 'normal' ? undefined : px(style.lineHeight) || undefined;
    const rtl = style.direction === 'rtl';
    const runs = this.runs(el, alpha);
    const tagged = el.closest<HTMLElement>('[lang]');
    const stated = tagged && tagged !== this.root && this.root.contains(tagged) ? tagged.lang : undefined;
    const lang = proofingLanguage(runs.map(run => run.text).join(''), stated, this.entry.slide.lang);
    return {
      lang,
      runs: rtl ? keepLtrLines(runs) : runs,
      align: alignOf(style.textAlign, rtl),
      ...(rtl ? { rtl: true as const } : {}),
      lineHeight,
      spaceBefore: px(style.marginBlockStart) || undefined,
      spaceAfter: px(style.marginBlockEnd) || undefined,
      tabs: tabStopsOf(el),
      endSize: px(style.fontSize, 32),
      endFont: this.font(style).font,
      ...extra,
    };
  }

  /** Draws the marker of a line as its paragraph's bullet, or types it before the words. `drawn` is how the page sets it beside `words`. */
  private drawMarker(p: Paragraph, marker: Marker, drawn: CSSStyleDeclaration, words: CSSStyleDeclaration, alpha: number): void {
    const { bullet } = p;
    const first = p.runs.find((run) => run.text.trim());
    const ink = resolveColor(drawn.color);
    const color = ink ? withOpacity(ink, alpha) : undefined;
    const font = drawn.fontFamily === words.fontFamily ? undefined : this.font(drawn).font;
    if (bullet) {
      bullet.sizePct = markerPercent(px(drawn.fontSize), first?.size ?? p.endSize);
      if (bullet.type === 'picture') return;
      // The letters of a marker are hollow where the words are; a dot or a square is filled.
      const lettered = bullet.type === 'number' || bullet.ownFont;
      const shown = (lettered ? first?.outline?.color : undefined) ?? color;
      if (shown && (shown.hex !== first?.color?.hex || shown.alpha !== first.color.alpha)) bullet.color = shown;
      if (lettered || font) bullet.font ??= font ?? p.endFont;
    } else if (marker.prefix) {
      this.job.notes.add('markerText', this.entry.number);
      p.runs.unshift({
        text: marker.prefix, size: px(drawn.fontSize, p.endSize), font: font ?? p.endFont,
        color: first?.outline ? first.color : color, outline: first?.outline, aside: true,
        bold: this.font(drawn).bold || undefined, italic: drawn.fontStyle === 'italic' || undefined,
      });
    }
  }

  /** The files of the pictures that mark lines, by their address. */
  private async markerPictures(looks: LineLooks): Promise<ReadonlyMap<string, string>> {
    const { assets } = this.job.capture;
    const files = new Map<string, string>();
    for (const look of looks) {
      if (!look?.image || look.inside || files.has(look.image) || svgPicture(look.image)) continue;
      const url = assets.url(look.image);
      const known = this.media.known(url);
      const picture = known ? null : await assets.picture(look.image);
      const file = known ?? (picture && this.media.add(picture.data, picture.type, url));
      if (file) files.set(look.image, file);
    }
    return files;
  }

  /**
   * The paragraphs of a list, one per item (bullets hang in the list's left
   * padding); a nested list's items follow their parent item, one level in.
   * `ownMargins` adds the list's own margins around them, for a list among
   * other blocks.
   */
  private listParagraphs(list: HTMLElement, alpha: number, lines: LineLooks, pictures: ReadonlyMap<string, string>, ownMargins = true, level = 0, outer = 0): LaidText {
    const style = this.style(list);
    const items = Array.from(list.children).filter((child): child is HTMLLIElement => child instanceof HTMLLIElement);
    const gutter = px(style.paddingInlineStart);
    const ordered = list instanceof HTMLOListElement ? list : undefined;
    const reversed = ordered?.reversed ?? false;
    const start = ordered?.hasAttribute('start') ? ordered.start : reversed ? items.length : 1;
    const places = countPlaces(items.map((item) => ({ type: item.style.listStyleType, value: item.hasAttribute('value') ? item.value : undefined })), start, reversed);
    const paragraphs: Paragraph[] = [];
    const elements: HTMLElement[] = [];
    const hung: Array<HungItem & { p: Paragraph }> = [];
    const between = style.display === 'flex' && style.flexDirection === 'column' ? px(style.rowGap) : 0;
    // An item's margins sit around all it holds, nested lists included; touching margins collapse to the larger one.
    const widen = (p: Paragraph | undefined, side: 'spaceBefore' | 'spaceAfter', margin: number): void => {
      if (p && margin > (p[side] ?? 0)) p[side] = margin;
    };
    items.forEach((item, index) => {
      const css = this.style(item);
      const nested = Array.from(item.children).filter((c): c is HTMLElement => c instanceof HTMLUListElement || c instanceof HTMLOListElement);
      const own = this.runs(item, alpha).some((run) => run.text.trim() || run.lineBreak);
      const first = paragraphs.length;
      if (own || nested.length === 0) {
        const { start: from, index: count, again } = places[index]!;
        const inside = css.listStylePosition === 'inside';
        const image = inside ? undefined : lines[Number(item.dataset.openArtifactsItem)]?.image;
        const media = image && pictures.get(image);
        const marker: Marker = media ? { bullet: { type: 'picture', media } } : listMarker(css.listStyleType, inside, from, reversed, count, again);
        const hangs = Boolean(marker.bullet || marker.hanging);
        const indent: Pick<Paragraph, 'marginLeft' | 'hanging'> = hangs ? { hanging: gutter } : firstLine(css.textIndent, item.offsetWidth);
        const p = ownSpacing(this.paragraph(item, alpha, {
          bullet: marker.bullet, level, hanging: indent.hanging,
          marginLeft: outer + gutter + px(css.marginInlineStart) + (indent.marginLeft ?? 0) || undefined,
          marginRight: px(css.marginInlineEnd) || undefined,
          spaceBefore: undefined, spaceAfter: undefined,
        }));
        // PowerPoint shows no marker beside a line without words.
        if (!p.runs.length && (marker.bullet || marker.prefix)) p.runs.push({ text: '\u00a0', size: p.endSize, font: p.endFont });
        if (hangs && !media) hung.push({ p, item, size: p.endSize, font: p.endFont, marker: outsideMarker(css.listStyleType, from + (reversed ? -count : count)) });
        this.drawMarker(p, marker, getComputedStyle(item, '::marker'), css, alpha);
        paragraphs.push(p);
        elements.push(item);
      }
      for (const sub of nested) {
        const inner = this.listParagraphs(sub, alpha, lines, pictures, true, level + 1, outer + gutter);
        paragraphs.push(...inner.paragraphs);
        elements.push(...inner.elements);
      }
      widen(paragraphs[first], 'spaceBefore', px(css.marginBlockStart) + (index ? between : 0));
      widen(paragraphs[paragraphs.length - 1], 'spaceAfter', px(css.marginBlockEnd));
    });
    if (hung.length) {
      const hanging = listHanging(gutter, hung, lines.some(Boolean));
      for (const { p } of hung) p.hanging = hanging;
    }
    if (level === 0) {
      // The list itself is a flex item, so its own margins stay apart from its items'.
      collapseGaps(paragraphs);
      // The room an item keeps above its words is part of the item, and stays whole.
      paragraphs.forEach((p, i) => (p.spaceBefore = (p.spaceBefore ?? 0) + px(this.style(elements[i]!).paddingBlockStart) || undefined));
      const head = paragraphs[0];
      const tail = paragraphs[paragraphs.length - 1];
      if (head && ownMargins) head.spaceBefore = (head.spaceBefore ?? 0) + px(style.marginBlockStart) || undefined;
      if (tail && ownMargins) tail.spaceAfter = (tail.spaceAfter ?? 0) + px(style.marginBlockEnd) || undefined;
    } else {
      widen(paragraphs[0], 'spaceBefore', px(style.marginBlockStart));
      widen(paragraphs[paragraphs.length - 1], 'spaceAfter', px(style.marginBlockEnd));
    }
    return { paragraphs, elements };
  }

  /** The paragraphs of a block of text: one for each line where lines are drawn one by one. */
  private blockParagraphs(el: HTMLElement, alpha: number, block: TextNode, pictures: ReadonlyMap<string, string>): LaidText {
    const style = this.style(el);
    const lines = Array.from(el.querySelectorAll<HTMLElement>('[data-open-artifacts-line]'));
    if (!lines.length) return { paragraphs: [ownSpacing(this.paragraph(el, alpha, firstLine(style.textIndent, el.offsetWidth)))], elements: [el] };
    const markers = cellMarkers(drawnLines(block.runs, block), (image) => pictures.get(image));
    const paragraphs = lines.map((line, i) => {
      const css = this.style(line);
      const marker: Marker = markers[i] ?? {};
      const shift = px(css.marginInlineStart);
      const hangs = Boolean(marker.bullet || marker.hanging);
      const indent: Pick<Paragraph, 'marginLeft' | 'hanging'> = hangs ? { marginLeft: LINE_MARKER_ROOM, hanging: LINE_MARKER_ROOM } : firstLine(css.textIndent, line.offsetWidth);
      const p = ownSpacing(this.paragraph(line, alpha, {
        bullet: marker.bullet, hanging: indent.hanging,
        marginLeft: Math.max(hangs ? LINE_MARKER_ROOM : 0, (indent.marginLeft ?? 0) + shift) || undefined,
        marginRight: px(css.marginInlineEnd) || undefined,
      }));
      const drawn = line.firstElementChild?.getAttribute('aria-hidden') === 'true' ? line.firstElementChild : line;
      this.drawMarker(p, marker, this.style(drawn), css, alpha);
      return p;
    });
    const head = paragraphs[0]!;
    const tail = paragraphs[paragraphs.length - 1]!;
    head.spaceBefore = (head.spaceBefore ?? 0) + px(style.marginBlockStart) || undefined;
    tail.spaceAfter = (tail.spaceAfter ?? 0) + px(style.marginBlockEnd) || undefined;
    return { paragraphs, elements: lines };
  }

  /** The paragraphs of a text, a list or a text box, each with the element it was read from. */
  private async wordsOf(el: HTMLElement, node: TextNode | ListNode | TextBoxNode, alpha: number): Promise<LaidText> {
    const blocks = node.kind === 'textbox' ? boxBlocks(node).map(({ block }) => block) : [node];
    const pictures = await this.markerPictures(blocks.flatMap(({ lineLooks = [] }) => lineLooks));
    // Items carry their place among all the items of the element.
    const looks = blocks.flatMap((block) => (block.kind === 'list' ? block.items.map((_, i) => block.lineLooks?.[i]) : []));
    if (node.kind === 'list') return this.listParagraphs(el, alpha, looks, pictures, false);
    if (node.kind === 'text') {
      const words = this.blockParagraphs(el, alpha, node, pictures);
      words.paragraphs[0]!.spaceBefore = undefined;
      words.paragraphs[words.paragraphs.length - 1]!.spaceAfter = undefined;
      return words;
    }
    const gap = px(this.style(el).rowGap);
    const words: LaidText = { paragraphs: [], elements: [] };
    for (const child of Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-open-artifacts-block]'))) {
      const block = blocks[Number(child.dataset.openArtifactsBlock)];
      if (!block) continue;
      const added = block.kind === 'list' ? this.listParagraphs(child, alpha, looks, pictures) : this.blockParagraphs(child, alpha, block, pictures);
      const last = words.paragraphs[words.paragraphs.length - 1];
      if (last && gap) last.spaceAfter = (last.spaceAfter ?? 0) + gap;
      words.paragraphs.push(...added.paragraphs);
      words.elements.push(...added.elements);
    }
    return words;
  }

  /** Text, lists and text boxes as a text box over their panel. */
  private async text(el: HTMLElement, node: TextNode | ListNode | TextBoxNode, frame: Frame, alpha: number, owner?: ShapeElement): Promise<void> {
    const style = this.style(el);
    const { paragraphs, elements } = await this.wordsOf(el, node, alpha);
    if (!paragraphs.some((p) => p.runs.some((run) => run.text.trim()))) return;
    const flow = flowOf(style.writingMode);
    const start = startSide(flow, style.direction === 'rtl');
    const inset: Edges = {
      l: px(style.paddingLeft) + px(style.borderLeftWidth),
      t: px(style.paddingTop) + px(style.borderTopWidth),
      r: px(style.paddingRight) + px(style.borderRightWidth),
      b: px(style.paddingBottom) + px(style.borderBottomWidth),
    };
    // The paragraphs of a list hold the room for its markers themselves.
    if (node.kind === 'list') inset[start] -= px(style.paddingInlineStart);
    const held = holdHanging(paragraphs);
    const columns = textColumns(style, held.out + Math.max(0, ...paragraphs.map(({ hanging = 0 }) => hanging)));
    const across = el.offsetWidth - inset.l - inset.r + held.out;
    const column = columns ? (across - px(style.columnGap, px(style.fontSize)) * (columns.count - 1)) / columns.count : across;
    const lines = (): number[] => elements.map((block) => lineCount(block, frame.box.rot ?? 0, frame.sy));
    const single = lines().every((count) => count <= 1);
    const side = commonSide(paragraphs);
    let body: TextBody = {
      paragraphs: held.paragraphs.map((p) => ({ ...p, tabs: keptTabs(p, column, flow !== undefined) })),
      inset, anchor: anchorOf(style), wrap: !single || !side || columns !== undefined, vert: flow, columns,
    };
    if (node.kind === 'list' && !flow) body = edgeSpaceAsInset(body);
    body = scaleText(body, frame.sx, frame.sy);
    const outward = scaleEdges({ ...NO_EDGES, [start]: -held.out }, frame.sx, frame.sy);
    const first = body.paragraphs[0]!;
    const oneLine = single && body.paragraphs.length === 1 && (first.lineHeight ?? 0) <= (flow ? frame.box.w : frame.box.h) + 1;
    const total = (): number => lines().reduce((sum, count) => sum + count, 0);
    // A shape and its label should move together in the destination app.
    // The label wrapper uses local insets, even on a rotated shape. Office
    // already reserves a text rectangle inside ellipses, diamonds and round corners.
    const label = owner && el.parentElement ? this.style(el.parentElement) : null;
    const preset = owner && 'preset' in owner.geometry ? owner.geometry.preset : undefined;
    const corner = owner && 'radius' in owner.geometry ? owner.geometry.radius * (1 - Math.SQRT1_2) : 0;
    const share = preset === 'ellipse' ? (1 - Math.SQRT1_2) / 2 : preset === 'diamond' ? 0.25 : 0;
    const nativeX = owner && share ? owner.box.w * share : corner;
    const nativeY = owner && share ? owner.box.h * share : corner;
    const lost = label ? Math.max(0, nativeX - px(label.left) * frame.sx) + Math.max(0, nativeX - px(label.right) * frame.sx) : 0;
    // Words that would break elsewhere in the smaller rectangle keep a box of their own.
    if (owner && label && (single || flow || holdsNarrower(el, lost / frame.sx, total))) {
      const room = addEdges(addEdges(body.inset, outward), {
        l: Math.max(0, px(label.left) * frame.sx - nativeX),
        r: Math.max(0, px(label.right) * frame.sx - nativeX),
        t: Math.max(0, px(label.top) * frame.sy - nativeY),
        b: Math.max(0, px(label.bottom) * frame.sy - nativeY),
      });
      const seated = seatText(body, oneLine, room);
      owner.text = { ...seated.body, anchor: anchorOf(label), inset: withinEdges(addEdges(room, seated.edges)) };
      return;
    }
    const seated = seatText(body, oneLine);
    const slack = Math.max(4, frame.box.w * TEXT_SLACK);
    const spare: Partial<Edges> = side && !flow && !columns && (single || !breaksClosely(el, slack / frame.sx, total)) ? sideRoom(side, slack) : {};
    const box = moveEdges(frame.box, addEdges(addEdges(outward, seated.edges), spare));
    this.elements.push({ type: 'shape', name: this.name('Text'), box, geometry: { preset: 'rect' }, fill: { type: 'none' }, text: seated.body, textBox: true });
  }

  /** The words of a table cell: a paragraph for each line where lines are drawn one by one. `room` is what its padding holds for markers. */
  private async cellText(cell: HTMLElement, alpha: number, node: CellNode | undefined, look: StyleMap): Promise<{ paragraphs: Paragraph[]; room: number }> {
    const list = cellListMarker(look) !== undefined;
    const em = px(this.style(cell).fontSize, 32);
    const hang = /\bhanging\b/.test(look['text-indent'] ?? '') ? px(look['text-indent']) : 0;
    const room = hang || (list ? em * CELL_MARKER_ROOM : 0);
    const items = cell.querySelectorAll('li');
    const lines = node && cellLines(node, look);
    if (!lines || lines.length !== items.length) {
      return { paragraphs: cellSpacing([{ ...this.paragraph(cell, alpha), spaceBefore: undefined, spaceAfter: undefined }], em), room: 0 };
    }
    const pictures = await this.markerPictures(lines.map(({ look }) => look));
    const markers = cellMarkers(lines, (image) => pictures.get(image));
    const paragraphs = lines.map((line, i) => {
      const item = items[i]!;
      const { bullet } = markers[i]!;
      const p = this.paragraph(item, alpha, { bullet, ...cellLineIndent(line, { room, em, list }), spaceAfter: undefined });
      if (i === 0) p.spaceBefore = undefined;
      this.drawMarker(p, markers[i]!, getComputedStyle(item, '::marker'), this.style(item), alpha);
      return p;
    });
    return { paragraphs: cellSpacing(paragraphs, em), room: list ? room : 0 };
  }

  /** A table: its wrapper's panel, then the table as a native table. */
  private async table(wrapper: HTMLElement, frame: Frame, alpha: number, node?: TableNode): Promise<void> {
    await this.panel(wrapper, frame, alpha, this.name('Shape'));
    const table = wrapper.querySelector('table');
    if (!table || table.rows.length === 0) return;
    const own = this.frame(table);
    if (own.box.rot) this.job.notes.add('rotatedTable', this.entry.number);
    const rows = Array.from(table.rows);
    const header = Array.from(rows[0]!.cells).every(cell => cell.tagName === 'TH');
    const rtl = this.style(table).direction === 'rtl';
    const looks = node && tableCellStyles(node);
    const columns = Array.from(rows[0]!.cells).map((cell) => cell.offsetWidth * own.sx);
    // Store the physical grid from left to right. Readers that ignore table
    // direction then agree with the browser, including unequal column widths.
    if (rtl) columns.reverse();
    const out: TableElement['rows'] = [];
    for (const row of rows) {
      const rowStyle = this.style(row);
      const rowColor = resolveColor(rowStyle.backgroundColor);
      const cells: TableCell[] = [];
      for (const cell of Array.from(row.cells)) {
        const style = this.style(cell);
        const color = resolveColor(style.backgroundColor);
        const background = color && rowColor ? overlay(color, rowColor) : color ?? rowColor;
        const vertical = style.verticalAlign;
        const colspan = cell.colSpan > 1 ? cell.colSpan : undefined;
        const rowspan = cell.rowSpan > 1 ? cell.rowSpan : undefined;
        const [r = 0, c = 0] = (cell.dataset.openArtifactsCell ?? '').split(':').map(Number);
        const { paragraphs, room } = await this.cellText(cell, alpha, node?.rows[r]?.cells[c], looks?.(r, c) ?? {});
        const inset = addEdges(this.roomBeside(cell, own, commonSide(paragraphs)), style.direction === 'rtl' ? { r: -room } : { l: -room });
        cells.push({
          text: scaleText({
            paragraphs,
            inset,
            anchor: vertical === 'middle' ? 'ctr' : vertical === 'bottom' ? 'b' : 't',
            wrap: style.whiteSpace !== 'pre',
          }, own.sx, own.sy),
          fill: background?.alpha ? { type: 'solid', color: withOpacity(background, alpha) } : { type: 'none' },
          borders: this.borders(style, alpha),
          ...(colspan ? { colspan } : {}),
          ...(rowspan ? { rowspan } : {}),
        });
      }
      out.push({ height: row.offsetHeight * own.sy, cells: rtl ? cells.reverse() : cells });
    }
    const width = columns.reduce((sum, w) => sum + w, 0);
    const height = out.reduce((sum, row) => sum + row.height, 0);
    const [cx, cy] = own.toSlide(own.w / 2, own.h / 2);
    const box = { x: cx - width / 2, y: cy - height / 2, w: width, h: height };
    const { x, y, moved } = tablePlace(box, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT });
    if (moved) this.job.notes.add('tableOffSlide', this.entry.number);
    this.elements.push({ type: 'table', header, name: this.name('Table'), box: { ...box, x, y }, columns, rows: out });
    if (node) await this.cellPictures(table, node, own, [x - box.x, y - box.y]);
  }

  /** The padding of a cell, in its own px, with room for the pictures drawn beside its words. */
  private roomBeside(cell: HTMLElement, table: Frame, side: 'l' | 'ctr' | 'r' | undefined): Edges {
    const style = this.style(cell);
    const padding = { l: px(style.paddingLeft), t: px(style.paddingTop), r: px(style.paddingRight), b: px(style.paddingBottom) };
    const words = cell.querySelector<HTMLElement>('[data-open-artifacts-cell-words]');
    if (!words?.parentElement || table.box.rot) return padding;
    const outer = cell.getBoundingClientRect();
    const inner = words.getBoundingClientRect();
    const place = { x: (inner.x - outer.x) / table.sx, y: (inner.y - outer.y) / table.sy, w: inner.width / table.sx, h: inner.height / table.sy };
    return besidePicture({ w: cell.offsetWidth, h: cell.offsetHeight }, place, padding, side, this.style(words.parentElement).flexDirection === 'column');
  }

  /** The pictures and icons in the cells of a table, laid over it by as much as it moved: the cells of a file hold words alone. */
  private async cellPictures(table: HTMLTableElement, node: TableNode, own: Frame, [right, down]: Point): Promise<void> {
    for (const cell of Array.from(table.querySelectorAll<HTMLElement>('[data-open-artifacts-cell]'))) {
      const [r = 0, c = 0] = (cell.dataset.openArtifactsCell ?? '').split(':').map(Number);
      const { before = [], after = [] } = node.rows[r]?.cells[c] ?? {};
      const pictures = [...before, ...after];
      for (const [i, holder] of Array.from(cell.querySelectorAll<HTMLElement>('[data-open-artifacts-cell-picture]')).entries()) {
        const picture = pictures[i];
        const el = holder.firstElementChild;
        if (!picture || !(el instanceof HTMLElement)) continue;
        const from = this.elements.length;
        await this.cellPicture(holder, el, picture, own);
        if (!right && !down) continue;
        const move = (box: Box): Box => ({ ...box, x: box.x + right, y: box.y + down });
        for (const element of this.elements.slice(from)) {
          if ('box' in element) element.box = move(element.box);
          if (element.type === 'group') element.shapes = element.shapes.map((shape) => ({ ...shape, box: move(shape.box) }));
        }
      }
    }
  }

  /** One of those pictures. `el` draws it, on its own or in a frame that crops it, and `holder` is around that. */
  private async cellPicture(holder: HTMLElement, el: HTMLElement, picture: CellPicture, table: Frame): Promise<void> {
    const alpha = this.opacity(el);
    const frame = this.uprightFrame(el, table);
    const { box } = frame;
    if (alpha <= 0.001 || box.w < 0.5 || box.h < 0.5) return;
    if (picture.kind === 'image') {
      const { filter, borderTopLeftRadius, borderTopWidth, paddingTop } = this.style(el);
      const framed = !(el instanceof HTMLImageElement);
      const dressed = filter !== 'none' || [borderTopLeftRadius, borderTopWidth, paddingTop].some((size) => px(size) > 0);
      if (framed) await this.image(el, frame, alpha, picture);
      else if (!dressed) await this.image(holder, this.uprightFrame(holder, table), alpha, picture);
      else await this.raster(el, this.name('Picture'), { fonts: false, description: picture.alt, decorative: picture.decorative });
      return;
    }
    const icon = picture.kind === 'icon';
    const name = this.name(icon ? 'Icon' : 'Graphic');
    const words = icon ? { description: picture.ariaLabel ?? picture.name } : { description: picture.alt, decorative: picture.decorative };
    const svg = el.querySelector('svg');
    const flat: Frame = { ...frame, w: box.w, h: box.h, sx: 1, sy: 1 };
    if (!svg || !this.drawing(icon ? el : svg, svg, flat, alpha, name, words)) await this.raster(el, name, { fonts: false, ...words });
  }

  /** Where something in a table stands once the table is placed upright. */
  private uprightFrame(el: HTMLElement, table: Frame): Frame {
    const drawn = el.getBoundingClientRect();
    const turned = table.box.rot ?? 0;
    const w = turned ? el.offsetWidth * table.sx : drawn.width;
    const h = turned ? el.offsetHeight * table.sy : drawn.height;
    const back = (-turned * Math.PI) / 180;
    const [mx, my] = table.toSlide(table.w / 2, table.h / 2);
    const dx = drawn.x + drawn.width / 2 - this.origin.left - mx;
    const dy = drawn.y + drawn.height / 2 - this.origin.top - my;
    const x = mx + dx * Math.cos(back) - dy * Math.sin(back) - w / 2;
    const y = my + dx * Math.sin(back) + dy * Math.cos(back) - h / 2;
    const sx = w / (el.offsetWidth || w || 1);
    const sy = h / (el.offsetHeight || h || 1);
    return { box: { x, y, w, h }, w: el.offsetWidth, h: el.offsetHeight, sx, sy, toSlide: (left, top) => [x + left * sx, y + top * sy] };
  }

  /** A picture frame: its panel, then the picture, cropped to what shows. */
  private async image(el: HTMLElement, frame: Frame, alpha: number, node: ImageNode | undefined, mask?: [number, number][]): Promise<void> {
    const style = this.style(el);
    const img = Array.from(el.children).find((child): child is HTMLImageElement => child instanceof HTMLImageElement) ?? null;
    const src = img ? img.currentSrc || img.getAttribute('src') || '' : '';
    const known = src ? this.media.known(this.job.capture.assets.url(src)) : undefined;
    const picture = src && !known ? await this.job.capture.assets.picture(src) : null;
    const clip: Rect = { x: el.clientLeft, y: el.clientTop, w: el.clientWidth, h: el.clientHeight };
    // An outline of the picture's own cuts off its frame's border and shadow with the rest.
    const outlined = Boolean(node?.outline);
    const borders: Borders = outlined ? {} : this.borders(style, alpha);
    const plain = !outlined && !borders.t && !borders.r && !borders.b && !borders.l;
    let placed = false;
    if (img && (picture || known)) {
      const inside = img.offsetParent === el;
      const imgBox: Rect = {
        x: inside ? el.clientLeft + img.offsetLeft : img.offsetLeft - el.offsetLeft,
        y: inside ? el.clientTop + img.offsetTop : img.offsetTop - el.offsetTop,
        w: img.offsetWidth, h: img.offsetHeight,
      };
      const own = this.style(img);
      const natural = { w: img.naturalWidth || picture?.width || imgBox.w, h: img.naturalHeight || picture?.height || imgBox.h };
      const content = objectContentRect(own.objectFit, own.objectPosition, imgBox, natural);
      const visible = intersect(content, intersect(imgBox, clip));
      const cut = mask ? polygonOutline(mask, visible) : undefined;
      if (cut === null && node && mask) {
        await this.clippedPicture(el, node, frame, mask);
        return;
      }
      const whole = Math.abs(visible.x - clip.x) < 1 && Math.abs(visible.y - clip.y) < 1 && Math.abs(visible.w - clip.w) < 1 && Math.abs(visible.h - clip.h) < 1;
      // The frame's shadow goes on the picture when the picture fills it.
      await this.panel(el, frame, alpha, this.name('Shape'), { shadow: !outlined && !(whole && plain), outline: mask, border: !outlined });
      if (visible.w >= 0.5 && visible.h >= 0.5 && content.w > 0 && content.h > 0 && (!cut || cut.length > 0)) {
        const key = known ?? this.media.add(picture!.data, picture!.type, this.job.capture.assets.url(src));
        const crop = {
          l: (visible.x - content.x) / content.w,
          t: (visible.y - content.y) / content.h,
          r: (content.x + content.w - visible.x - visible.w) / content.w,
          b: (content.y + content.h - visible.y - visible.h) / content.h,
        };
        const cropped = crop.l > 0.0005 || crop.t > 0.0005 || crop.r > 0.0005 || crop.b > 0.0005;
        const [cx, cy] = frame.toSlide(visible.x + visible.w / 2, visible.y + visible.h / 2);
        const w = visible.w * frame.sx;
        const h = visible.h * frame.sy;
        const radiusValue = style.borderTopLeftRadius;
        const radius = whole ? cornerRadius(radiusValue, frame.w, frame.h) * frame.sx : 0;
        const oval = whole && /%$/.test(radiusValue.trim()) && parseFloat(radiusValue) >= 50;
        const outline = cut ?? (whole ? undefined : this.roundedCut(el, style, visible, clip));
        const element: PictureElement = {
          type: 'picture',
          name: this.name(node?.video ? 'Video' : 'Picture'),
          box: { x: cx - w / 2, y: cy - h / 2, w, h, rot: frame.box.rot },
          media: key,
          vector: outline ? undefined : await this.vectorOf(src),
          crop: cropped ? crop : undefined,
          radius: !oval && radius > 0.5 ? radius : undefined,
          oval: oval || undefined,
          outline: outline?.map(([x, y]) => [x * frame.sx, y * frame.sy] as const),
          shadow: whole && plain ? this.shadow(style.boxShadow, frame, alpha) : undefined,
          alpha: alpha < 1 ? alpha : undefined,
          flipH: node?.flip === 'x' || node?.flip === 'xy' ? true : undefined,
          flipV: node?.flip === 'y' || node?.flip === 'xy' ? true : undefined,
          reflection: node?.reflection,
          contactShadow: outlined ? undefined : node?.contactShadow,
          description: node?.alt || undefined,
          decorative: node?.decorative,
        };
        this.elements.push(element);
        const clipSrc = node && wholeClip(node);
        const asShown = alpha > 0.999 && !svgPicture(src) && [style, own].every(({ filter }) => !filter || filter === 'none');
        if (node && clipSrc && asShown) {
          this.media.covers.push({ picture: element, node, src: clipSrc, size: natural, slide: this.entry.number });
          return;
        }
      }
      placed = true;
      if (node?.video) noteStill(this.job.notes, this.entry.number, node, true);
    } else if (mask && node?.video) {
      await this.clippedPicture(el, node, frame, mask);
      return;
    } else {
      await this.panel(el, frame, alpha, this.name('Shape'), { shadow: !outlined, outline: mask, border: !outlined });
    }
    if (placed) return;
    if (node?.video) {
      noteStill(this.job.notes, this.entry.number, node, false);
      if (!isSoundFile(node.video.src)) this.videoPlaceholder(frame, alpha);
    } else if (src) {
      this.job.notes.add('picture', this.entry.number);
    }
  }

  /** A picture cut to its own outline, along points on it. */
  private async outlinedPicture(el: HTMLElement, frame: Frame, alpha: number, node: ImageNode): Promise<void> {
    const parts = traceOutline(this.style(el).clipPath.split('"')[1] ?? '', IDENTITY)?.parts ?? [];
    const points = parts.flat();
    const cut = parts.length === 1 ? polygonOutline(points, { x: 0, y: 0, w: frame.w, h: frame.h }) : null;
    if (!points.length) await this.image(el, frame, alpha, node);
    else if (!cut) await this.clippedPicture(el, node, frame, points);
    else if (cut.length) await this.image(el, frame, alpha, node, cut);
  }

  /** The drawing behind a picture, when the file at `src` is an SVG that PowerPoint can draw. */
  private async vectorOf(src: string): Promise<string | undefined> {
    const { assets } = this.job.capture;
    const vector = (await assets.picture(src))?.vector;
    return vector && this.media.add(vector, 'svg', `${assets.url(src)} drawing`);
  }

  /**
   * The outline of a picture that leaves a gap inside its rounded frame, cut
   * where it reaches into the frame's curves (inside the borders).
   */
  private roundedCut(el: HTMLElement, style: CSSStyleDeclaration, picture: Rect, clip: Rect): Array<[number, number]> | undefined {
    const values = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius] as const;
    const outer = cornerRadii(values, el.offsetWidth, el.offsetHeight);
    if (!outer.some((r) => r.x > 0.5 && r.y > 0.5)) return undefined;
    const [l, t, r, b] = [style.borderLeftWidth, style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth].map(px) as [number, number, number, number];
    const sides: Array<[number, number]> = [[l, t], [r, t], [r, b], [l, b]];
    const inner = outer.map((radius, i) => ({ x: Math.max(0, radius.x - sides[i]![0]), y: Math.max(0, radius.y - sides[i]![1]) }));
    return pictureOutline(picture, clip, inner);
  }

  /** A dark frame with a play mark, for a video without a poster picture. */
  private videoPlaceholder(frame: Frame, alpha: number): void {
    this.elements.push({ type: 'shape', name: this.name('Video'), box: frame.box, geometry: { preset: 'rect' }, fill: { type: 'solid', color: { hex: '111111', alpha: 0.9 * alpha } } });
    const size = Math.min(frame.box.w, frame.box.h) * 0.25;
    if (size < 4) return;
    const [cx, cy] = frame.toSlide(frame.w / 2, frame.h / 2);
    this.elements.push({
      type: 'shape',
      name: this.name('Play'),
      box: { x: cx - size / 2, y: cy - size / 2, w: size, h: size, rot: frame.box.rot },
      geometry: { path: [[size * 0.15, 0], [size, size / 2], [size * 0.15, size]], closed: true },
      fill: { type: 'solid', color: withOpacity(WHITE, 0.9 * alpha) },
    });
  }

  /** Whether an element around this one cuts part of `box` (slide px) off. */
  private cutOff(el: Element, box: Rect): boolean {
    for (let at = el.parentElement; at && at !== this.root; at = at.parentElement) {
      const { overflowX, overflowY, clipPath } = this.style(at);
      const clips = (clipPath && clipPath !== 'none') || overflowX !== 'visible' || overflowY !== 'visible';
      if (!clips || !at.getClientRects().length) continue;
      const edge = at.getBoundingClientRect();
      const x = edge.left - this.origin.left;
      const y = edge.top - this.origin.top;
      if (box.x < x - 0.5 || box.y < y - 0.5 || box.x + box.w > x + edge.width + 0.5 || box.y + box.h > y + edge.height + 0.5) return true;
    }
    return false;
  }

  /** A rectangle or ellipse. Where fill and outline overlap, office shapes show both through a shared opacity. */
  private async plainShape(el: HTMLElement, frame: Frame, alpha: number): Promise<void> {
    const name = this.name('Shape');
    const style = this.style(el);
    const filled = style.backgroundImage !== 'none' || (resolveColor(style.backgroundColor)?.alpha ?? 0) > 0;
    const seeThrough = alpha < 0.999 && filled && Object.values(this.borders(style, alpha)).some(Boolean);
    if (seeThrough || this.cutOff(el, frame.box)) await this.raster(el, name, { bare: true, fonts: false, outset: 0 });
    else await this.panel(el, frame, alpha, name);
  }

  /** The color a drawing's own `fill` or `stroke` names, variables of the page included. */
  private drawnColor(svg: Element, value: string): CssColor | null {
    const variable = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    const color = variable ? this.style(svg).getPropertyValue(variable).trim() : value;
    if (color.toLowerCase() === 'currentcolor') return resolveColor(this.style(svg).color);
    return color && !color.includes('var(') && CSS.supports('color', color) ? resolveColor(color) : null;
  }

  /**
   * A simple drawing as shapes: one, or a group of them. False when the
   * drawing, or what is done to it on the slide, needs a picture.
   */
  private drawing(el: Element, svg: Element, frame: Frame, alpha: number, name: string, words: { description?: string; decorative?: boolean }): boolean {
    if (this.media.drawings >= DRAWINGS_PER_FILE || frame.box.rot || Math.abs(frame.sx - 1) > 0.001 || Math.abs(frame.sy - 1) > 0.001) return false;
    const style = this.style(el);
    const effects = [style.filter, style.boxShadow, style.backgroundImage, style.clipPath, style.maskImage].some((value) => value && value !== 'none');
    const edges = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft, style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
    const dressed = effects || edges.some((edge) => px(edge) > 0) || (el === svg && px(style.borderTopLeftRadius) > 0) || (resolveColor(style.backgroundColor)?.alpha ?? 0) > 0 || (style.mixBlendMode && style.mixBlendMode !== 'normal');
    if (dressed || this.cutOff(el, frame.box)) return false;
    const copy = svg.cloneNode(true) as Element;
    // The frame's own style is measured above; only the drawing's is left to read.
    copy.removeAttribute('style');
    const shapes = svgDrawing(new XMLSerializer().serializeToString(copy), frame, {
      current: resolveColor(this.style(svg).color) ?? BLACK,
      resolve: (value) => this.drawnColor(svg, value),
    });
    if (!shapes || (alpha < 0.999 && (shapes.length > 1 || (shapes[0]!.fill && shapes[0]!.line)))) return false;
    const drawn = shapes.map(({ box, steps, filled, fill, line }): ShapeElement => ({
      type: 'shape',
      name,
      box: { ...box, x: frame.box.x + box.x, y: frame.box.y + box.y },
      geometry: { steps, filled },
      fill: fill ? { type: 'solid', color: withOpacity(fill, alpha) } : { type: 'none' },
      line: line && { ...line, color: withOpacity(line.color, alpha) },
    }));
    if (drawn.length === 1) {
      this.elements.push({ ...drawn[0]!, ...words });
    } else {
      const x = Math.min(...drawn.map(({ box }) => box.x));
      const y = Math.min(...drawn.map(({ box }) => box.y));
      const w = Math.max(...drawn.map(({ box }) => box.x + box.w)) - x;
      const h = Math.max(...drawn.map(({ box }) => box.y + box.h)) - y;
      this.elements.push({ type: 'group', name, box: { x, y, w, h }, shapes: drawn.map((shape) => ({ ...shape, decorative: true })), ...words });
    }
    this.media.drawings += 1;
    return true;
  }

  /** Polygon and line shapes as custom shapes; free outlines, shading and other than straight gradients as a picture. */
  private async shape(svg: SVGSVGElement, frame: Frame, alpha: number, node: ShapeNode): Promise<void> {
    const { w, h } = frame.box;
    const stroke = parseStroke(node.style.border);
    const face = svg.querySelector('polygon');
    const free = node.outline || node.lines?.length || node.shades?.length;
    const paint = svg.parentElement?.querySelector<HTMLElement>(':scope > [data-shape-paint]');
    const gradient = paint ? parseLinearGradient(this.style(paint).backgroundImage) : null;
    const patterned = Boolean(paint) && !gradient;
    const seeThrough = alpha < 0.999 && node.shape !== 'line' && stroke && node.style.background;
    // Filters other than shadows have no office equivalent.
    if (node.style.filter || free || patterned || seeThrough || this.cutOff(svg, frame.box)) {
      const width = stroke?.width ?? (node.lines?.length ? 1 : 0);
      if (patterned) this.job.notes.add('backgroundPicture', this.entry.number);
      // A gradient is painted beside the outline, and the words on both stay text.
      const drawn = paint ? svg.parentElement! : svg;
      const words = drawn.querySelector<HTMLElement>(':scope > [data-shape-label]');
      // The effects of a shape with a label are on the element around both.
      const around = (node.style.filter || node.style['box-shadow']) && this.style(drawn).filter === 'none' ? EFFECT_PAD : 0;
      if (words) words.style.visibility = 'hidden';
      try {
        await this.raster(drawn, this.name('Shape'), { fonts: false, description: node.ariaLabel || undefined, outset: shapeOutset(node, width, w, h) + around });
      } finally {
        if (words) words.style.visibility = '';
      }
      return;
    }
    if (node.shape === 'line') {
      const line = svg.querySelector('line');
      const style = line ? this.style(line) : null;
      const color = resolveColor(style?.stroke) ?? BLACK;
      this.elements.push({
        type: 'shape',
        name: this.name('Line'),
        box: frame.box,
        geometry: { path: [[0, h / 2], [w, h / 2]], closed: false },
        fill: { type: 'none' },
        line: { width: stroke?.width ?? 2, color: withOpacity(color, alpha), ...lineDash(stroke?.line, node.dash) },
      });
      return;
    }
    const style = face ? this.style(face) : null;
    const fillColor = resolveColor(style?.fill);
    const strokeColor = resolveColor(style?.stroke);
    const points = (SHAPE_POLYGONS[node.shape] ?? '')
      .split(' ')
      .filter(Boolean)
      .map((pair): Point => {
        const [x = 0, y = 0] = pair.split(',').map(Number);
        return [(x / 100) * w, (y / 100) * h];
      });
    this.elements.push({
      type: 'shape',
      name: this.name('Shape'),
      box: frame.box,
      geometry: node.shape === 'diamond' ? { preset: 'diamond' } : { path: points, closed: true },
      fill: gradient
        ? { type: 'gradient', angle: gradient.angle, stops: gradient.stops.map((stop) => ({ pos: stop.pos, color: withOpacity(stop.color, alpha) })) }
        : fillColor && fillColor.alpha > 0 ? { type: 'solid', color: withOpacity(fillColor, alpha) } : { type: 'none' },
      line: stroke && strokeColor ? { width: stroke.width, color: withOpacity(strokeColor, alpha), ...(node.dash?.length ? lineDash(undefined, node.dash) : { dash: dashOf(stroke.line) }) } : undefined,
      shadow: this.shadow(node.style['box-shadow'], frame, alpha),
    });
  }

  /** A connector: attached to the shapes it touches when PowerPoint can route it, else an open path with arrowheads. */
  private async connector(svg: SVGSVGElement, frame: Frame, alpha: number, node: ConnectorNode): Promise<void> {
    const geometry = connectorGeometry(drawnConnector(svg, node), frame.w, frame.h);
    const points = geometry.points.map(([x, y]) => frame.toSlide(x, y));
    if (points.length < 2) return;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const box: Box = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    const name = this.name('Connector');
    const description = 'connector';
    if (this.cutOff(svg, box)) {
      const outset = connectorOutset(geometry.points, geometry.heads, node.headSize, connectorStroke(node), frame.w, frame.h);
      await this.raster(svg, name, { fonts: false, description, outset });
      return;
    }
    const paths = svg.querySelectorAll('path');
    const shaft = paths[1] ?? paths[0];
    const color = resolveColor(shaft ? this.style(shaft).stroke : null) ?? resolveColor(this.style(svg).color) ?? BLACK;
    const width = connectorStroke(node) * frame.sx;
    const line: Line = {
      width,
      color: withOpacity(color, alpha),
      ...lineDash(node.style['border-style'], node.dash),
      head: headOf(node.headStart),
      tail: headOf(node.headEnd),
      headSize: arrowSize(node.headSize, width),
    };
    const routed = width > 0 && !node.turn && !geometry.quadratic && !frame.box.rot ? connectorFrame(points) : null;
    if (routed) {
      const connector: ConnectorElement = { type: 'connector', name, ...routed, line, description };
      this.routes.set(connector, points);
      this.elements.push(connector);
      return;
    }
    this.elements.push({
      type: 'shape',
      name,
      box,
      geometry: { path: points.map(([px, py]): Point => [px - x, py - y]), closed: false, ...(geometry.quadratic ? { quadratic: true } : {}) },
      fill: { type: 'none' },
      line,
      description,
    });
  }

  /** A rule as a line along its top border. */
  private rule(el: HTMLElement, frame: Frame, alpha: number): void {
    const style = this.style(el);
    const width = px(style.borderTopWidth);
    const color = resolveColor(style.borderTopColor);
    if (width <= 0 || !color || style.borderTopStyle === 'none') return;
    const { w } = frame.box;
    const box: Box = { ...frame.box, h: Math.max(frame.box.h, width) };
    this.elements.push({
      type: 'shape',
      name: this.name('Line'),
      box,
      geometry: { path: [[0, width / 2], [w, width / 2]], closed: false },
      fill: { type: 'none' },
      line: { width, color: withOpacity(color, alpha), dash: dashOf(style.borderTopStyle) },
    });
  }

  /** The slide's background: a color, a linear gradient, or a picture of it. */
  async background(): Promise<PptxSlide['background']> {
    const style = this.style(this.root);
    const image = style.backgroundImage;
    if (image && image !== 'none') {
      const gradient = image.includes('url(') ? null : parseLinearGradient(image);
      if (gradient && gradient.stops.every((stop) => stop.color.alpha >= 1)) {
        return { type: 'fill', fill: { type: 'gradient', angle: gradient.angle, stops: gradient.stops } };
      }
      this.job.notes.add('backgroundPicture', this.entry.number);
      const picture = await slidePicture(this.mounted, this.job.capture, {
        scale: 1,
        type: 'image/jpeg',
        quality: 0.92,
        background: '#ffffff',
        only: this.root,
        bare: true,
        fonts: false,
      });
      return { type: 'picture', media: this.media.add(new Uint8Array(await picture.blob.arrayBuffer()), 'jpeg') };
    }
    const color = resolveColor(style.backgroundColor);
    return { type: 'fill', fill: { type: 'solid', color: overWhite(color ?? WHITE) } };
  }
}

/* -------------------------------------------------------------------------- */
/* Export                                                                      */
/* -------------------------------------------------------------------------- */

/** Writes the deck as a PowerPoint file. */
export async function exportPptx(job: ExportJob, options: PptxOptions): Promise<Blob> {
  const media = new MediaStore();
  const slides: PptxSlide[] = [];
  let transition: PptxSlide['transition'];
  let transitionStyle: PptxSlide['transitionStyle'];
  const choice: FontChoice = options.fonts === 'basic' ? 'basic' : 'current';
  const readFile = async (src: string): Promise<Uint8Array | null> => {
    const blob = await job.capture.assets.blob(src);
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  };
  const cuts = choice === 'basic' ? NO_CUTS : await readFontCuts(Object.values(job.capture.faces), { readFile });
  const toBasicFonts = choice === 'basic' ? basicFontsFor({ refit, lines: linesOnPage }) : undefined;
  for (const [index, entry] of job.slides.entries()) {
    job.begin(entry.number);
    const { motion, children } = entry.slide;
    if (motion?.fragments.length) job.notes.add('builds', entry.number);
    const cssMotion = motion && (Object.keys(motion.starting).length > 0 ||
      Object.values(motion.elements).some(style => parseAnimations(style).some(effect => effect.name !== 'none')));
    const simplified = children.some(({ timing }) => timing && timing !== 'none' && timing.effect && timing.effect !== 'fade');
    if (cssMotion || simplified) job.notes.add('animation', entry.number);
    const mounted = await mountSlide(entry.slide, job.capture);
    try {
      await toBasicFonts?.(mounted);
      const reader = new SlideReader(mounted, job, entry, media, choice, cuts);
      const background = await reader.background();
      await reader.read();
      slides.push({
        background,
        elements: reader.elements,
        notes: entry.slide.notes.trim() || undefined,
        lang: entry.slide.lang,
        transition,
        transitionStyle,
        advance: entry.slide.advance,
        animations: shapeAnimations(entry.slide, reader.shapesByChild),
      });
    } finally {
      mounted.dispose();
    }
    // A slide's transition plays as it is left: in PowerPoint, on the next slide.
    const own = entry.slide.transition;
    if (own === 'magic') job.notes.add('magic', entry.number);
    transition = own === 'magic' ? 'fade' : own;
    transitionStyle = entry.slide.transitionStyle;
    job.progress(index + 1);
    await breathe();
  }
  if (slides.length === 0) throw new Error(uiText('There are no slides to export.'));
  let fonts: EmbeddedFont[] | undefined;
  let description: string | undefined;
  if (options.fonts !== 'basic') {
    const embedding = await embedDeckFonts(collectFontUses(slides), Object.values(job.capture.faces), {
      ...networkFetchers,
      readFile,
      cuts,
    });
    noteFontEmbedding(job.notes, embedding);
    fonts = embedding.fonts;
    description = fontNoticeText(embedding);
  }
  setEastAsianFonts(slides, fonts ?? []);
  const bytes = await writeWithClips({ title: job.title, slides, media: media.items, created: new Date(), width: SLIDE_WIDTH, height: SLIDE_HEIGHT, fonts, description }, media.covers, job);
  return new Blob([bytes as BlobPart], { type: PPTX_TYPE });
}

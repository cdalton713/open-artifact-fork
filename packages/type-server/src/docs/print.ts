/**
 * A doc as a page made for printing, and that page as a PDF, printed by Chromium: tagged, with an outline. The Chromium
 * is the user's own Chrome (`$OPEN_ARTIFACTS_CHROME`, else the usual places, chrome.ts). With none, the page can open its
 * browser's print dialog on this same HTML instead, and the CLI says what to do.
 *
 * The page is built from text and the doc's own pictures, inside it: everything is escaped, nothing loads from anywhere
 * (its own Content-Security-Policy says so too), so a doc can't run or fetch anything while it prints.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Block,
  columnWidths,
  exportMarkColors,
  DEVICE_FONTS,
  type DocFont,
  type DocLanguage,
  embedOf,
  escapeAttr,
  escapeXml,
  type ExportNote,
  ExportNotes,
  ExportRefusal,
  type ExportSource,
  type FileContentsLine,
  type FontFamilyKind,
  FORMULA_CSS,
  headingNumbersOf,
  headingOf,
  hexColor,
  imageOf,
  type Inline,
  isAnimatedGif,
  isAtom,
  isContents,
  isDeviceFont,
  isDocFont,
  isDrawn,
  isFontSize,
  isLineFormula,
  isPreview,
  lightTextOn,
  lineToDraw,
  linkOf,
  liveKind,
  noteLeft,
  type Marks,
  noteEmbed,
  notePending,
  opensWithName,
  type Paper,
  previewHtml,
  type SegmentImage,
  segmentsOf,
  spanOf,
  standaloneSvg,
  storedBlockStyle,
  themePrintCss,
  toDrawHtml,
  walk,
  webFontBySlug,
} from '@openartifactsai/docs-core';
import { findChrome, launchChrome, oneAtATime, within } from './chrome.ts';
import { drawnPage, type ToPicture } from './draw.ts';

/** Page margins, here and in the print call: the header and footer stand in them. */
const MARGIN_MM = { y: 18, x: 16 };
const PAPER_INCHES: Record<Paper, { width: number; height: number }> = { a4: { width: 210 / 25.4, height: 297 / 25.4 }, letter: { width: 8.5, height: 11 } };
const PAGE_SIZE: Record<Paper, string> = { a4: 'A4', letter: 'letter' };
const LANG: Record<DocLanguage, string> = { en: 'en', zh: 'zh-CN', ja: 'ja', ko: 'ko' };
const RENDER_TIMEOUT_MS = 120_000;

/** System faces, as the page falls back to them, with optical CJK scaling and platform CJK stacks. */
const KIND_FACES: Record<FontFamilyKind, string> = {
  sans: '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, "Doc CJK Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", ui-serif, Georgia, "Times New Roman", Times, "Doc CJK Serif", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, "Courier New", "Doc CJK Sans", "PingFang SC", "Microsoft YaHei", monospace',
};
const CJK_FONT_FACES = `
@font-face { font-family: "Doc CJK Sans"; src: local("PingFang SC Regular"), local("PingFangSC-Regular"), local("Source Han Sans SC Regular"), local("Noto Sans CJK SC Regular"), local("Hiragino Sans GB W3"), local("Microsoft YaHei"); font-weight: 400; size-adjust: 95%; unicode-range: U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF; }
@font-face { font-family: "Doc CJK Sans"; src: local("PingFang SC Medium"), local("PingFangSC-Medium"), local("Source Han Sans SC Medium"), local("Noto Sans CJK SC Medium"), local("Hiragino Sans GB W3"), local("Microsoft YaHei"); font-weight: 500; size-adjust: 95%; unicode-range: U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF; }
@font-face { font-family: "Doc CJK Sans"; src: local("PingFang SC Semibold"), local("PingFangSC-Semibold"), local("Source Han Sans SC Bold"), local("Noto Sans CJK SC Bold"), local("Hiragino Sans GB W6"), local("Microsoft YaHei Bold"); font-weight: 600 900; size-adjust: 95%; unicode-range: U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF; }
@font-face { font-family: "Doc CJK Serif"; src: local("Source Han Serif SC Regular"), local("Noto Serif CJK SC Regular"), local("Songti SC Regular"), local("STSongti-SC-Regular"), local("STSong"); font-weight: 400; size-adjust: 94%; unicode-range: U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF; }
@font-face { font-family: "Doc CJK Serif"; src: local("Source Han Serif SC SemiBold"), local("Noto Serif CJK SC SemiBold"), local("Source Han Serif SC Bold"), local("Noto Serif CJK SC Bold"), local("Songti SC Bold"), local("STSongti-SC-Bold"); font-weight: 500 900; size-adjust: 94%; unicode-range: U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF; }`;
/** A named font is asked for by name, with its own fallbacks. */
const faceOf = (font: DocFont): string => {
  if (isDeviceFont(font)) return DEVICE_FONTS[font].stack;
  const web = webFontBySlug(font);
  if (web) return web.stack;
  return KIND_FACES[(font in KIND_FACES ? font : 'sans') as FontFamilyKind];
};

function styleOf(source: ExportSource): string {
  return `
@page { size: ${PAGE_SIZE[source.paper]}; margin: ${MARGIN_MM.y}mm ${MARGIN_MM.x}mm; }
${CJK_FONT_FACES}
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #fff; color: #1f1e1d; font: 12pt/1.6 ${faceOf(source.fonts.text)}; font-kerning: normal; text-autospace: normal; overflow-wrap: break-word; }
@media screen { body { max-width: 720px; margin: 48px auto; padding: 0 24px; } }
strong, b { font-weight: 600; }
h1, h2, h3, h4, h5, h6 { font-weight: 600; text-wrap: balance; break-after: avoid; break-inside: avoid; }
h1, h2, h3 { font-family: ${faceOf(source.fonts.headings)}; }
h1 { font-size: 24pt; line-height: 1.22; letter-spacing: -0.02em; margin: 24pt 0 12pt; }
section > h1:first-child { margin-top: 0; margin-bottom: 14pt; }
h2 { font-size: 16.5pt; line-height: 1.28; letter-spacing: -0.015em; margin: 26pt 0 7pt; }
h3 { font-size: 13.5pt; line-height: 1.35; letter-spacing: -0.01em; margin: 20pt 0 5.5pt; }
h4 { font-size: 12pt; line-height: 1.45; margin: 16pt 0 4.5pt; }
h5 { font-size: 10.5pt; line-height: 1.45; letter-spacing: 0.01em; margin: 14pt 0 4pt; }
h6 { font-size: 10.5pt; font-weight: 500; color: #52514e; line-height: 1.45; letter-spacing: 0.01em; margin: 14pt 0 4pt; }
:is(h1, h2, h3, h4, h5, h6) + :is(p, ul, ol, blockquote, pre) { margin-top: 0; }
:is(h1, h2, h3, h4, h5) + :is(h2, h3, h4, h5, h6) { margin-top: 10pt; }
p { margin: 0 0 10pt; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) body { line-height: 1.8; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) section > p,
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) blockquote > p:not(:last-child) { margin-bottom: 12pt; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) :is(h1, h2, h3, h4, h5, h6) { letter-spacing: 0; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) h1 { line-height: 1.3; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) h2 { line-height: 1.38; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) h3 { line-height: 1.45; }
html:is([lang="zh-CN"], [lang="ja"]) :is(p, li, blockquote) { hanging-punctuation: first allow-end; }
ul, ol { margin: 0 0 10pt; padding-left: 22pt; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) section > :is(ul, ol) { margin-bottom: 12pt; }
li { margin: 0 0 3.5pt; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) li { margin-bottom: 4.5pt; }
li > p { margin: 0 0 3.5pt; }
li > ul, li > ol { margin: 3pt 0; }
ol > li::marker { font-variant-numeric: tabular-nums; }
ol ol { list-style-type: lower-alpha; }
ol ol ol { list-style-type: lower-roman; }
ul.check { list-style: none; padding-left: 22pt; }
ul.check > li { position: relative; }
.box { position: absolute; left: -18pt; }
blockquote { margin: 12pt 0; padding: 2pt 0 2pt 13pt; border-left: 2pt solid #d9d8d2; color: #52514e; }
blockquote > :last-child { margin-bottom: 0; }
pre { margin: 0 0 12pt; padding: 10pt 12pt; background: #f5f4f0; border-radius: 4.5pt; font: 10pt/1.6 ${KIND_FACES.mono}; text-autospace: no-autospace; white-space: pre-wrap; overflow-wrap: anywhere; }
code { font-family: ${KIND_FACES.mono}; font-size: .875em; text-autospace: no-autospace; background: #f3f1ec; border-radius: 3pt; padding: .12em .35em; }
pre code { font: inherit; background: none; padding: 0; }
.preview, .formula { margin: 0 0 12pt; padding: 10pt 12pt; background: #f5f4f0; border-radius: 4.5pt; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.preview > :first-child { margin-top: 0; }
.preview > :last-child { margin-bottom: 0; }
.preview table { font-size: 9.5pt; }
.preview :is(th, td) { padding: 4.5pt 7pt; }
.preview th { background: rgb(120 116 100 / .1); }
.preview p { margin: 0 0 6pt; }
.preview :is(ul, ol) { margin: 0 0 6pt; }
.preview li :is(ul, ol) { margin: 3pt 0; }
.preview ol { list-style-type: decimal; }
.preview li.task { list-style: none; }
.preview li.task input { margin: 0 5pt 0 -14pt; vertical-align: -1pt; }
.preview blockquote { margin: 0 0 6pt; }
.preview :is(.h1, .h2, .h3, .h4, .h5, .h6) { margin: 8pt 0 3pt; line-height: 1.3; font-weight: 600; break-after: avoid; }
.preview .h1 { font-size: 1.3em; }
.preview .h2 { font-size: 1.18em; }
.preview :is(.h3, .h4) { font-size: 1.05em; }
${FORMULA_CSS}
nav.contents { margin: 0 0 10pt; }
nav.contents div { margin: 0 0 2pt; }
nav.contents .step-1 { padding-left: 14pt; }
nav.contents .step-2 { padding-left: 28pt; }
nav.contents .group { font-weight: 600; }
nav.contents a { text-decoration: none; }
/* A collapsed border stands half outside its table: a full-width table would lose its right edge to the page margin. */
table { width: calc(100% - 1pt); margin: 0 0 12pt .5pt; border-collapse: collapse; font-size: 10.5pt; line-height: 1.5; font-variant-numeric: lining-nums tabular-nums; }
html:is([lang="zh-CN"], [lang="ja"], [lang="ko"]) table { line-height: 1.65; }
table.sized { table-layout: fixed; }
table[data-align] { width: auto; max-width: calc(100% - 1pt); }
table[data-align="left"] { margin-inline: .5pt auto; }
table[data-align="center"] { margin-inline: auto; }
table[data-align="right"] { margin-inline: auto .5pt; }
table[data-borders="none"] > * > tr > :is(th, td) { border: 0; }
table[data-borders="horizontal"] > * > tr > :is(th, td) { border-left: 0; border-right: 0; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { padding: 6pt 9pt; border: .75pt solid #e3e2dc; vertical-align: top; text-align: left; font-weight: 400; overflow-wrap: anywhere; }
th { font-weight: 500; color: #1f1e1d; background: #f5f4f0; }
th > :last-child, td > :last-child { margin-bottom: 0; }
hr { margin: 20pt 0; border: 0; border-top: .75pt solid #d9d8d2; }
a { color: #1a5fb4; }
mark { color: inherit; }
img { max-width: 100%; height: auto; }
figure { margin: 0 0 10pt; break-inside: avoid; }
figure.visual img { width: 100%; height: var(--visual-height, auto); max-height: 225mm; object-fit: contain; vertical-align: top; }
figure.visual figcaption { margin-top: 4pt; color: #565654; font-size: 10pt; line-height: 1.5; }
.chip { padding: .1em .45em; background: #f0efea; border-radius: 3pt; font-size: .84em; }
.heading-number { margin-inline-end: .45em; font-variant-numeric: tabular-nums; opacity: .7; }
section + section { break-before: page; }
${themePrintCss(source.theme, faceOf)}
`;
}

/** A picture travels inside the page, as everything does: the page loads nothing. */
function imageHtml(image: SegmentImage): string {
  // A picture set to the middle or the right stands on a line of its own there, as on the page.
  const width = image.share ? `width:${image.share * 100}%` : image.width ? `width:${image.width}px` : '';
  const css = [width, image.align ? 'display:block' : '', image.align === 'center' ? 'margin-inline:auto' : image.align === 'right' ? 'margin-inline-start:auto' : ''].filter(Boolean);
  const picture = `<img src="data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}" alt="${escapeAttr(image.alt)}"`;
  if (!image.crop) return css.length ? `${picture} style="${css.join(';')}">` : picture + '>';
  if (!image.align) css.push('display:inline-block');
  css.push('position:relative', 'max-width:100%', 'overflow:hidden', `aspect-ratio:${image.width} / ${image.height}`);
  const { x, y, w, h } = image.crop;
  const frame = `position:absolute;max-width:none;left:${-x * 100 / w}%;top:${-y * 100 / h}%;width:${100 / w}%;height:${100 / h}%`;
  return `<span style="${css.join(';')}">${picture} style="${frame}"></span>`;
}

function inlineHtml(inline: Inline[], source: ExportSource, notes: ExportNotes): string {
  return segmentsOf(inline, source, notes)
    .map(segment => {
      const marks = segment.marks ?? {};
      let html = segment.image ? imageHtml(segment.image) : escapeXml(segment.text).replaceAll('\n', '<br>');
      if (segment.chip) html = `<span class="chip">${html}</span>`;
      if (isLineFormula(segment)) html = toDrawHtml('latex-inline', segment.text);
      else if (marks.code) html = `<code>${html}</code>`;
      const to = linkOf(marks.link, source);
      const { color, highlight } = exportMarkColors(marks, !!to, source.theme);
      if (highlight) html = `<mark style="background:#${highlight}">${html}</mark>`;
      if (marks.underline) html = `<u>${html}</u>`;
      if (marks.strike) html = `<s>${html}</s>`;
      if (marks.italic) html = `<em>${html}</em>`;
      if (marks.bold) html = `<strong>${html}</strong>`;
      const href = to ? ('href' in to ? to.href : `#${to.anchor.id}`) : undefined;
      if (color) html = `<span style="color:#${color}">${html}</span>`;
      html = styledRun(html, marks);
      return href ? `<a href="${escapeAttr(href)}">${html}</a>` : html;
    })
    .join('');
}

/** Raised or lowered text, then the run's own font and size around it. */
function styledRun(html: string, marks: Marks): string {
  const shift = marks.baseline === 'super' ? 'sup' : marks.baseline === 'sub' ? 'sub' : undefined;
  let out = shift ? `<${shift} style="font-size:.75em;line-height:0">${html}</${shift}>` : html;
  const style: string[] = [];
  if (isDocFont(marks.fontFamily)) style.push(`font-family:${faceOf(marks.fontFamily)}`);
  if (isFontSize(marks.fontSize)) style.push(`font-size:${marks.fontSize}pt`);
  if (style.length) out = `<span style="${escapeAttr(style.join(';'))}">${out}</span>`;
  return out;
}

/** A paragraph's own indent, spacing and alignment, in points as the doc keeps them. */
const PARAGRAPH_CSS = {
  indent: (value: number | string) => `padding-inline-start:${value}pt`,
  lineSpacing: (value: number | string) => `line-height:${Number(value) / 100}`,
  spaceBefore: (value: number | string) => `margin-top:${value}pt`,
  spaceAfter: (value: number | string) => `margin-bottom:${value}pt`,
  align: (value: number | string) => `text-align:${value}`,
} as const;

function paragraphStyle(block: Block): string {
  const css = (Object.keys(PARAGRAPH_CSS) as (keyof typeof PARAGRAPH_CSS)[]).flatMap(key => {
    const value = storedBlockStyle('paragraph', key, block.attrs?.[key]);
    return value === undefined ? [] : [PARAGRAPH_CSS[key](value)];
  });
  return css.length ? ` style="${css.join(';')}"` : '';
}

/** ` id="…"` on a block a link inside the doc goes to. */
const idOf = (block: Block, source: ExportSource) => {
  const anchor = source.anchors?.blocks.get(block.id);
  return anchor ? ` id="${escapeAttr(anchor.id)}"` : '';
};

/** What a code block says, as text. */
export const codeText = (block: Block, source: ExportSource, notes: ExportNotes): string => segmentsOf(block.inline ?? [], source, notes).map(segment => segment.text).join('');

function blockHtml(block: Block, source: ExportSource, notes: ExportNotes, numbers?: Map<string, string>): string {
  const children = () => blocksHtml(block.children ?? [], source, notes, numbers);
  const id = idOf(block, source);
  switch (block.type) {
    case 'paragraph': {
      const html = inlineHtml(block.inline ?? [], source, notes);
      const tag = headingOf(block) ? `h${headingOf(block)}` : 'p';
      const num = numbers?.get(block.id);
      const prefix = num ? `<span class="heading-number">${escapeXml(num)}</span>` : '';
      return `<${tag}${id}${paragraphStyle(block)}>${prefix}${html || '<br>'}</${tag}>`;
    }
    case 'codeBlock': {
      if (isContents(block)) return contentsHtml(source.anchors?.contents?.get(block.id), idOf(block, source));
      const text = codeText(block, source, notes);
      const kind = text.trim() ? liveKind(block.attrs?.language) : null;
      if (isPreview(kind)) return `<div${id} class="preview ${kind}">${previewHtml(kind, text).replace(/<(\/?)(h\d)>/g, (_, end, level) => (end ? '</p>' : `<p class="${level}">`))}</div>`;
      return isDrawn(kind) ? toDrawHtml(kind, text, id) : `<pre${id}><code>${escapeXml(text)}</code></pre>`;
    }
    case 'horizontalRule':
      return `<hr${id}>`;
    case 'pending':
      notePending(notes);
      return '';
    case 'embed': {
      const { drawing, caption, align, pixels, ratio, frameHeight } = embedOf(block, source);
      if (!drawing) {
        noteEmbed(notes);
        return caption || id ? `<p${id}>${escapeXml(caption)}</p>` : '';
      }
      const width = pixels ? `${pixels}px` : `${ratio * 100}%`;
      const height = frameHeight ? `;--visual-height:${frameHeight}px` : '';
      const picture = imageHtml({ mime: 'image/svg+xml', bytes: Buffer.from(standaloneSvg(drawing.svg, source.fonts.text)), alt: drawing.title });
      const label = caption ? `<figcaption>${escapeXml(caption)}</figcaption>` : '';
      return `<figure${id} class="visual" style="text-align:${align}"><div style="display:inline-block;width:${width};max-width:100%${height}">${picture}</div>${label}</figure>`;
    }
    case 'blockquote':
      return `<blockquote${id}>${children()}</blockquote>`;
    case 'figure':
      return `<figure${id}>${children()}</figure>`;
    case 'list':
      return listHtml(block, source, notes);
    case 'table':
      return tableHtml(block, source, notes);
    default:
      return id ? `<div${id}>${children()}</div>` : children();
  }
}

/** A table of contents: a line for each heading it lists, a link to it; nothing when there are none. */
function contentsHtml(lines: FileContentsLine[] | undefined, id: string): string {
  if (!lines?.length) return '';
  const items = lines.map(line => {
    const words = escapeXml(line.text);
    const classes = [`step-${line.indent}`, ...(line.group ? ['group'] : [])].join(' ');
    return `<div dir="auto" class="${classes}">${line.anchor ? `<a href="#${escapeAttr(line.anchor.id)}">${words}</a>` : words}</div>`;
  });
  return `<nav${id} class="contents" aria-label="Table of contents">${items.join('')}</nav>`;
}

const blocksHtml = (blocks: Block[], source: ExportSource, notes: ExportNotes, numbers?: Map<string, string>) =>
  blocks.map(block => blockHtml(block, source, notes, numbers)).join('');

function listHtml(block: Block, source: ExportSource, notes: ExportNotes): string {
  const kind = block.attrs?.kind;
  const items = (block.children ?? []).map(item => {
    const box = kind === 'check' ? `<span class="box">${item.attrs?.checked === true ? '☑' : '☐'}</span>` : '';
    return `<li${idOf(item, source)}>${box}${blocksHtml(item.children ?? [], source, notes)}</li>`;
  });
  if (kind !== 'ordered') return `<ul${idOf(block, source)}${kind === 'check' ? ' class="check"' : ''}>${items.join('')}</ul>`;
  const start = Number(block.attrs?.start);
  const numbering = block.attrs?.numbering;
  const type = typeof numbering === 'string' && ['a', 'A', 'i', 'I'].includes(numbering) ? numbering : undefined;
  return `<ol${idOf(block, source)}${Number.isInteger(start) && block.attrs?.start !== undefined ? ` start="${start}"` : ''}${type ? ` type="${type}" style="list-style-type:${{ a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' }[type]}"` : ''}>${items.join('')}</ol>`;
}

function tableHtml(block: Block, source: ExportSource, notes: ExportNotes): string {
  const rows = block.children ?? [];
  if (!rows.length) return '';
  // The doc's own column widths, when its first row gives every column one; the browser lays out the rest.
  const widths = (rows[0]!.children ?? []).flatMap(cell => {
    const given = columnWidths(cell.attrs?.colwidth);
    const span = spanOf(cell.attrs?.colspan);
    return given.length === span ? given : given.length === 1 ? Array.from({ length: span }, () => given[0]! / span) : Array.from({ length: span }, () => 0);
  });
  const sized = widths.length > 0 && widths.every(width => width > 0);
  const total = widths.reduce((sum, width) => sum + width, 0);
  const columns = sized ? `<colgroup>${widths.map(width => `<col style="width:${((width / total) * 100).toFixed(2)}%">`).join('')}</colgroup>` : '';
  const isHeader = (row: Block) => (row.children ?? []).length > 0 && (row.children ?? []).every(cell => cell.attrs?.header === true);
  let leading = 0;
  while (leading < rows.length && isHeader(rows[leading]!)) leading++;
  const rowHtml = (row: Block) =>
    `<tr${idOf(row, source)}>${(row.children ?? [])
      .map(cell => {
        const tag = cell.attrs?.header === true ? 'th' : 'td';
        const colspan = spanOf(cell.attrs?.colspan);
        const rowspan = spanOf(cell.attrs?.rowspan);
        const align = cell.attrs?.align === 'center' || cell.attrs?.align === 'right' ? `text-align:${cell.attrs.align};` : '';
        const fill = hexColor(cell.attrs?.background);
        const style = align + (fill ? `background:#${fill};${lightTextOn(`#${fill}`) ? 'color:#fff;' : ''}` : '');
        return `<${tag}${idOf(cell, source)}${colspan > 1 ? ` colspan="${colspan}"` : ''}${rowspan > 1 ? ` rowspan="${rowspan}"` : ''}${style ? ` style="${style}"` : ''}>${blocksHtml(cell.children ?? [], source, notes)}</${tag}>`;
      })
      .join('')}</tr>`;
  const head = leading ? `<thead>${rows.slice(0, leading).map(rowHtml).join('')}</thead>` : '';
  const stored = storedBlockStyle('table', 'align', block.attrs?.align);
  // A table across the whole page is as wide as the page's text, as a table with no alignment is.
  const align = stored === 'full' ? undefined : stored;
  const borders = storedBlockStyle('table', 'borders', block.attrs?.borders);
  // An aligned table is as wide as its columns ask, not the whole line.
  const placed = align === undefined ? '' : ` data-align="${align}"${sized ? ` style="width:${total}px"` : ''}`;
  const lines = borders === undefined ? '' : ` data-borders="${borders}"`;
  return `<table${idOf(block, source)}${sized ? ' class="sized"' : ''}${placed}${lines}>${columns}${head}<tbody>${rows.slice(leading).map(rowHtml).join('')}</tbody></table>`;
}

/**
 * The page. `notes` gets what stayed out of it. Its diagrams and formulas are marked, for a browser to draw them
 * (`drawnPage` in draw.ts).
 */
export function printHtml(source: ExportSource, notes: ExportNotes): string {
  const several = source.tabs.length > 1;
  const body = source.tabs
    .map((tab, index) => {
      const anchor = source.anchors?.tabs[index];
      const numbers = headingNumbersOf(tab.blocks);
      return `<section${anchor ? ` id="${escapeAttr(anchor.id)}"` : ''}>${several && !opensWithName(tab) ? `<h1>${escapeXml(tab.name)}</h1>` : ''}${blocksHtml(tab.blocks, source, notes, numbers)}</section>`;
    })
    .join('');
  return pageHtml(source, body);
}

/** A page as printed, with nothing on it but diagrams and formulas, on lines `width` pixels long. */
export const picturePageHtml = (source: ExportSource, drawings: readonly ToPicture[], width: number): string =>
  pageHtml(source, `<section style="width:${width}px">${drawings.map(each => (each.kind === 'latex-inline' ? lineToDraw(each.source, each.look) : toDrawHtml(each.kind, each.source))).join('')}</section>`);

function pageHtml(source: ExportSource, body: string): string {
  return `<!doctype html>
<html lang="${LANG[source.language]}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<title>${escapeXml(source.title)}</title>
<style>${styleOf(source)}</style>
</head>
<body>${body}</body>
</html>
`;
}

/** A page of paper shows one frame of a moving picture. */
function noteStoppedGifs(source: ExportSource, notes: ExportNotes): void {
  for (const { block } of source.tabs.flatMap(tab => [...walk(tab.blocks)])) {
    for (const item of block.inline ?? []) {
      const image = isAtom(item) && item.atom === 'media' ? imageOf(item, source) : null;
      if (image && isAnimatedGif(image.bytes)) notes.add('kept_as_text', 'gif (one frame of it)');
    }
  }
}

const headerStyle = `font: 7pt ${KIND_FACES.sans.replaceAll('"', "'")}; color: #7a7a75; width: 100%; padding: 0 ${MARGIN_MM.x}mm;`;

/** The PDF of the page: tagged, with an outline from its headings, the title above each page and its number below. */
export async function renderPdf(source: ExportSource): Promise<{ bytes: Buffer; notes: ExportNote[]; pages?: number }> {
  const chrome = findChrome();
  if (!chrome) {
    const given = process.env.OPEN_ARTIFACTS_CHROME;
    const fix = given ? `OPEN_ARTIFACTS_CHROME is ${given}, which is no file.` : 'Install Google Chrome (or Chromium, Edge, Brave), or set OPEN_ARTIFACTS_CHROME to its program.';
    throw new ExportRefusal('no_chrome', `A PDF is printed by Chrome, and there is none here. ${fix} Or export as html and print that from any browser.`, 503);
  }
  const notes = new ExportNotes();
  const undrawn = printHtml(source, notes);
  noteStoppedGifs(source, notes);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-artifacts-docs-print-'));
  const file = path.join(dir, 'doc.html');
  const paper = PAPER_INCHES[source.paper];
  try {
    const data = await oneAtATime(async () => {
      const browser = await launchChrome(chrome);
      try {
        const html = await drawnPage(undrawn, browser);
        noteLeft(html, notes);
        fs.writeFileSync(file, html);
        const printed = (async () => {
          const page = await browser.page();
          await page.navigate(pathToFileURL(file).href);
          await page.evaluate('document.fonts.ready.then(() => true)');
          const result = await page.send('Page.printToPDF', {
            printBackground: true,
            generateTaggedPDF: true,
            generateDocumentOutline: true,
            displayHeaderFooter: true,
            headerTemplate: `<div style="${headerStyle}"><span class="title"></span></div>`,
            footerTemplate: `<div style="${headerStyle} text-align: right;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
            paperWidth: paper.width,
            paperHeight: paper.height,
            marginTop: MARGIN_MM.y / 25.4,
            marginBottom: MARGIN_MM.y / 25.4,
            marginLeft: MARGIN_MM.x / 25.4,
            marginRight: MARGIN_MM.x / 25.4,
          });
          return String(result.data);
        })();
        return await within(printed, RENDER_TIMEOUT_MS, 'printing');
      } finally {
        await browser.close();
      }
    });
    const bytes = Buffer.from(data, 'base64');
    const pages = bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
    return { bytes, notes: notes.list(), ...(pages ? { pages } : {}) };
  } catch (error) {
    if (error instanceof ExportRefusal) throw error;
    throw new ExportRefusal('renderer_unavailable', `Chrome could not print the doc: ${(error as Error).message}`, 503);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

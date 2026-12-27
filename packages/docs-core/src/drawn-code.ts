/**
 * Code blocks that show what they say rather than their source: CSV a table, Markdown formatted text, LaTeX a formula,
 * Mermaid a diagram. The page draws them (docs-editor's code/live.ts) and an export shows them drawn too. The first two
 * are written here, from the same HTML the page shows; the other two need a browser. The print page marks their source
 * as still to be drawn, a browser draws that page (docs-editor's code/draw-page.ts), and `placeDrawings` puts what it
 * drew where the source stood. A formula in a line of text (inline-math.ts) goes the same way.
 */
import { blocksFromJson } from './content.ts';
import { escapeXml, type ExportNotes } from './export-source.ts';
import type { Block } from './model.ts';
import { csvToHtml, markdownToHtml } from './render-text.ts';

export type LiveKind = 'csv' | 'latex' | 'markdown' | 'mermaid';
/** Written as HTML anywhere, and drawn by a browser only. */
export type PreviewKind = 'csv' | 'markdown';
export type DrawnKind = 'latex' | 'mermaid';
/** What the print page can have still to be drawn: such a block, or a formula in a line. */
export type ToDraw = DrawnKind | 'latex-inline';

/** What else a block's language may be called. */
export const LIVE_ALIASES: Readonly<Record<LiveKind, readonly string[]>> = { csv: [], latex: ['tex', 'katex'], markdown: ['md'], mermaid: ['mmd'] };

/** What a block in the language `name` (by key or alias, ignoring case) shows; null for code that shows as itself. */
export function liveKind(name: unknown): LiveKind | null {
  if (typeof name !== 'string') return null;
  const wanted = name.trim().toLowerCase();
  for (const [kind, aliases] of Object.entries(LIVE_ALIASES)) if (kind === wanted || aliases.includes(wanted)) return kind as LiveKind;
  return null;
}

export const isPreview = (kind: LiveKind | null): kind is PreviewKind => kind === 'csv' || kind === 'markdown';
export const isDrawn = (kind: LiveKind | null): kind is DrawnKind => kind === 'latex' || kind === 'mermaid';

export const previewHtml = (kind: PreviewKind, source: string): string => (kind === 'csv' ? csvToHtml(source) : markdownToHtml(source));

// ---- the same preview as blocks, for a file that is not HTML ---------------------------------------------------------

interface Element {
  tag: string;
  attrs: string;
  children: (Element | string)[];
}

const PIECE = /<(?<close>\/?)(?<tag>[a-z][a-z0-9]*)(?<attrs>[^>]*)>|(?<text>[^<]+)/g;
const ALONE = new Set(['br', 'hr', 'input']);
const ENTITIES: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&' };
const unescaped = (text: string): string => text.replace(/&(?:lt|gt|quot|amp);/g, entity => ENTITIES[entity]!);

/** Reads the HTML a preview is written in (render-text.ts), which closes every tag it opens. */
function elementsOf(html: string): Element['children'] {
  const root: Element = { tag: '', attrs: '', children: [] };
  const open = [root];
  for (const { groups } of html.matchAll(PIECE)) {
    const { close, tag, attrs, text } = groups!;
    if (text !== undefined) open.at(-1)!.children.push(unescaped(text));
    else if (close) open.pop();
    else {
      const element: Element = { tag: tag!, attrs: attrs!, children: [] };
      open.at(-1)!.children.push(element);
      if (!ALONE.has(tag!)) open.push(element);
    }
  }
  return root.children;
}

const attrOf = (element: Element, name: string): string | undefined => {
  const found = new RegExp(` ${name}="([^"]*)"`).exec(element.attrs)?.[1];
  return found === undefined ? undefined : unescaped(found);
};

type Json = Record<string, unknown>;

const MARKS: Readonly<Record<string, string>> = { strong: 'bold', em: 'italic', s: 'strike', code: 'code' };
/** Headings in a preview are its own words, not headings of the doc: larger and bold, by points beside a text of 11. */
const HEADING_SIZES: Readonly<Record<string, string>> = { h1: '14.5', h2: '13', h3: '11.5', h4: '11.5' };

function inlineOf(children: Element['children'], marks: readonly Json[] = []): Json[] {
  return children.flatMap((child): Json[] => {
    if (typeof child === 'string') return [{ type: 'text', text: child, marks }];
    if (child.tag === 'br') return [{ type: 'hardBreak' }];
    if (child.tag === 'a') return inlineOf(child.children, [...marks, { type: 'link', attrs: { href: attrOf(child, 'href') ?? '' } }]);
    const mark = MARKS[child.tag];
    return inlineOf(child.children, mark ? [...marks, { type: mark }] : marks);
  });
}

const isElement = (child: Element | string): child is Element => typeof child !== 'string';
const isList = (child: Element | string): boolean => isElement(child) && (child.tag === 'ul' || child.tag === 'ol');
const childrenOf = (element: Element, ...tags: string[]): Element[] => element.children.filter(isElement).filter(({ tag }) => tags.includes(tag));

/** A list, cut where its items change between bullets and tasks, or are numbered by what is written and not by a count. */
function listOf(element: Element): Json[] {
  const lists: { kind: string; attrs: Json; content: Json[] }[] = [];
  for (const item of childrenOf(element, 'li')) {
    const tick = childrenOf(item, 'input')[0];
    const kind = tick ? 'check' : element.tag === 'ol' ? 'ordered' : 'bullet';
    const number = attrOf(item, 'value');
    if (lists.at(-1)?.kind !== kind || number !== undefined) {
      const start = number ?? (lists.length ? undefined : attrOf(element, 'start'));
      lists.push({ kind, attrs: { kind, ...(start === undefined ? {} : { start }) }, content: [] });
    }
    const words = item.children.filter(child => !isList(child));
    lists.at(-1)!.content.push({
      type: 'listItem',
      ...(tick ? { attrs: { checked: / checked/.test(tick.attrs) } } : {}),
      content: [{ type: 'paragraph', content: inlineOf(words) }, ...item.children.filter(isElement).filter(isList).flatMap(listOf)],
    });
  }
  return lists.map(({ attrs, content }) => ({ type: 'list', attrs, content }));
}

function tableOf(element: Element): Json {
  const rows = childrenOf(element, 'thead', 'tbody').flatMap(part => childrenOf(part, 'tr'));
  const cellOf = (cell: Element): Json => {
    const align = /text-align:(center|right)/.exec(cell.attrs)?.[1];
    return { type: 'cell', attrs: { header: cell.tag === 'th', ...(align ? { align } : {}) }, content: [{ type: 'paragraph', content: inlineOf(cell.children) }] };
  };
  return { type: 'table', content: rows.map(row => ({ type: 'tableRow', content: childrenOf(row, 'th', 'td').map(cellOf) })) };
}

function jsonOf(element: Element): Json[] {
  const { tag, children } = element;
  if (tag === 'table') return [tableOf(element)];
  if (tag === 'ul' || tag === 'ol') return listOf(element);
  if (tag === 'hr') return [{ type: 'horizontalRule' }];
  if (tag === 'blockquote') return [{ type: 'blockquote', content: [{ type: 'paragraph', content: inlineOf(children) }] }];
  const size = HEADING_SIZES[tag];
  const marks = /^h\d$/.test(tag) ? [{ type: 'bold' }, ...(size ? [{ type: 'fontSize', attrs: { size } }] : [])] : [];
  return [{ type: 'paragraph', content: inlineOf(children, marks) }];
}

/** What a CSV or Markdown block shows, as blocks of a doc. `id` is the block's own: theirs are made from it. */
export function previewBlocks(kind: PreviewKind, source: string, id: string): Block[] {
  let taken = 0;
  return blocksFromJson(elementsOf(previewHtml(kind, source)).filter(isElement).flatMap(jsonOf), { take: () => `${id}:${++taken}` });
}

// ---- diagrams and formulas in the print page ---------------------------------------------------------------------------

/** What became of something to draw. A broken one keeps its source; one the renderer never got to is still to be drawn. */
export type DrawnBlock = { state: 'drawn'; html: string } | { state: 'broken' } | { state: 'waiting' };

export interface DrawnPage {
  /** In the order they stand in the page. */
  blocks: DrawnBlock[];
  /** The styles and fonts what was drawn needs, beyond the print page's own. */
  css: string;
}

const TO_DRAW = /<(?<tag>pre|span)(?<id> id="[^"]*")? data-draw="(?<kind>latex-inline|latex|mermaid)">(?<code><code>[^<]*<\/code>)<\/\k<tag>>/g;

/** A diagram's or formula's source in the print page, marked to be drawn. `id` is the attribute as it is written. */
export function toDrawHtml(kind: ToDraw, source: string, id = ''): string {
  const tag = kind === 'latex-inline' ? 'span' : 'pre';
  return `<${tag}${id} data-draw="${kind}"><code>${escapeXml(source)}</code></${tag}>`;
}

/** How the words around a formula in a line look where its picture goes: colours as `#rrggbb`. */
export interface LineLook {
  color: string;
  fill: string;
  struck: boolean;
}

/** The size of the text a formula in a line is pictured in, in CSS pixels. */
export const PICTURED_TEXT = 16;

/** A formula alone on a line of a page that pictures are taken of, as the words it goes among look. */
export function lineToDraw(tex: string, { color, fill, struck }: LineLook): string {
  const formula = toDrawHtml('latex-inline', tex);
  return `<p style="width:max-content;margin:0;padding:2px;font-size:${PICTURED_TEXT}px;white-space:nowrap;color:${color};background:${fill}">${struck ? `<s>${formula}</s>` : formula}</p>`;
}

/** The kinds of what is still to be drawn in a print page, in order. */
export const leftToDraw = (page: string): ToDraw[] => [...page.matchAll(TO_DRAW)].map(found => found.groups!.kind as ToDraw);

/** How a formula stands in a page of ours, whole or broken over lines (`broken-up`, where one line is too short for it). */
export const FORMULA_CSS = `.diagram > svg { display: block; }
.line-formula { display: inline-block; max-width: 100%; margin: 0 1px; white-space: normal; text-autospace: no-autospace; }
s .line-formula { background: linear-gradient(currentcolor 0 0) 0 55% / 100% 1px no-repeat; }
.formula { text-align: center; text-autospace: no-autospace; break-inside: avoid; }
.formula .katex-display { margin: 0; }
.formula.broken-up .katex-display > .katex { white-space: normal; text-wrap: balance; }
.formula.broken-up .katex-html > .base { margin-block: .3em; }
.formula.broken-up .katex-display > .katex > .katex-html > .tag { position: static; display: block; text-align: right; }`;

/** The page as a browser needs it to draw in: laid out alike, without the bytes of its pictures. */
export const pageToDraw = (page: string): string => page.replace(/ src="data:[^"]*"/g, '');

/** The print page with what was drawn of it in place. */
export function placeDrawings(page: string, drawn: DrawnPage): string {
  let at = 0;
  const placed = page.replace(TO_DRAW, (whole, ...rest) => {
    const { tag, id = '', code } = rest.at(-1) as { tag: string; id?: string; code: string };
    const block = drawn.blocks[at++];
    if (block?.state === 'drawn') return block.html;
    if (block?.state !== 'broken') return whole;
    return tag === 'span' ? code : `<pre${id}>${code}</pre>`;
  });
  return drawn.css ? placed.replace('</style>', () => `${drawn.css.replaceAll('</', '<\\/')}\n</style>`) : placed;
}

/** A diagram or formula as a browser drew it by itself: its size in CSS pixels, and the name its source gives it, if any. */
export interface DrawnCode {
  width: number;
  height: number;
  title: string;
  /** How much of a formula in a line of text is below the line the text stands on. */
  below?: number;
}

/** The formulas in lines of text that one picture of the page has on it, and how to take it: from the page's corner. */
export interface LineSheet {
  width: number;
  height: number;
  scale: number;
  /** Each one's place among what was to be drawn, and what a picture of it alone measures. */
  formulas: ({ at: number } & DrawnCode)[];
}

/** What a picture of it says to those who don't see it. */
export const drawnCodeAlt = (kind: ToDraw, source: string, title: string): string => (kind === 'mermaid' ? title || 'Mermaid diagram' : source.trim());

const FORMULA_KEPT = 'formula (its source)';
const SOURCE_KEPT: Readonly<Record<ToDraw, string>> = { mermaid: 'diagram (its source)', latex: FORMULA_KEPT, 'latex-inline': FORMULA_KEPT };

/** A diagram or formula the file has as source, for want of a browser to draw it. */
export const noteSource = (kind: ToDraw, notes: ExportNotes): void => notes.add('kept_as_text', SOURCE_KEPT[kind]);
export const isSourceNote = (what: string | undefined): boolean => Object.values(SOURCE_KEPT).includes(what ?? '');

/** Notes what a print page still has as source. */
export function noteLeft(page: string, notes: ExportNotes): void {
  for (const kind of leftToDraw(page)) noteSource(kind, notes);
}

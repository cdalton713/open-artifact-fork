/**
 * The page an export's diagrams and formulas are drawn in, with the renderers and the looks the editor has. It takes the
 * place of the print page: the same styles and the same text around each block, so that a drawing gets the width, the
 * font and the size it has on paper. The export (type-server's docs/draw.ts, in the computer's Chrome) and the editor
 * (topbar/drawn-export.ts, where the host has no browser) load it out of sight, call `draw`, and put what comes back in
 * the file. Word and an article for another editor take a picture of each drawing instead.
 */
import { type DrawnBlock, type DrawnCode, type DrawnPage, drawnScale, type LineSheet, type ToDraw } from '@openartifactsai/docs-core';
import { diagramPng } from './diagram-png.ts';
import { diagramSize } from './diagram-size.ts';
import { loadFormulas, renderDiagram, renderNow } from './live.ts';

export interface ExportDrawing {
  /** Draws what is still to be drawn in a print page (docs-core's drawn-code.ts). */
  draw(page: string): Promise<DrawnPage>;
  /** Leaves the drawing `at` alone on the page, in its top left corner, at its own size; null for one in a line of text, or not drawn. */
  show(at: number): DrawnCode | null;
  /** A PNG of what `show` last left there, as sharp as the export's Chrome makes it. */
  picture(): Promise<Blob>;
  /**
   * Leaves the next formulas in lines of text on the page, each on a line of its own, as many as go on one picture; null
   * once all were there. A doc can have hundreds, and a picture of one takes a browser as long as a picture of a pageful.
   */
  nextLines(): LineSheet | null;
  /** What `nextLines` last left there, each cut out of a picture taken of it: PNGs in base64, as the picture is. */
  cut(picture: string): Promise<string[]>;
  /** The same, from a picture this page takes of itself. */
  linePictures(): Promise<Blob[]>;
}

/** A page of paper is this tall between its margins, in CSS pixels: a longer drawing would be cut in two. */
const PAGE_HEIGHT = 850;
/** Some diagrams (a Gantt chart) are laid out for the width they are drawn in: a window's, as in the editor, then fitted. */
const DRAWING_WIDTH = 1000;
/** A formula too wide for the line gets this much of it. */
const FORMULA_FILL = 0.96;
/** One that would be smaller than this is broken over lines instead, where it has places to break. */
const SMALLEST_FORMULA = 0.72;
/** Room round a picture of a formula, whose strokes reach a little past its boxes. */
const PICTURE_EDGE = 6;
/** The same for one in a line of text, where more would stand as space between it and the words. */
const LINE_EDGE = 1;
/** Those are pictured on as much of the page as this; one wider than it, alone. */
const SHEET = { width: 1500, height: 1000 };
/** Pixels to a CSS pixel in a picture of them, and the most a picture may have in its width or height. */
const LINE_SCALE = 4;
const SHEET_MAX = 8000;

/** Where this module is: the editor has a frame load it. */
export const DRAW_PAGE_MODULE = import.meta.url;

const drawings: ({ holder: HTMLElement; line: number } | null)[] = [];

const spanOf = (boxes: readonly DOMRect[]) => ({ left: Math.min(...boxes.map(box => box.left)), right: Math.max(...boxes.map(box => box.right)) });
const widthOf = (element: Element): number => element.getBoundingClientRect().width;

/** Makes a formula fit the line it stands on: smaller, or over several lines where it would get too small to read. */
function fitFormula(holder: HTMLElement): void {
  const display = holder.querySelector<HTMLElement>('.katex-display');
  const parts = [...holder.querySelectorAll('.katex-html > .base')];
  if (!display || !parts.length) return;
  const line = display.clientWidth;
  const tag = holder.querySelector('.katex-html > .tag');
  // The number stands at the end of the line and the formula in the middle of it, so it takes its room on both sides.
  const onOneLine = () => {
    const { left, right } = spanOf(parts.map(part => part.getBoundingClientRect()));
    return right - left + 2 * (tag ? widthOf(tag) : 0);
  };
  const inPieces = () => Math.max(...parts.map(widthOf));
  let taken = onOneLine;
  if (taken() <= line) return;
  if (parts.length > 1 && (line * FORMULA_FILL) / taken() < SMALLEST_FORMULA) {
    holder.classList.add('broken-up');
    taken = inPieces;
  }
  // Very small letters are wider than their share, so what it takes is measured again.
  for (let scale = 1, tries = 0; taken() > line && tries < 4; tries++) {
    scale *= (line * FORMULA_FILL) / taken();
    display.style.fontSize = `${Math.floor(scale * 1000) / 1000}em`;
  }
}

/** Makes a diagram fit the line it stands on, and a page: at its own size where that is less. */
function fitDiagram(holder: HTMLElement): void {
  const svg = holder.querySelector('svg');
  const size = svg && diagramSize(svg);
  if (!svg || !size) return;
  const share = Math.min(1, holder.clientWidth / size.w, PAGE_HEIGHT / size.h);
  svg.setAttribute('width', String(Math.floor(size.w * share)));
  svg.setAttribute('height', String(Math.floor(size.h * share)));
  svg.style.cssText = 'max-width:100%;height:auto';
}

/** A formula in a line goes over to the next between its parts; a part wider than the whole line is made smaller. */
function fitInLine(holder: HTMLElement): void {
  const widest = Math.max(0, ...[...holder.querySelectorAll('.katex-html > .base')].map(widthOf));
  const line = widthOf(holder);
  if (widest > line + 1) holder.style.fontSize = `${Math.floor(((line * FORMULA_FILL) / widest) * 1000) / 1000}em`;
}

async function drawIn(holder: HTMLElement, kind: ToDraw, source: string): Promise<DrawnBlock['state']> {
  const result = kind === 'mermaid' ? await renderDiagram(source, holder) : renderNow('latex', source, kind === 'latex-inline');
  if (!result) return 'waiting';
  if (!result.ok) return 'broken';
  holder.innerHTML = result.html;
  if (kind === 'mermaid') fitDiagram(holder);
  else {
    // Laying it out is what asks for its fonts, and it is measured in them.
    holder.getBoundingClientRect();
    await document.fonts.ready;
    (kind === 'latex' ? fitFormula : fitInLine)(holder);
  }
  return 'drawn';
}

const HOLDERS: Readonly<Record<ToDraw, { tag: string; look: string }>> = {
  mermaid: { tag: 'figure', look: 'diagram' },
  latex: { tag: 'div', look: 'formula' },
  'latex-inline': { tag: 'span', look: 'line-formula' },
};

/** The formula renderer's styles, with the fonts the page used of them inside. */
async function formulaCss(): Promise<string> {
  const { embeddedFontCss } = await import('@openartifactsai/export-kit');
  await document.fonts.ready;
  const { css: fonts } = await embeddedFontCss(document);
  const rules = [...document.styleSheets]
    .filter(sheet => sheet.href)
    .flatMap(sheet => [...sheet.cssRules])
    .filter(rule => rule instanceof CSSStyleRule && rule.selectorText.includes('.katex'));
  return [fonts, ...rules.map(rule => rule.cssText)].join('\n');
}

async function draw(page: string): Promise<DrawnPage> {
  const print = new DOMParser().parseFromString(page, 'text/html');
  document.documentElement.lang = print.documentElement.lang;
  for (const style of print.querySelectorAll('style')) document.head.append(document.importNode(style, true));
  const wide = document.createElement('style');
  // Where the renderer builds a diagram: a box at the end of the page, away again when it is done.
  wide.textContent = `body > [id^="dcode-diagram-"] { width: ${DRAWING_WIDTH}px; }`;
  document.head.append(wide);
  document.body.replaceChildren(...[...print.body.childNodes].map(node => document.importNode(node, true)));
  // Labels are measured before they are shown: the faces they are in have to be here, not on their way.
  await Promise.all([...document.fonts].map(face => face.load().catch(() => null)));
  const blocks: DrawnBlock[] = [];
  const sources = [...document.querySelectorAll<HTMLElement>('[data-draw]')];
  const formulas = sources.some(block => block.dataset.draw !== 'mermaid') && (await loadFormulas().then(() => true, () => false));
  for (const block of sources) {
    const kind = block.dataset.draw as ToDraw;
    const holder = document.createElement(HOLDERS[kind].tag);
    if (block.id) holder.id = block.id;
    holder.className = HOLDERS[kind].look;
    block.replaceWith(holder);
    const state = kind !== 'mermaid' && !formulas ? 'waiting' : await drawIn(holder, kind, block.textContent ?? '').catch((): 'broken' => 'broken');
    if (state !== 'drawn') holder.replaceWith(block);
    drawings.push(state === 'drawn' ? { holder, line: holder.querySelector('.katex-display')?.clientWidth ?? 0 } : null);
    blocks.push(state === 'drawn' ? { state, html: holder.outerHTML } : { state });
  }
  return { blocks, css: document.querySelector('.katex') ? await formulaCss() : '' };
}

const isInLine = (holder: HTMLElement): boolean => holder.classList.contains(HOLDERS['latex-inline'].look);

const boxesOf = (holder: HTMLElement, selector: string): DOMRect[] => [...holder.querySelectorAll(selector)].map(part => part.getBoundingClientRect());

/** Where a formula alone on its line is, on whole pixels for a picture of it to be cut out clean; null for one that shows nothing. */
function boxInLine(holder: HTMLElement): { x: number; y: number; width: number; height: number; below: number } | null {
  const parts = boxesOf(holder, '.katex-html > .base');
  if (!parts.length) return null;
  const foot = document.createElement('span');
  foot.style.display = 'inline-block';
  holder.append(foot);
  const { left, right } = spanOf(parts);
  // Each part has a strut as high and as deep as what it draws; the part's own box is a line high at least.
  const struts = boxesOf(holder, '.katex-html > .base > .strut');
  const x = Math.floor(left - LINE_EDGE);
  const y = Math.floor(Math.min(...struts.map(strut => strut.top)) - LINE_EDGE);
  const bottom = Math.ceil(Math.max(...struts.map(strut => strut.bottom)) + LINE_EDGE);
  return { x, y, width: Math.ceil(right + LINE_EDGE) - x, height: bottom - y, below: bottom - foot.getBoundingClientRect().bottom };
}

/** The formulas in lines not yet pictured, by their place in `drawings`. */
let lines: number[] | null = null;
let sheet: { scale: number; width: number; height: number; boxes: { x: number; y: number; width: number; height: number }[] } | null = null;

function nextLines(): LineSheet | null {
  lines ??= drawings.flatMap((drawing, at) => (drawing && isInLine(drawing.holder) ? [at] : []));
  if (!lines.length) return null;
  const lineOf = (at: number) => drawings[at]!.holder.closest('p')!;
  document.body.style.cssText = 'margin:0;padding:0;max-width:none;background:#fff';
  document.body.replaceChildren(...lines.map(lineOf));
  let widest = 0;
  const end = lines.findIndex((at, index) => {
    const line = lineOf(at).getBoundingClientRect();
    widest = Math.max(widest, line.right);
    return index > 0 && (widest > SHEET.width || line.bottom > SHEET.height);
  });
  const taken = lines.splice(0, end < 0 ? lines.length : end);
  document.body.replaceChildren(...taken.map(lineOf));
  const placed = taken.flatMap(at => {
    const box = boxInLine(drawings[at]!.holder);
    return box ? [{ at, box }] : [];
  });
  const width = Math.max(1, ...placed.map(({ box }) => box.x + box.width));
  const height = Math.max(1, ...placed.map(({ box }) => box.y + box.height));
  const scale = Math.min(LINE_SCALE, SHEET_MAX / Math.max(width, height));
  sheet = { width, height, scale, boxes: placed.map(({ box }) => box) };
  return { width, height, scale, formulas: placed.map(({ at, box }) => ({ at, width: box.width, height: box.height, below: box.below, title: '' })) };
}

async function cutOut(address: string): Promise<HTMLCanvasElement[]> {
  if (!sheet) throw new Error('Nothing is shown.');
  const { scale, boxes } = sheet;
  const whole = new Image();
  whole.src = address;
  await whole.decode();
  return boxes.map(({ x, y, width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d')!.drawImage(whole, -x * scale, -y * scale);
    return canvas;
  });
}

const cut = async (picture: string): Promise<string[]> => (await cutOut(`data:image/png;base64,${picture}`)).map(canvas => canvas.toDataURL('image/png').split(',')[1]!);

async function linePictures(): Promise<Blob[]> {
  if (!sheet) throw new Error('Nothing is shown.');
  const { pageImage } = await import('@openartifactsai/export-kit');
  const address = URL.createObjectURL(await pageImage(document, sheet.width, sheet.height, { scale: sheet.scale }));
  try {
    const blobOf = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('A formula could not be made a picture.')))));
    return await Promise.all((await cutOut(address)).map(blobOf));
  } finally {
    URL.revokeObjectURL(address);
  }
}

let shown: { holder: HTMLElement; size: DrawnCode } | null = null;

function show(at: number): DrawnCode | null {
  const drawing = drawings[at];
  if (!drawing || isInLine(drawing.holder)) return null;
  const { holder, line } = drawing;
  // What is on the page beside it stays: the capture keeps a frame of its own there.
  if (shown) shown.holder.replaceWith(holder);
  else document.body.replaceChildren(holder);
  document.body.style.cssText = 'margin:0;padding:0;max-width:none;background:#fff';
  const svg = holder.querySelector(':scope > svg');
  const full = svg instanceof SVGSVGElement ? diagramSize(svg) : null;
  let title = '';
  if (svg instanceof SVGSVGElement && full) {
    holder.style.cssText = 'margin:0;width:max-content';
    svg.setAttribute('width', String(full.w));
    svg.setAttribute('height', String(full.h));
    svg.style.cssText = 'max-width:none';
    title = svg.querySelector(':scope > title')?.textContent?.trim() ?? '';
  } else {
    // Off its card. With a number at the end of the line, or over several lines, it is the whole line; else as wide as it is.
    const whole = line && (holder.querySelector('.tag') || holder.classList.contains('broken-up'));
    holder.style.cssText = `margin:0;padding:${PICTURE_EDGE}px;background:none;box-sizing:content-box;width:${whole ? `${line}px` : 'max-content'}`;
  }
  const { width, height } = holder.getBoundingClientRect();
  shown = { holder, size: { width, height, title } };
  return shown.size;
}

async function picture(): Promise<Blob> {
  if (!shown) throw new Error('Nothing is shown.');
  const svg = shown.holder.querySelector(':scope > svg');
  if (svg instanceof SVGSVGElement) return diagramPng(svg, '#ffffff', drawnScale);
  const { width, height } = shown.size;
  const { pageImage } = await import('@openartifactsai/export-kit');
  return pageImage(document, width, height, { scale: drawnScale(width, height) });
}

declare global {
  interface Window {
    exportDrawing?: ExportDrawing;
  }
}

window.exportDrawing = { draw, show, picture, nextLines, cut, linePictures };

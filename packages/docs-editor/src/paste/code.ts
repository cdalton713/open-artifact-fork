/**
 * What a paste out of a code editor, a highlighted page or a chat needs before it is read: each line of code stays a
 * line with the spaces it starts with, and a picture of an emoji becomes the emoji.
 */
import { DOMParser, type ParseOptions, type Schema, type Slice } from 'prosemirror-model';

/** The most code joined into one block: bytes of the block as it is saved. */
export const PASTED_CODE_MAX = 24 * 1024;
const EMOJI_MAX_PX = 72;

const UNSEEN = '[hidden], [aria-hidden="true"], br.Apple-interchange-newline';
const LINE_SPAN = 'span.line, span[data-line=""]';

const isElement = (node: Node | null): node is HTMLElement => node?.nodeType === 1;
const isBox = (node: Node): node is HTMLElement => node.nodeName === 'DIV';
const isText = (node: Node): node is Text => node.nodeType === 3;

interface Piece {
  text: string;
  /** The box the text stands in; a line break stands in none. */
  box: Element | null;
}

/** The text a box shows, in order. */
function piecesOf(node: Node, box: Element): Piece[] {
  if (isText(node)) return node.data ? [{ text: node.data, box }] : [];
  if (!isElement(node) || node.matches(UNSEEN)) return [];
  if (node.nodeName === 'BR') return [{ text: '\n', box: null }];
  const within = isBox(node) ? node : box;
  return [...node.childNodes].flatMap(child => piecesOf(child, within));
}

/** A box read as one line of code, the break that ends it included; null when it holds more than a line. */
function lineOf(box: Element): string | null {
  const pieces = piecesOf(box, box);
  const text = pieces.map(piece => piece.text).join('');
  const boxes = new Set(pieces.flatMap(piece => piece.box ?? []));
  return boxes.size > 1 || text.slice(0, -1).includes('\n') ? null : text;
}

/** The lines as one text, or null when they are better left as they came. */
export function joinedCode(lines: readonly (string | null)[]): string | null {
  const shown = lines.filter(line => line !== '');
  if (shown.length < 2) return null;
  const parts: string[] = [];
  for (const line of shown) {
    if (line === null) return null;
    parts.push(line.replace(/\r?\n$/, ''));
  }
  const code = parts.join('\n');
  return new TextEncoder().encode(JSON.stringify(code)).length > PASTED_CODE_MAX ? null : code;
}

/** A code block with a box for each line, as highlighters write it, becomes plain code. */
function joinBoxedLines(pre: Element): void {
  if (pre.closest(UNSEEN) || pre.querySelector(':not(div, span, code, mark, ins, del, br)')) return;
  let around = pre;
  while (around.childNodes.length === 1 && around.firstElementChild) around = around.firstElementChild;
  const boxes = [...around.childNodes];
  if (!boxes.every(isBox) || around.querySelector('code')) return;
  const code = joinedCode(boxes.map(lineOf));
  if (code !== null) around.closest('pre, code')!.textContent = code;
}

/** Spans that are a line each with nothing between them get their line breaks. */
function breakLineSpans(root: Element): void {
  const joined = [...root.querySelectorAll<HTMLElement>(LINE_SPAN)].filter(line => {
    const next = line.nextSibling;
    if (!isElement(next) || !next.matches(LINE_SPAN)) return false;
    if (line.style.whiteSpace !== 'pre' && !line.closest('pre')) return false;
    return !line.textContent.includes('\n') && !line.querySelector(`div, br:not(.Apple-interchange-newline), ${LINE_SPAN}`);
  });
  for (const line of joined) line.append(root.ownerDocument.createElement('br'));
}

/** Blank text that starts a line goes into the first words after it: on its own it would be dropped. */
function keepIndent(line: HTMLElement): void {
  const texts: Text[] = [];
  const walker = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  const first = texts.findIndex(text => /[^ \t]/.test(text.data));
  if (first < 1) return;
  const blanks = texts.slice(0, first);
  texts[first]!.data = [...blanks, texts[first]!].map(text => text.data).join('');
  for (const blank of blanks) blank.remove();
}

const keepsSpaces = (node: Element | null): boolean => !!node && isBox(node) && node.style.whiteSpace === 'pre';

function tidyCode(root: Element): void {
  // CodeMirror's own way to wrap lines keeps spaces as `pre` does, and `pre` is the one the reader of pastes knows.
  for (const text of root.querySelectorAll<HTMLElement>('div.cm-content')) if (text.style.whiteSpace === 'break-spaces') text.style.whiteSpace = 'pre';
  root.querySelectorAll('pre').forEach(joinBoxedLines);
  breakLineSpans(root);
  for (const line of root.querySelectorAll('div')) {
    if ((keepsSpaces(line) || keepsSpaces(line.parentElement)) && !line.querySelector(':not(span, br:last-child)')) keepIndent(line);
  }
}

export interface PictureWords {
  alt: string;
  /** For the width and the height: what the style says, then what the tag says. */
  sizes: readonly (readonly (string | null)[])[];
  /** Its class, address or attributes say it is an emoji. */
  named: boolean;
}

const PIXELS: Record<string, number> = { px: 1, pt: 4 / 3, em: 16, rem: 16 };

function pixels(length: string | null): number | null {
  const [, amount, unit = 'px'] = /^\s*(\d+(?:\.\d+)?)(px|pt|em|rem)?\s*$/.exec(length ?? '') ?? [];
  return amount === undefined ? null : Number(amount) * PIXELS[unit]!;
}

const oneEmoji = (text: string): boolean =>
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]\ufe0f?\u20e3)/u.test(text) && [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length === 1;

/** The emoji a small picture stands for, or null when it is a picture of its own. */
export function emojiOf({ alt, sizes, named }: PictureWords): string | null {
  const emoji = alt.trim();
  if (!oneEmoji(emoji)) return null;
  const known = sizes.map(given => pixels(given.find(length => !!length) ?? null));
  const largest = sizes.map((given, side) => known[side] ?? pixels(given.at(-1) ?? null) ?? 0);
  if (Math.max(...largest) > EMOJI_MAX_PX) return null;
  return named || !known.includes(null) ? emoji : null;
}

function readEmoji(root: Element): void {
  for (const image of root.querySelectorAll<HTMLImageElement>('img[alt]:not([data-blob], [data-video])')) {
    const emoji = emojiOf({
      alt: image.alt,
      sizes: [
        [image.style.width, image.getAttribute('width')],
        [image.style.height, image.getAttribute('height')],
      ],
      named: image.hasAttribute('data-emoji') || /emoji/i.test(`${image.className} ${image.getAttribute('src')}`),
    });
    if (emoji) image.replaceWith(emoji);
  }
}

/** Reads pasted and dropped HTML into the document, tidied first. */
export class PasteReader extends DOMParser {
  constructor(schema: Schema) {
    super(schema, DOMParser.fromSchema(schema).rules);
  }

  override parseSlice(dom: Node, options?: ParseOptions): Slice {
    if (isElement(dom)) {
      readEmoji(dom);
      tidyCode(dom);
    }
    return super.parseSlice(dom, options);
  }
}

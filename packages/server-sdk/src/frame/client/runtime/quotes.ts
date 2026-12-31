/**
 * Words a person selected on the page: the quote of them the agent reads, which of several equal places they are, and
 * where they are later.
 */

import { childrenOf } from './boxes.ts';

/** A quote is at most about this long; a longer selection keeps its beginning and end, or its items' beginnings. */
const MOST_QUOTED = 400;
const LEFT_OUT = ' … ';
const LONG_PIECE = 277;
const SHORT_PIECE = 120;
const MIDDLE_PIECE = 154;
/** Of a list: how many items make one, the words kept of its end, and the longest cell kept as a figure. */
const FEWEST_ITEMS = 3;
const LAST_WORDS = 40;
const LONGEST_FIGURE = 24;
/** The longest selection an anchor keeps word for word, to find it again. */
const MOST_KEPT = 512;

/** The longest text equal words are counted in. */
const MOST_COUNTED = 200_000;

const FIELD = 'input,textarea,select,[contenteditable]:not([contenteditable="false" i]),[role~="textbox"],[role~="searchbox"],[role~="combobox"],[role~="spinbutton"]';
const NOT_WORDS = 'script,style,noscript,template';
/** A character of a word. */
const WORD_CHAR = /[\p{L}\p{M}\p{N}\p{Pc}]/u;
/** Scripts that put no space between words, or write small words onto the next: a word may start anywhere in them. */
const RUN_TOGETHER = ['Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Hangul', 'Arabic', 'Hebrew'].map((script) => new RegExp(`\\p{Script_Extensions=${script}}`, 'u'));

/** One text node's part of a selection, as shown. */
interface Run {
  node: Text;
  /** Where the part starts in the node. */
  from: number;
  text: string;
  block: Element;
  /** Text that does not show was passed over just before it. */
  afterGap: boolean;
}

function blockOf(node: Text): Element {
  let el = node.parentElement!;
  while (el.parentElement && /^(?:inline|contents|ruby)/.test(getComputedStyle(el).display)) el = el.parentElement;
  return el;
}

/** The text a range shows, node by node; null when some of it is what a person typed in a field. */
function runsOf(range: Range): Run[] | null {
  const root = range.commonAncestorContainer;
  if (root.nodeType === 3 && root.parentElement?.closest(FIELD)) return null;
  const runs: Run[] = [];
  let afterGap = false;
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = (root.nodeType === 3 ? root : nodes.nextNode()) as Text | null; node; node = nodes.nextNode() as Text | null) {
    const holder = node.parentElement;
    if (!holder || !range.intersectsNode(node)) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const text = node.data.slice(from, node === range.endContainer ? range.endOffset : undefined);
    if (!text || holder.closest(NOT_WORDS)) continue;
    if (holder.closest(FIELD)) {
      if (text.trim()) return null;
      continue;
    }
    if (holder.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) {
      afterGap ||= !!text.trim();
      continue;
    }
    runs.push({ node, from, text, block: blockOf(node), afterGap: afterGap && runs.length > 0 });
    afterGap = false;
  }
  return runs;
}

/** The runs as one line: a space where a block, or a run of white space, ends. `gap` is where hidden text was left out. */
function oneLine(runs: Run[]): { text: string; gap: number } {
  let text = '';
  let gap = 0;
  let block: Element | null = null;
  for (const run of runs) {
    if (block && run.block !== block) text += ' ';
    if (run.afterGap && !gap) gap = text.trimEnd().length;
    text = (text + run.text).replace(/\s+/g, ' ');
    block = run.block;
  }
  return { text: text.trim(), gap };
}

/** The first `length` characters, less a number or a character pair they would break off in the middle. */
function beginning(text: string, length: number): string {
  if (text.length <= length) return text;
  let end = length;
  if (/[\p{Nd}.,]/u.test(text[end]!)) while (end > 0 && /[\p{Nd}.,]/u.test(text[end - 1]!)) end--;
  return text.slice(0, end || length).replace(/[\ud800-\udbff]$/, '').trimEnd();
}
function ending(text: string, length: number): string {
  if (text.length <= length) return text;
  let start = text.length - length;
  if (/[\p{Nd}.,]/u.test(text[start - 1]!)) while (start < text.length && /[\p{Nd}.,]/u.test(text[start]!)) start++;
  return text.slice(start).replace(/^[\udc00-\udfff]/, '').trimStart();
}

/** Whether a selection breaks off a paragraph with more than a few words on both sides. */
function insideParagraph(run: Run, at: number): boolean {
  const around = document.createRange();
  around.selectNodeContents(run.block);
  around.setEnd(run.node, at);
  const before = around.toString().trim().length;
  return before > 20 && (run.block.textContent ?? '').trim().length - before > 20;
}

/** The rows, list items or cards alike that a selection is of, and the words before them (a table's head); null when it is of something else. */
function itemsOf(runs: Run[], range: Range): { items: Element[]; lead: string } | null {
  const first = runs[0]!;
  const last = runs[runs.length - 1]!;
  if (insideParagraph(first, first.from) || insideParagraph(last, last.from + last.text.length)) return null;
  const root = range.commonAncestorContainer;
  const start = root instanceof Element ? root : root.parentElement;
  const sets = start ? [start, ...Array.from(start.querySelectorAll('tbody,ul,ol'))] : [];
  for (const set of sets) {
    const items = childrenOf(set).filter((item) => range.intersectsNode(item) && item.textContent?.trim());
    const kind = items[0] && `${items[0].localName}.${items[0].classList[0] ?? ''}`;
    if (items.length < FEWEST_ITEMS || items.some((item) => `${item.localName}.${item.classList[0] ?? ''}` !== kind)) continue;
    if (!items.every((item) => item.matches('tr,li') || item.childElementCount > 1)) continue;
    // A few words may stand before the items (a heading, a table's head), and hardly any after.
    const first = runs.findIndex((run) => items[0]!.contains(run.node));
    const lead = oneLine(runs.slice(0, Math.max(0, first))).text;
    const after = runs.filter((run) => !set.contains(run.node) && items[0]!.compareDocumentPosition(run.node) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (first >= 0 && lead.length <= 60 && oneLine(after).text.length <= 20) return { items, lead };
  }
  return null;
}

/** Every item's first words and its short cells with a figure, within `limit`; empty when they would not tell the items apart. */
function itemBeginnings(items: Element[], runs: Run[], limit: number): string {
  const rows = items.map((item) => {
    const own = runs.filter((run) => item.contains(run.node));
    const cells = new Map<Element, Run[]>();
    for (const run of own) cells.set(run.block, [...(cells.get(run.block) ?? []), run]);
    return { words: oneLine(own).text, cells: [...cells.values()].map((cell) => oneLine(cell).text) };
  });
  const most = Math.floor(limit / rows.length) - 2;
  for (let length = most; length >= 4; length--) {
    const starts = rows.map((row) => beginning(row.words, length));
    if (new Set(starts).size <= rows.length * 0.75 || starts.some((start) => !start)) return '';
    const lines = rows.map((row, i) => {
      let told = 0;
      const figures = row.cells.filter((cell) => {
        told += cell.length + 1;
        return told - 1 > starts[i]!.length && cell.length <= LONGEST_FIGURE && /\p{Nd}/u.test(cell);
      });
      return [starts[i]!, ...figures].join('…');
    });
    const out = `${lines.join('… ')}…`;
    if (out.length <= limit) return out;
  }
  return '';
}

/**
 * The words of a selection for someone who does not see it, in about 400 characters: all of them, or their beginning and
 * end with a piece round what was passed over between them, or, of the items of a list or table, each one's beginning.
 * Null when part of it is in a field, empty when it shows no words.
 */
export function quoteOf(range: Range): string | null {
  const runs = runsOf(range);
  if (!runs) return null;
  const { text, gap } = oneLine(runs);
  if (text.length <= MOST_QUOTED) return text;
  const list = itemsOf(runs, range);
  const count = list ? `[${list.items.length} items selected]${LEFT_OUT}` : '';
  if (list) {
    const lead = list.lead && `${list.lead}… `;
    const last = ` ${count}${ending(text, LAST_WORDS)}`;
    const starts = itemBeginnings(list.items, runs, MOST_QUOTED - lead.length - last.length);
    if (starts) return lead + starts + last;
  }
  const middle = Math.max(0, gap - MIDDLE_PIECE / 2);
  if (middle + MIDDLE_PIECE <= LONG_PIECE) return `${beginning(text, LONG_PIECE)}${LEFT_OUT}${count}${ending(text, SHORT_PIECE - count.length)}`;
  const start = `${beginning(text, SHORT_PIECE)}${LEFT_OUT}`;
  if (middle >= text.length - LONG_PIECE) return `${start}${count}${ending(text, LONG_PIECE - count.length)}`;
  return `${start}${beginning(ending(text, text.length - middle), MIDDLE_PIECE)}${LEFT_OUT}${count}${ending(text, SHORT_PIECE - count.length)}`;
}

/** A pattern that finds words whatever white space is between them. */
function patternOf(words: string): RegExp | null {
  const space = '[\\s\\p{Cf}]+';
  const literal = (part: string): string => Array.from(part, (char) => (/[\p{P}\p{S}]/u.test(char) ? `\\u{${char.codePointAt(0)!.toString(16)}}` : char)).join('');
  const parts = words.split(new RegExp(space, 'u')).filter(Boolean);
  return parts.length ? new RegExp(parts.map(literal).join(space), 'gu') : null;
}

/** Whether a place in a text is within a word: letters on both sides, of a script that puts spaces between words. */
function withinWord(text: string, at: number): boolean {
  const beside = [text.charAt(at - 1), text.charAt(at)];
  return beside.every((char) => WORD_CHAR.test(char) && !RUN_TOGETHER.some((script) => script.test(char)));
}

/**
 * Which of the places where an element shows the selected words is the selected one, and how many there are; null when it
 * is the only one. A place inside a longer word counts only when the selected one is inside one too.
 */
export function placeAmong(range: Range, el: Element): [number, number] | null {
  if ((el.textContent ?? '').length > MOST_COUNTED) return null;
  const all = document.createRange();
  all.selectNodeContents(el);
  const pattern = patternOf(range.toString());
  const selected = runsOf(range)?.find((run) => run.text.trim());
  if (!pattern || !selected) return null;
  let text = '';
  let at = -1;
  let block: Element | null = null;
  for (const run of runsOf(all) ?? []) {
    if (block && run.block !== block) text += '\n';
    if (run.node === selected.node) at = text.length + selected.from + selected.text.search(/\S/);
    text += run.text;
    block = run.block;
  }
  const places = [...text.matchAll(pattern)].map((match) => ({ at: match.index, whole: !withinWord(text, match.index) && !withinWord(text, match.index + match[0].length) }));
  const own = places.find((place) => place.at === at);
  if (!own) return null;
  const counted = own.whole ? places.filter((place) => place.whole) : places;
  return counted.length > 1 ? [counted.indexOf(own) + 1, counted.length] : null;
}

/** Selected words an anchor keeps: word for word, and how far into their element's text they start. */
export interface Kept {
  text: string;
  start: number;
}

/** What an anchor on `el` keeps of the selection; null when it is too long to keep. */
export function keep(range: Range, el: Element): Kept | null {
  const text = range.toString();
  if (!text.trim() || text.length > MOST_KEPT) return null;
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  return { text, start: before.toString().length };
}

export function readKept(value: unknown): Kept | null {
  if (typeof value !== 'object' || value === null) return null;
  const { text, start } = value as Record<string, unknown>;
  return typeof text === 'string' && text.trim() && text.length <= MOST_KEPT && typeof start === 'number' && start >= 0 ? { text, start } : null;
}

/** Where the kept words are in their element now: the place nearest to where they were; null once they are gone. */
export function findKept(kept: Kept, el: Element): Range | null {
  const words = el.textContent ?? '';
  let best = -1;
  for (let at = words.indexOf(kept.text); at >= 0; at = words.indexOf(kept.text, at + 1)) {
    if (best < 0 || Math.abs(at - kept.start) < Math.abs(best - kept.start)) best = at;
  }
  if (best < 0) return null;
  const range = document.createRange();
  const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let passed = 0;
  let started = false;
  for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
    const next = passed + node.length;
    if (!started && best < next) {
      range.setStart(node, best - passed);
      started = true;
    }
    if (started && best + kept.text.length <= next) {
      range.setEnd(node, best + kept.text.length - passed);
      return range;
    }
    passed = next;
  }
  return null;
}

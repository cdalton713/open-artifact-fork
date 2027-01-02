/** The words of a chart's `<table>` cells: names keep their marks, numbers lose what is no part of them. */

import type { HtmlElement, HtmlNode } from '@openartifactsai/dc/html';
import { oneLine } from '../text.ts';

const RAISED: Readonly<Record<string, string>> = {
  ...Object.fromEntries([...'\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079'].map((raised, digit) => [digit, raised])),
  '+': '\u207a',
  '-': '\u207b',
  '\u2212': '\u207b',
};

/** A whole number in raised characters. Other raised words cannot be written so and leave a gap. */
function raise(words: string): string {
  return /^[-\u2212+]?\d+$/.test(words) ? [...words].map((char) => RAISED[char]).join('') : ' ';
}

/** Whether a raised number after `before` is its power (`10⁶`, `m²`) rather than a footnote mark. */
function takesPower(before: string): boolean {
  return !/\p{Sc}/u.test(before) && /(?:10|m|ft|in|mi|yd)$/.test(before);
}

type Reading = 'name' | 'number';

function words(nodes: readonly HtmlNode[], reading: Reading): string {
  let out = '';
  nodes.forEach((node, index) => {
    if (node.type === 'text') out += node.value;
    if (node.type !== 'element') return;
    const gap = ['br', 'tr', 'td', 'th'].includes(node.tag);
    const struck = node.tag === 's' || node.tag === 'del';
    if (gap || (struck && reading === 'number')) out += ' ';
    else if (node.tag !== 'sup') out += words(node.children, reading);
    else {
      const mark = words(node.children, 'name');
      const footnote = reading === 'number' && (mark === '1' || !takesPower(words(nodes.slice(0, index), 'name')));
      out += footnote ? ' ' : raise(mark);
    }
  });
  return out;
}

/** A cell read as a number: struck-out words and footnote marks are left out. */
export function numberWords(cell: HtmlElement): string {
  return oneLine(words(cell.children, 'number'));
}

/** Everything a cell says, on one line. */
export function cellWords(cell: HtmlElement): string {
  return oneLine(words(cell.children, 'name'));
}

/** Everything a cell says, its spaces as written. */
export function rawWords(cell: HtmlElement): string {
  return words(cell.children, 'name');
}

/** A name or a title; a `<br>` directly inside starts a new line. */
export function nameLines(cell: HtmlElement): string {
  const lines: HtmlNode[][] = [[]];
  for (const node of cell.children) {
    if (node.type === 'element' && node.tag === 'br') lines.push([]);
    else lines.at(-1)!.push(node);
  }
  return lines.map((line) => oneLine(words(line, 'name'))).join('\n').trim();
}

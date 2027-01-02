/** Web addresses written out in pasted text, each made a link where it stands. Only ones with a scheme: `notes.md` may be a file. */
import { formulasIn, NOT_TEXT } from '@openartifactsai/docs-core';
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import type { Address } from '../editor/addresses.ts';
import { schema } from '../editor/schema.ts';
import { checkHref } from '../selbar/link-url.ts';

const { code, link } = schema.marks;

const STARTS = /(?<![a-z\d])https?:\/\//gi;
/** Another address the scheme is in the middle of: `web.archive.org/web/2020/https://…`, `ftp://…`. */
const OPEN_ALREADY = /(?<![a-z\d])(?:(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?\/|(?:(?:ftps?|file):\/\/|mailto:)(?!['":;,.!?%<>{}[\]()（）「」『』＜＞]))[^\s\ufffc・]*$/i;
const PLAIN_HOST = /^https?:\/\/(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?(?:[/?#\\]|$)/i;
const NEVER_LAST = new Set(`'":;,.!?%<>{}[]()（）「」『』＜＞`);
const CLOSED_BY: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>', '（': '）', '「': '」', '『': '』', '＜': '＞' };

/** Where an address ends: at a blank, less the stops before it and any bracket it doesn't open itself. */
function endOf(text: string, from: number): number {
  let end = from;
  let closing: string | undefined;
  for (let at = from; at < text.length && !/[\s\ufffc・]/.test(text[at]!); at++) {
    const sign = text[at]!;
    if (sign === closing) closing = undefined;
    else {
      closing ??= CLOSED_BY[sign];
      if (NEVER_LAST.has(sign)) continue;
    }
    end = at + 1;
  }
  return end;
}

/** The web addresses in a line of text, in order. */
export function addressesIn(line: string, suggesting = false): Address[] {
  const found: Address[] = [];
  let reached = 0;
  for (const { 0: scheme, index } of line.matchAll(STARTS)) {
    const start = index + scheme.length;
    if (index < reached || OPEN_ALREADY.test(line.slice(reached, index)) || NEVER_LAST.has(line[start] ?? '')) continue;
    const text = line.slice(index, endOf(line, start));
    reached = index + text.length;
    if (text !== scheme && PLAIN_HOST.test(text) && 'href' in checkHref(text, suggesting)) found.push({ at: index, text, href: text });
  }
  return found;
}

const readable = (node: PMNode): boolean => node.isText && !code!.isInSet(node.marks);

/** One line's content, its addresses linked; those in code and formulas stay words. */
function linkLine(content: Fragment, suggesting: boolean): Fragment {
  let line = '';
  content.forEach(node => (line += readable(node) ? node.text : NOT_TEXT.repeat(node.nodeSize)));
  const formulas = formulasIn(line);
  const found = addressesIn(line, suggesting).filter(({ at, text }) => !formulas.some(({ from, to }) => from < at + text.length && at < to));
  let linked = Fragment.empty;
  let reached = 0;
  for (const { at, text, href } of found) {
    linked = linked.append(content.cut(reached, at));
    reached = at + text.length;
    content.cut(at, reached).forEach(node => (linked = linked.addToEnd(node.mark(link!.create({ href }).addToSet(node.marks)))));
  }
  return found.length ? linked.append(content.cut(reached)) : content;
}

function linkBlocks(content: Fragment, suggesting: boolean): Fragment {
  if (content.firstChild?.isInline) return linkLine(content, suggesting);
  const blocks: PMNode[] = [];
  content.forEach(node => blocks.push(node.isLeaf || node.type.spec.code ? node : node.copy(linkBlocks(node.content, suggesting))));
  return Fragment.from(blocks);
}

/** What is pasted, with each web address in it a link. */
export const linkAddresses = (slice: Slice, suggesting = false): Slice => new Slice(linkBlocks(slice.content, suggesting), slice.openStart, slice.openEnd);

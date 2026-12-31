/**
 * The words of a comment that waited for the connection, found again in the doc as it is once the comment can go out:
 * where they were, or what someone wrote in their place meanwhile. Then the comment says it is about what was there.
 */
import { type Block, type DocState, isAtom, isText, walk } from '@openartifactsai/docs-core';
import { isEmoji } from './threads.ts';

/** Words a comment is on, with what stood beside them in their line. */
export interface QuotedWords {
  range: [string, string];
  /** Every character of them, in order. */
  ids: string[];
  text: string;
  /** The line all of them are in; words of several lines have none. */
  block?: string;
  /** The characters before and after them in that line, the nearest first. */
  before: string[];
  after: string[];
}

/** How far beside the words the doc is still known by. */
const BESIDE = 20;

const lines = (doc: DocState): Block[] => [...walk(doc.blocks)].map(({ block }) => block).filter(isText);

export function quotedWords(doc: DocState, range: readonly [string, string]): QuotedWords | null {
  const ids: string[] = [];
  let first: { block: Block; at: number } | null = null;
  for (const block of lines(doc)) {
    const inline = block.inline ?? [];
    const from: number = first ? 0 : inline.findIndex(item => item.id === range[0]);
    if (from === -1) continue;
    first ??= { block, at: from };
    const to = inline.findIndex(item => item.id === range[1]);
    ids.push(...inline.slice(from, to === -1 ? undefined : to + 1).map(item => item.id));
    if (to === -1) continue;
    const alone = first.block === block;
    return {
      range: [range[0], range[1]],
      ids,
      text: alone ? textOf(inline.slice(from, to + 1)) : '',
      ...(alone ? { block: block.id } : {}),
      before: alone ? inline.slice(Math.max(0, from - BESIDE), from).map(item => item.id).reverse() : [],
      after: alone ? inline.slice(to + 1, to + 1 + BESIDE).map(item => item.id) : [],
    };
  }
  return null;
}

const textOf = (items: NonNullable<Block['inline']>): string => items.map(item => (isAtom(item) ? ' ' : item.ch)).join('');
const sameWords = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

export interface FoundWords {
  range: [string, string];
  /** Someone wrote other words in their place. */
  changed: boolean;
}

/** `typedHere`: whether the person typed a character themselves. `null`: the words, and their place, are gone. */
export function foundAgain(doc: DocState, words: QuotedWords, typedHere: (id: string) => boolean): FoundWords | null {
  const there = new Set(lines(doc).flatMap(block => (block.inline ?? []).map(item => item.id)));
  const [first, last] = words.range;
  if (there.has(first) || there.has(last)) {
    const left = words.ids.filter(id => there.has(id));
    return { range: [left[0]!, left.at(-1)!], changed: false };
  }
  const line = words.block ? lines(doc).find(block => block.id === words.block)?.inline : undefined;
  if (!line) return null;
  const at = new Map(line.map((item, index) => [item.id, index]));
  const beside = (ids: readonly string[], edge: number): number | undefined => (ids.length ? at.get(ids.find(id => at.has(id)) ?? '') : edge);
  const before = beside(words.before, -1);
  const after = beside(words.after, line.length);
  if (before === undefined || after === undefined || after - before < 2) return null;
  const written = line.slice(before + 1, after);
  const text = textOf(written);
  if (written.length > Math.max(2 * words.ids.length, BESIDE) || !/[\p{L}\p{N}]/u.test(text)) return null;
  const range: [string, string] = [written[0]!.id, written.at(-1)!.id];
  if (written.some(item => item.suggest) || range.some(typedHere)) return null;
  return { range, changed: !sameWords(text, words.text) };
}

/** Stored with the comment, so everyone reads it as written: not in the reader's language. */
export const EARLIER_VERSION = '> Written about an earlier version of this text\n\n';

/** A longer comment says enough by itself. */
const SHORT = 1300;

/**
 * A comment as it goes out on the words found for it. On changed words it says it was written about others, unless it
 * is for the agent; a reaction and a long comment stay with the words they were made on (`range` left out).
 */
export function aboutFound(text: string, found: FoundWords, forAgent: boolean): { text: string; range?: [string, string] } {
  if (!found.changed) return { text, range: found.range };
  if (isEmoji(text) || text.length >= SHORT) return { text };
  return { text: forAgent ? text : `${EARLIER_VERSION}${text}`, range: found.range };
}

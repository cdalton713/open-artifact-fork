/**
 * Where a space is missing between Chinese or Japanese and Latin letters or digits. Pure (no DOM).
 *
 * Only spaces are added: no other character changes, and text that has its spaces gets none, so a second run adds
 * nothing. Code, addresses, file paths and Korean (whose words carry their own spaces) stay as they are, and so does
 * everything in an open suggestion.
 */
import type { Mark, Node as PMNode } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';
import { isSuggestionMark, schema } from '../editor/schema.ts';

/** Han, Hiragana and Katakana only; Hangul is left out so Korean words stay as written. */
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\u30fc';
/** Letters (accented ones too) and digits; not the full-width forms, which already stand apart. */
const LATIN = 'A-Za-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f';
/** What ends an address in a Chinese sentence: a space or a full-width mark. */
const STOP = '\\s\u2014\u2018-\u201d\u2026\u3000-\u303f\uff00-\uffef';

const HAS_CJK = new RegExp(`[${CJK}]`, 'u');

const GAP = new RegExp(
  [
    `(?<=[${CJK}])(?=[${LATIN}])`,
    // Not after a lone sign's letter: `%s`, `\\n` and `$1` are placeholders in the text around them.
    `(?<=[${LATIN}])(?<![%$\\\\][${LATIN}])(?=[${CJK}])`,
    // 10%, C++ and C# end in a sign that belongs to the word; the # of `page.md#…` leads to a heading's name.
    `(?<=[0-9]%|[${LATIN}]\\++|(?<![${LATIN}])[A-Z]#)(?=[${CJK}])`,
  ].join('|'),
  'gu',
);

const KEPT = new RegExp(
  [
    // An address. Its host is ASCII, so Chinese right after the host is the sentence going on; a path may hold Chinese.
    `[a-z][a-z0-9+.-]*://[^${STOP}${CJK}/?#]*(?:[/?#][^${STOP}]*)?`,
    // A path from a root: /Users/…, ~/…, ./….
    `(?<!\\w)(?:~|\\.{1,2})?/[\\w.-]+/[^${STOP}]*`,
    // A relative path to a file: docs/….md.
    `(?<![\\w.-])[\\w.-]+/[^${STOP}]*\\.[a-z][a-z0-9]{0,5}(?![\\w])`,
  ].join('|'),
  'giu',
);

/** Stands for something a space is never put beside. */
const HELD = '\ufffc';

/** Whether the text has any Chinese or Japanese to space. */
export const hasCjk = (text: string): boolean => HAS_CJK.test(text);

/** The offsets in `text` that a space is missing at, in order. */
export function missingSpaces(text: string): number[] {
  if (!hasCjk(text)) return [];
  const kept = [...text.matchAll(KEPT)].map(match => [match.index, match.index + match[0].length] as const);
  const out: number[] = [];
  for (const { index } of text.matchAll(GAP)) if (!kept.some(([from, to]) => from < index && index < to)) out.push(index);
  return out;
}

const ADDRESS = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*$/i;

/** One text run as the rules read it, as long as the run itself. */
function readRun(text: string, marks: readonly Mark[]): string {
  if (marks.some(isSuggestionMark)) return HELD.repeat(text.length);
  const whole = marks.some(mark => mark.type === schema.marks.code || (mark.type === schema.marks.link && ADDRESS.test(text)));
  // Inline code or a linked address is one Latin word: spaced from the Chinese around it, never inside.
  return whole ? text.replace(/[^]/g, char => (/[!-~]/.test(char) ? 'A' : HELD)) : text;
}

/** The positions in `doc` that a space is missing at, in order. */
export function missingSpacesIn(doc: PMNode): number[] {
  const out: number[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code || node.attrs.suggestId) return false;
    if (!node.isTextblock) return true;
    let text = '';
    node.forEach(child => {
      text += child.isText ? readRun(child.text!, child.marks) : HELD.repeat(child.nodeSize);
    });
    for (const offset of missingSpaces(text)) out.push(pos + 1 + offset);
    return false;
  });
  return out;
}

/** Puts a space at each of `places` (last first, so the earlier ones hold), formatted as the text on both sides is. */
export function writeSpaces(tr: Transaction, places: readonly number[]): Transaction {
  for (let index = places.length - 1; index >= 0; index--) {
    const { nodeBefore, nodeAfter } = tr.doc.resolve(places[index]!);
    const marks = nodeBefore?.marks.filter(mark => mark.isInSet(nodeAfter?.marks ?? [])) ?? [];
    tr.insert(places[index]!, schema.text(' ', marks));
  }
  return tr;
}

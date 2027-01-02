/** The fixes the comments list keeps: where each stands in the doc, what was decided, and how they come back after a reload. */
import type { Node as PMNode } from 'prosemirror-model';
import type { Mappable } from 'prosemirror-transform';
import { type IssueKind, passKey, type SpellingIssue, textBlocks } from './rules.ts';

/** `made`: the words were changed; `passed`: they were left as they are. */
export type Verdict = 'open' | 'made' | 'passed';

export interface KeptFix {
  id: string;
  from: number;
  to: number;
  was: string;
  now: string;
  kind: IssueKind;
  label: string;
  /** What passing over it remembers. */
  key: string;
  /** The agent found it, so no rule lists it again once it is taken back. */
  asked: boolean;
  verdict: Verdict;
}

let serial = 0;
const newId = (): string => `kept-${++serial}`;

export function keptOf(issue: SpellingIssue, verdict: Verdict, asked = false): KeptFix {
  return { id: newId(), from: issue.from, to: issue.to, was: issue.word, now: issue.suggestions[0] ?? issue.word, kind: issue.kind, label: issue.label, key: passKey(issue), asked, verdict };
}

const wordsAt = (doc: PMNode, { from, to }: { from: number; to: number }): string | null =>
  from >= 0 && from < to && to <= doc.content.size ? doc.textBetween(from, to, '\n', '\ufffc') : null;

/** Where a fix stands by the words now there: null once they are others. An undo of the change opens it again. */
export function standing(fix: KeptFix, doc: PMNode): Verdict | null {
  const words = wordsAt(doc, fix);
  if (words === fix.now) return fix.verdict === 'made' ? 'made' : null;
  if (words !== fix.was) return null;
  if (fix.verdict === 'made') return fix.asked ? 'open' : null;
  return fix.verdict;
}

/** The decided fixes that still stand, in the order of the text. */
export const rowsOf = (kept: readonly KeptFix[], doc: PMNode): KeptFix[] =>
  kept
    .filter(fix => {
      const now = standing(fix, doc);
      return now === 'made' || now === 'passed';
    })
    .sort((a, b) => a.from - b.from);

export const crosses = (a: { from: number; to: number }, b: { from: number; to: number }): boolean => a.from < b.to && b.from < a.to;

/** `more` in the place of whatever was kept on the same words. */
export const withKept = (kept: readonly KeptFix[], more: readonly KeptFix[]): KeptFix[] => [...kept.filter(fix => !more.some(each => crosses(each, fix))), ...more];

/** The kept fixes after a change to the doc; words typed right beside one are not taken into it. */
export const mapKept = (kept: readonly KeptFix[], mapping: Mappable): KeptFix[] =>
  kept.flatMap(fix => {
    const from = mapping.map(fix.from, 1);
    const to = mapping.map(fix.to, -1);
    return from < to ? { ...fix, from, to } : [];
  });

/** What was decided about `ids`, taken back: what the agent found is open again, the rest is up to the rules. */
export const reopened = (kept: readonly KeptFix[], ids: ReadonlySet<string>): KeptFix[] =>
  kept.flatMap(fix => (!ids.has(fix.id) ? fix : fix.asked ? { ...fix, verdict: 'open' as const } : []));

const AROUND = 24;
const MOST_KEPT = 200;

/** A kept fix as the session storage holds it: found again by the words around it. */
export interface StoredFix extends Pick<KeptFix, 'was' | 'now' | 'kind' | 'label' | 'key' | 'asked' | 'verdict'> {
  before: string;
  after: string;
}

export function writeKept(kept: readonly KeptFix[], doc: PMNode): StoredFix[] {
  const blocks = textBlocks(doc);
  return kept.slice(-MOST_KEPT).flatMap(fix => {
    const verdict = standing(fix, doc);
    const block = blocks.find(({ from, text }) => from <= fix.from && fix.to <= from + text.length);
    if (!verdict || !block) return [];
    const { was, now, kind, label, key, asked } = fix;
    const at = fix.from - block.from;
    const end = fix.to - block.from;
    return { was, now, kind, label, key, asked, verdict, before: block.text.slice(Math.max(0, at - AROUND), at), after: block.text.slice(end, end + AROUND) };
  });
}

const isVerdict = (value: unknown): value is Verdict => value === 'open' || value === 'made' || value === 'passed';

export function parseKept(value: unknown): StoredFix[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MOST_KEPT).flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const { was, now, kind, label, key, asked, verdict, before, after } = item as Record<string, unknown>;
    if (typeof was !== 'string' || typeof now !== 'string' || typeof label !== 'string' || typeof key !== 'string') return [];
    if (!was || !now || !isVerdict(verdict) || typeof before !== 'string' || typeof after !== 'string') return [];
    return { was, now, kind: kind === 'spelling' ? 'spelling' : 'grammar', label, key, asked: asked === true, verdict, before, after };
  });
}

/** Finds stored fixes in the doc again; one whose words are no longer there is let go. */
export function placeKept(stored: readonly StoredFix[], doc: PMNode): KeptFix[] {
  const blocks = textBlocks(doc);
  const placed: KeptFix[] = [];
  for (const { before, after, ...fix } of stored) {
    const words = fix.verdict === 'made' ? fix.now : fix.was;
    const line = before + words + after;
    for (const block of blocks) {
      let from = -1;
      for (let at = block.text.indexOf(line); at >= 0 && from < 0; at = block.text.indexOf(line, at + 1)) {
        const start = block.from + at + before.length;
        if (!placed.some(other => crosses(other, { from: start, to: start + words.length }))) from = start;
      }
      if (from < 0) continue;
      placed.push({ ...fix, id: newId(), from, to: from + words.length });
      break;
    }
  }
  return placed;
}

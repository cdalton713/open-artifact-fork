/**
 * The places the person and someone else both wrote in while the page was offline. The doc holds the other's words and
 * a suggestion of the person's holds theirs (sync/apart.ts); this browser remembers which suggestions those are, so
 * their cards show the two versions to choose from.
 */
import { type Block, type DocState, isAtom, walk } from '@openartifactsai/docs-core';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { create } from 'zustand';
import { quote, suggestionParts } from '../suggest/summary.ts';
import type { Clash } from '../sync/apart.ts';
import type { Writer } from './writers.ts';

/** `by`: who wrote the other version (or took the line out), when it is known. */
export type ClashRecord = Pick<Clash, 'kind' | 'mine' | 'theirs'> & Writer;

const KEY = 'open-artifacts.docs.offline-clashes';
const MOST = 64;

function remembered(): Record<string, ClashRecord> {
  try {
    const kept: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return {};
    return Object.fromEntries(Object.entries(kept as Record<string, ClashRecord>).filter(([, record]) => typeof record?.mine === 'string' && typeof record.theirs === 'string'));
  } catch {
    return {};
  }
}

export const useClashes = create<{ known: Record<string, ClashRecord> }>(() => ({ known: remembered() }));

/** Remembers clashes by their suggestions' ids; the latest are kept, in this browser. */
export function rememberClashes(records: Readonly<Record<string, ClashRecord>>): void {
  const known = Object.fromEntries(Object.entries({ ...useClashes.getState().known, ...records }).slice(-MOST));
  useClashes.setState({ known });
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(known));
  } catch {
    // Not kept: the cards know them while the page is open.
  }
}

/** What a clash's card shows in place of an ordinary suggestion's. */
export interface ClashCard {
  accept: string;
  leave: string;
  /** Why the text is a suggestion now. */
  why?: string;
  /** The two versions, the doc's first, and what stands around them. */
  versions?: { around: string; list: Array<{ label: string; text: string }> };
}

/** The longest name a sentence of a card has room for. */
const NAME_ROOM = 17;
const AROUND = 60;
const SENTENCE_END = /[.!?…]["”’)\]]*\s|[。！？][”’」』）]*/g;

const STOPS = /[.!?…。！？]["”’)\]」』）]*$/;

/** The part of a sentence before a place and the part after it, in one line. */
function aroundPlace(before: string, after: string): string {
  const start = [...before.matchAll(SENTENCE_END)].at(-1);
  const lead = before.slice(start ? start.index + start[0].length : 0).slice(-AROUND);
  const end = after.matchAll(SENTENCE_END).next().value;
  const rest = after.slice(0, end ? end.index + end[0].trimEnd().length : undefined).slice(0, AROUND);
  return lead.trim() || /[\p{L}\p{N}]/u.test(rest) ? `${lead.trimStart()}…${rest.trimEnd()}` : '';
}

function textAround(block: Block, id: string): [string, string] {
  const items = block.inline ?? [];
  const first = items.findIndex(item => item.suggest?.id === id);
  const last = items.findLastIndex(item => item.suggest?.id === id);
  const said = (list: typeof items) => list.filter(item => item.suggest?.op !== 'ins').map(item => (isAtom(item) ? ' ' : item.ch)).join('');
  return [said(items.slice(0, first)), said(items.slice(last + 1))];
}

/** What the card of suggestion `id` shows when it is one of those; `null` when it isn't, or no longer reads like one. */
export function clashCard(doc: DocState, id: string, record: ClashRecord | undefined): ClashCard | null {
  if (!record) return null;
  const { blocks, runs } = suggestionParts(doc, id);
  if (record.kind === 'line') {
    if (!blocks.length || !blocks.every(part => part.op === 'ins')) return null;
    return {
      accept: uiText('Put it back'),
      leave: uiText('Leave it out'),
      why: record.by && record.by.length <= NAME_ROOM
        ? uiFormat`${record.by} removed this text before your edit was saved online.`
        : uiText('Edited offline. This text was removed before the edit was saved online.'),
    };
  }
  const old = runs.filter(run => run.op === 'del');
  const added = runs.filter(run => run.op === 'ins');
  if (blocks.length || !added.length || old.length + added.length !== runs.length) return null;
  const card = {
    accept: uiText('Keep yours'),
    leave: !old.length ? uiText('Leave it out') : record.by && !record.agent ? uiText('Keep theirs') : uiText('Keep the other'),
  };
  const [theirs, mine] = [old, added].map(list => quote(list.map(run => run.text).join(''))) as [string, string];
  const whole = !runs.some(run => run.atoms.length) && new Set(runs.map(run => run.block)).size === 1;
  if (!whole || !theirs || theirs !== quote(record.theirs) || mine !== quote(record.mine) || theirs === mine) return card;
  const block = [...walk(doc.blocks)].find(place => place.block.id === runs[0]!.block)!.block;
  const [before, after] = textAround(block, id);
  return {
    ...card,
    versions: {
      around: aroundPlace(before, STOPS.test(mine) ? '' : after),
      list: [
        { label: record.by ? uiFormat`${record.by} wrote` : uiText('In the doc now'), text: theirs },
        { label: uiText('You wrote offline'), text: mine },
      ],
    },
  };
}

/** The two versions in one line, for a screen reader. */
export const clashSaid = ({ versions }: ClashCard): string =>
  versions ? [versions.around, ...versions.list.flatMap(({ label, text }) => [label, text])].filter(Boolean).join(', ') : '';

/**
 * What a person laid over the film (`modules/laid.json`): the record as the page holds it, the item picked, and the
 * changes, each one undo step. A change while it is being dragged is only shown (sent to the stage); letting go
 * writes it, which reloads the film with its sound.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { toast } from '@openartifactsai/ui';
import {
  EMPTY_LAID_RECORD,
  LAID_MODULE,
  filmInks,
  filmModule,
  filmSources,
  laidItemsOffTimeline,
  laidSceneKey,
  mergeLaid,
  parseLaidRecord,
  serializeLaidRecord,
  type ClockPart,
  type LaidItem,
  type LaidPart,
  type LaidRecord,
  type TitleInk,
} from '@openartifactsai/motion-core';
import { useComments } from '../comments/comments.ts';
import { filmEngine } from '../engine/engine-context.ts';
import { pushUndo } from '../engine/undo.ts';
import { useFilm, type FilmState } from '../stores/film.ts';
import { useUi } from '../stores/ui.ts';
import { TWEAKS_PANEL } from '../tweaks/panel-id.ts';
import { agentName, useWorking } from '../stores/working.ts';
import { readRecord, refusesLaterRecord, writeRecord } from '../tweaks/record-documents.ts';
import { sayOnceShown } from './late-say.ts';
import { latestEachFrame } from './model.ts';
import * as words from './words.ts';

export interface LaidUi {
  /** The item picked on the picture, the timeline or the panel. */
  selected: string | null;
  /** A change on its way (a drag), shown on the stage and the rows until it is written or dropped. */
  draft: LaidRecord | null;
  /** The picked item's fields show in the Properties panel instead of the card over the picture. */
  inPanel: boolean;
}

export const useLaidUi = create<LaidUi>()(() => ({ selected: null, draft: null, inPanel: false }));

/** The record the page holds now. */
export const laidNow = (): LaidRecord => readRecord(LAID_MODULE, parseLaidRecord);

/** The scenes as laid items see them, from the timeline's parts. */
export function laidPartsOf(parts: readonly ClockPart[]): LaidPart[] {
  return parts.map((part, index) => ({ key: laidSceneKey(part.key, index), start: part.playStart, dur: part.playDur, label: part.label }));
}

export const laidParts = (): LaidPart[] => laidPartsOf(useFilm.getState().clock?.parts ?? []);

/** Why the page may not change what is laid now, or `null`. */
export function laidBlock(): string | null {
  const working = useWorking.getState();
  if (working.readOnlyReason !== null) return working.readOnlyReason;
  if (working.activity === 'working') return words.whileWorking(working.name);
  if (useComments.getState().on) return words.WHILE_COMMENTING;
  return null;
}

/** Shows `record` on the stage without writing it; `null` takes the preview away. */
const sendLaid = latestEachFrame<LaidRecord | null>(
  (record) => filmEngine()?.stage.send({ type: 'laid', record }),
  (run) => (typeof requestAnimationFrame === 'undefined' ? run() : requestAnimationFrame(run)),
);

/** Tries `record` on the stage without writing it (`null`: back to what is written). The stage hears at most one a
 *  frame while a drag goes on; going back is said at once. */
export function previewLaid(record: LaidRecord | null): void {
  useLaidUi.setState({ draft: record });
  sendLaid(record, record === null);
}

export function selectLaid(id: string | null): void {
  if (useLaidUi.getState().selected !== id) useLaidUi.setState(id === null ? { selected: null, inPanel: false } : { selected: id });
}

/** Shows the picked item's fields in the Properties panel (`true`) or on its card over the picture. */
export function editInPanel(on: boolean): void {
  useLaidUi.setState({ inPanel: on });
  if (on) useUi.getState().openPanel(TWEAKS_PANEL);
}

function write(record: LaidRecord): boolean {
  return writeRecord(LAID_MODULE, serializeLaidRecord(record));
}

/**
 * Writes `make(record)` as one undo step called `label`; `said` is announced once the picture shows it. Refused, with a toast, while the
 * agent works, in comment mode, or when a newer page wrote the record. Returns the record written, or `null`.
 */
export function changeLaid(label: string, make: (record: LaidRecord) => LaidRecord, said?: string): LaidRecord | null {
  const block = laidBlock();
  if (block !== null) {
    toast.add({ title: block });
    previewLaid(null);
    return null;
  }
  if (refusesLaterRecord(LAID_MODULE, 'items')) {
    previewLaid(null);
    return null;
  }
  const before = laidNow();
  const after = make(before);
  const same = serializeLaidRecord(after) === serializeLaidRecord(before);
  if (same || !write(after)) {
    previewLaid(null);
    return same ? after : null;
  }
  // The draft stays on show until the film is decoded again with it (see `watchLaidDraft`), so nothing jumps back.
  useLaidUi.setState({ draft: after });
  pushUndo({
    label,
    undo: () => step(after, before, words.undoWhileWorking(agentName())),
    redo: () => step(before, after, words.redoWhileWorking(agentName())),
  });
  if (said !== undefined) sayOnceShown(said);
  return after;
}

// Our change from `from` to `to`, made on the record as it is now: other changes made since stay.
function step(from: LaidRecord, to: LaidRecord, busy: string): unknown {
  if (useWorking.getState().activity === 'working') return { said: busy, keep: true };
  const merged = mergeLaid(from, to, laidNow());
  write(merged);
  const selected = useLaidUi.getState().selected;
  if (selected !== null && !merged.items.some((item) => item.id === selected)) selectLaid(null);
  return undefined;
}

/** The item with `id` in the record on show (the draft, else the page's). */
export function laidItem(record: LaidRecord, id: string | null): LaidItem | undefined {
  return id === null ? undefined : record.items.find((item) => item.id === id);
}

/** Changes one item as one step. */
export function changeItem(id: string, label: string, make: (item: LaidItem) => LaidItem, said?: string): LaidRecord | null {
  return changeLaid(label, (record) => ({ ...record, items: record.items.map((item) => (item.id === id ? make(item) : item)) }), said);
}

/** Shows one item changed, without writing. */
export function previewItem(id: string, make: (item: LaidItem) => LaidItem): void {
  const base = laidNow();
  previewLaid({ ...base, items: base.items.map((item) => (item.id === id ? make(item) : item)) });
}

function parseText(text: string | null): LaidRecord {
  if (text === null) return EMPTY_LAID_RECORD;
  try {
    return parseLaidRecord(JSON.parse(text) as unknown);
  } catch {
    return EMPTY_LAID_RECORD;
  }
}

const filmText = (film: FilmState['film']): string | null => (film === null ? null : (filmModule(film, LAID_MODULE)?.text ?? null));

/** The record on show now, outside React: the draft, else the decoded film's. */
export const shownLaid = (): LaidRecord => useLaidUi.getState().draft ?? parseText(filmText(useFilm.getState().film));

/** The record on show: the draft while one is on its way, else the film's as decoded. */
export function useLaidRecord(): LaidRecord {
  const text = useFilm((s) => filmText(s.film));
  const draft = useLaidUi((s) => s.draft);
  const parsed = useMemo(() => parseText(text), [text]);
  return draft ?? parsed;
}

/** The timeline's scenes as laid items see them. */
export function useLaidParts(): LaidPart[] {
  const parts = useFilm((s) => s.clock?.parts ?? null);
  return useMemo(() => laidPartsOf(parts ?? []), [parts]);
}

/** Drops the draft once the decoded film's record changes (it then holds what was written). */
export function watchLaidDraft(): () => void {
  let text: string | null = null;
  return useFilm.subscribe((state) => {
    const next = filmText(state.film);
    if (next === text) return;
    text = next;
    if (useLaidUi.getState().draft !== null) useLaidUi.setState({ draft: null });
  });
}

/** The film's palette colors, with the page's color changes, for drawing a shape's ink off the picture. */
export function useLaidInks(): TitleInk[] {
  const film = useFilm((s) => s.film);
  const recolored = useFilm((s) => s.records.recolored);
  return useMemo(() => (film === null ? [] : filmInks(filmSources(film), recolored?.colors ?? [])), [film, recolored]);
}

/**
 * Keeps the page in step with the timeline's scenes. Where an item plays is always worked out from its scene's key, so
 * a scene retimed, moved, cut, hidden or brought back takes what was laid on it along, and undoing the scene change
 * undoes that too; an item whose scene is gone waits in its own row. The card of a picked item that lost its scene
 * closes.
 */
export function watchLaidScenes(): () => void {
  let parts: readonly ClockPart[] | null = null;
  return useFilm.subscribe((state) => {
    const next = state.clock?.parts ?? null;
    if (next === parts) return;
    parts = next;
    const selected = useLaidUi.getState().selected;
    if (selected === null || next === null) return;
    if (laidItemsOffTimeline(shownLaid(), laidPartsOf(next)).some((item) => item.id === selected)) selectLaid(null);
  });
}

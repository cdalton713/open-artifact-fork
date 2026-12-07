/**
 * Unsaved-work recovery: while edits are waiting to be saved, the slides and
 * index that differ from the saved files are copied to localStorage. If the
 * tab closes (or loses write access) before the save lands, the next visit
 * offers to bring them back. Copies older than three days are dropped.
 */

import { STASH_KEEP_MS, storedJson } from '@openartifactsai/editor-kit';
import { parseDeckIndex, serializeDeckIndex, serializeSlide, type Slide } from '@openartifactsai/slides-core';
import { isDirty, readSlide, deckFaces, useDeck, type SlideEntry } from '../state/deck.ts';
import { offeredSlideChanged, type OfferedSlide } from '../lib/recovery-offer.ts';
import { maybeSession } from './session.ts';

/** Debounce of copies while typing, ms. */
const WRITE_DELAY = 1500;

/** A stored copy. */
export interface Recovery {
  at: number;
  /** Slide id → its unsaved text (null: deleted here). */
  slides: Record<string, string | null>;
  /** The unsaved index text. */
  index?: string;
  /** Slide id → the saved text its unsaved edits were made on (null: no file then). */
  bases?: Record<string, string | null>;
}

/** A stored copy offered to the person, with each listed slide as it was when the offer appeared. */
export interface RecoveryOffer extends Recovery {
  offered: Record<string, OfferedSlide>;
}

let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * The copy offered at boot that the person has not restored or discarded
 * (dismissing the offer leaves it here): it stays stored, beside newer
 * unsaved edits, so the next visit offers it again.
 */
let waiting: Recovery | null = null;

/** This artifact's stored copy (by page URL: one artifact per editor page). */
const stored = () => storedJson<Recovery>(`open-artifacts-slides:recovery:${location.pathname}`, (value) => value as Recovery | null);

function read(): Recovery | null {
  const store = stored();
  const value = store.read();
  if (value === null) return null;
  if (!value || typeof value.at !== 'number' || Date.now() - value.at > STASH_KEEP_MS) {
    store.clear();
    return null;
  }
  return value;
}

/** Copies the unsaved state now (`immediate`) or shortly. */
export function saveRecovery(immediate = false): void {
  if (!maybeSession()) return;
  const write = (): void => {
    timer = null;
    const state = useDeck.getState();
    if (!isDirty(state)) return;
    // This visit's edits go beside the offered copy, replacing it for the slides they touch.
    const slides: Record<string, string | null> = { ...waiting?.slides };
    const bases: Record<string, string | null> = { ...waiting?.bases };
    for (const [id, entry] of Object.entries(state.slides)) {
      if ((entry.slide !== entry.saved || entry.gone) && !entry.held) {
        slides[id] = serializeSlide(entry.slide);
        bases[id] = entry.savedText;
      }
    }
    for (const [id, entry] of Object.entries(state.trash)) {
      if (entry.hash === null) continue;
      slides[id] = null;
      bases[id] = entry.savedText;
    }
    const index = state.index !== state.indexSaved && !state.indexError ? serializeDeckIndex(state.index) : waiting?.index;
    stored().write({ at: Date.now(), slides, bases, ...(index !== undefined ? { index } : {}) });
  };
  if (timer) clearTimeout(timer);
  if (immediate) write();
  else timer = setTimeout(write, WRITE_DELAY);
}

/** Forgets the stored copy of this visit's edits (after a save landed); a copy still waiting for the person's choice stays. */
export function clearRecovery(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (waiting) stored().write(waiting);
  else stored().clear();
}

/** Drops the offered copy for good (Discard, or Keep newer version); this visit's unsaved edits stay stored. */
export function discardRecovery(): void {
  waiting = null;
  clearRecovery();
  saveRecovery(true);
}

/** The listed slides restoring the offer would now replace newer versions of. */
export function changedSinceOffer(offer: RecoveryOffer, state: { slides: Record<string, SlideEntry> }): string[] {
  return Object.keys(offer.offered).filter((id) => {
    const entry = state.slides[id];
    return offeredSlideChanged(offer.offered[id]!, entry && { savedText: entry.savedText, edited: entry.slide !== entry.saved || Boolean(entry.gone) });
  });
}

/**
 * A stored copy that still differs from the files as loaded, or null. Slides
 * whose saved text already equals the copy are left out.
 */
export function pendingRecovery(): RecoveryOffer | null {
  const record = read();
  if (!record) return null;
  const state = useDeck.getState();
  const slides: Record<string, string | null> = {};
  const bases: Record<string, string | null> = {};
  const offered: Record<string, OfferedSlide> = {};
  for (const [id, text] of Object.entries(record.slides)) {
    const entry = state.slides[id];
    if (text === null ? entry === undefined : entry?.savedText === text) continue;
    slides[id] = text;
    const base = record.bases?.[id];
    if (base !== undefined) bases[id] = base;
    offered[id] = { text, present: entry !== undefined, seen: entry?.savedText ?? null, ...(base !== undefined ? { base } : {}) };
  }
  const index = record.index !== undefined && record.index !== (state.indexSaved ? serializeDeckIndex(state.indexSaved) : null) ? record.index : undefined;
  if (Object.keys(slides).length === 0 && index === undefined) {
    waiting = null;
    clearRecovery();
    return null;
  }
  waiting = { at: record.at, slides, bases, ...(index !== undefined ? { index } : {}) };
  return { ...waiting, offered };
}

/** Applies a stored copy as one undoable edit. */
export function restoreRecovery(record: Recovery): void {
  const state = useDeck.getState();
  const faces = deckFaces(state.index);
  const slides: Record<string, Slide | null> = {};
  for (const [id, text] of Object.entries(record.slides)) {
    if (text === null) slides[id] = null;
    else {
      const read = readSlide(id, text, faces);
      if (!read.held) slides[id] = read.slide;
    }
  }
  let index = state.index;
  if (record.index) {
    const parsed = parseDeckIndex(record.index);
    if (!parsed.error) index = parsed.index;
  }
  state.apply('Restore unsaved changes', { slides, index });
  waiting = null;
  clearRecovery();
}

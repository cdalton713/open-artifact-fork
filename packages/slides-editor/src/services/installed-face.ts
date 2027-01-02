/**
 * The entry of an installed font in deck.json. Copies of its files join it
 * without an undo step, wherever the deck and its history hold it: undoing
 * the choice takes them along, and redoing it brings them back.
 */

import type { StoredFontFace } from '@openartifactsai/editor-kit';
import { LIMITS, type DeckFace, type DeckIndex, type InstalledFontCopy } from '@openartifactsai/slides-core';
import { useDeck } from '../state/deck.ts';

/** Rewrites the entry of an installed font in the deck and in every undo and redo step; false when it cannot be written. */
export function rewriteInstalledFace(family: string, change: (face: DeckFace) => DeckFace): boolean {
  const { index, undo, redo, readOnly, indexError, revision } = useDeck.getState();
  if (readOnly || indexError) return false;
  const faces = new Map<DeckFace, DeckFace>();
  const indexes = new Map<DeckIndex, DeckIndex>();
  const rewritten = (one: DeckIndex): DeckIndex => {
    const done = indexes.get(one);
    if (done) return done;
    const entry = Object.entries(one.faces).find(([, face]) => face.installed && face.family.toLowerCase() === family.toLowerCase());
    let next = one;
    if (entry) {
      const [key, face] = entry;
      if (!faces.has(face)) faces.set(face, change(face));
      next = { ...one, faces: { ...one.faces, [key]: faces.get(face)! } };
    }
    indexes.set(one, next);
    return next;
  };
  const steps = (list: typeof undo): typeof undo => list.map((step) => (step.index ? { ...step, index: { before: rewritten(step.index.before), after: rewritten(step.index.after) } } : step));
  useDeck.setState({ index: rewritten(index), undo: steps(undo), redo: steps(redo), revision: revision + 1 });
  return true;
}

/** An entry with `copies` in place of those of the same weight and slant. */
export function withCopies(face: DeckFace, copies: readonly InstalledFontCopy[]): DeckFace {
  const kept = (face.installed ?? []).filter((old) => !copies.some((copy) => copy.weight === old.weight && copy.style === old.style));
  return { ...face, installed: [...copies, ...kept].slice(0, LIMITS.installedCopies) };
}

/** One copy for each weight and slant: of several widths, the one with the plainest name. */
export function plainestCopies(stored: readonly StoredFontFace[]): InstalledFontCopy[] {
  const byLook = new Map<string, StoredFontFace>();
  for (const one of stored) {
    const look = `${one.weight} ${one.style}`;
    const held = byLook.get(look);
    if (!held || (one.local ?? '').length < (held.local ?? '').length) byLook.set(look, one);
  }
  return [...byLook.values()].map(({ src, weight, style, local }) => ({ src, weight, style, ...(local ? { local } : {}) }));
}

/** Puts copies back that a version written elsewhere lost. Returns what stops it. */
export function guardFontCopies(): () => void {
  const held = new Map<string, InstalledFontCopy[]>();
  const check = (): void => {
    const { index, readOnly } = useDeck.getState();
    for (const { family, installed } of Object.values(index.faces)) {
      if (!installed) continue;
      const key = family.toLowerCase();
      const before = held.get(key);
      if (installed.length) held.set(key, installed);
      else if (before && !readOnly) rewriteInstalledFace(family, (face) => (face.installed?.length ? face : { ...face, installed: before }));
    }
  };
  check();
  return useDeck.subscribe((state, previous) => {
    if (state.index.faces !== previous.index.faces) queueMicrotask(check);
  });
}

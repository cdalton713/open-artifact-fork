/** How far an import has come, for the notice above the slide and for whoever counts the slides still missing. */

import { create } from 'zustand';
import type { DeckIndex } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { slidesSoFar } from '../lib/arrival-words.ts';
import { plannedIds } from '../services/creation-plan.ts';

export type ImportStage =
  | { phase: 'reading' }
  | { phase: 'uploading'; done: number; total: number }
  | { phase: 'saving' };

/** What the import on this page is doing; null when none runs. */
export const useImportStage = create<{ stage: ImportStage | null }>()(() => ({ stage: null }));

/** True once an import writes to the deck. Reading the file changes nothing yet. */
export function addingSlides(stage: ImportStage | null): boolean {
  return stage !== null && stage.phase !== 'reading';
}

/** What tells how an import stands: the outline, the slides that have a file, and what this page is doing. */
export interface ImportFacts {
  index: Pick<DeckIndex, 'order' | 'importing'>;
  slides: Readonly<Record<string, unknown>>;
  stage: ImportStage | null;
}

/** An import saves its last slide last, so it stopped short while the deck lists that slide and has no file for it. */
export function importUnfinished({ index, slides }: Omit<ImportFacts, 'stage'>): boolean {
  const last = index.importing?.last;
  return last !== undefined && index.order.includes(last) && !Object.hasOwn(slides, last);
}

/** True while the slides still missing are an import's to add, not the agent's. */
export function importPending(facts: ImportFacts): boolean {
  return addingSlides(facts.stage) || importUnfinished(facts);
}

export interface ImportNotice {
  words: string;
  /** The button that takes the file again, or shows how the import is going. */
  button: boolean;
}

/** The notice of an import that is running or stopped short; null when there is neither. */
export function importNotice(facts: ImportFacts, agentBusy: boolean): ImportNotice | null {
  if (!importPending(facts)) return null;
  const { index, slides, stage } = facts;
  const adding = addingSlides(stage);
  if (!adding && !agentBusy) {
    return { words: uiText('This import didn\u2019t finish. Choose the same file to import the rest.'), button: true };
  }
  const total = new Set(index.order).size;
  const words = total === 0 ? uiText('Adding slides\u2026') : slidesSoFar(total - plannedIds(index.order, slides).length, total);
  return { words, button: adding };
}

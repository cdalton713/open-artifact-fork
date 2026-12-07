/**
 * The model picker's logic, without the DOM: the models a list and the suggested names
 * offer, as one list; what a search keeps and in which order; and whether a typed name may be used as it is (a list is
 * often behind, and a new model usually works before it is listed). Also the summary Settings → Models shows of an
 * agent app's command-line choice.
 */

import type { HarnessCliChoiceView, HarnessModelChoice, ModelCatalogEntry, ModelEffort, ModelTier } from '@openartifactsai/protocol';
import type { SettingsKey } from '../words.ts';
import type { Say } from './usage.ts';

/** A model name that may be typed (as the daemon checks it): no control characters, no leading `-` or space. */
export const TYPED_MODEL = /^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]{0,127}$/;

/** Whether a typed name may be used. */
export function typedModelOk(text: string): boolean {
  return TYPED_MODEL.test(text.trim());
}

/** The models of a list and the suggested names, each once: the suggestions first (an alias such as `sonnet`), then the list. */
export function pickerModels(listed: readonly ModelCatalogEntry[], known: readonly string[] = []): ModelCatalogEntry[] {
  const seen = new Set<string>();
  const out: ModelCatalogEntry[] = [];
  for (const entry of [...known.map((id) => ({ id })), ...listed]) {
    if (!entry.id || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

/** How well an entry matches every word of a search; 0: not at all. */
function score(entry: ModelCatalogEntry, words: readonly string[], whole: string): number {
  const id = entry.id.toLowerCase();
  const label = (entry.label ?? '').toLowerCase();
  if (!words.every((word) => id.includes(word) || label.includes(word))) return 0;
  if (id === whole || label === whole) return 4;
  if (id.startsWith(whole) || label.startsWith(whole)) return 3;
  if (id.includes(whole) || label.includes(whole)) return 2;
  return 1;
}

/** What a search keeps: each word in the id or the name, the closest first, else the list's own order. */
export function filterModels(models: readonly ModelCatalogEntry[], query: string): ModelCatalogEntry[] {
  const whole = query.trim().toLowerCase();
  if (!whole) return [...models];
  const words = whole.split(/\s+/);
  return models
    .map((entry, index) => ({ entry, index, score: score(entry, words, whole) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.entry);
}

/** One row of the picker. */
export type PickerRow =
  | { kind: 'default'; key: string }
  | { kind: 'typed'; key: string; id: string }
  | { kind: 'model'; key: string; id: string; label?: string };

/**
 * The rows for a search: the app's own default (when it may be chosen, and the search is empty), then the matches, the
 * closest first (so Enter picks the closest), then the typed name when it is no listed id and may be used: first when
 * nothing matches.
 */
export function pickerRows(models: readonly ModelCatalogEntry[], query: string, options: { allowDefault: boolean }): PickerRow[] {
  const typed = query.trim();
  const rows: PickerRow[] = [];
  if (options.allowDefault && !typed) rows.push({ kind: 'default', key: 'default' });
  for (const entry of filterModels(models, typed)) rows.push({ kind: 'model', key: `m:${entry.id}`, id: entry.id, ...(entry.label ? { label: entry.label } : {}) });
  if (typed && typedModelOk(typed) && !models.some((m) => m.id === typed)) rows.push({ kind: 'typed', key: `typed:${typed}`, id: typed });
  return rows;
}

/** The label of each effort level. */
export const EFFORT_LABELS: Readonly<Record<ModelEffort, SettingsKey>> = Object.freeze({
  low: 'effortLow',
  medium: 'effortMedium',
  high: 'effortHigh',
  xhigh: 'effortXhigh',
  max: 'effortMax',
});

/** The draft of an app's command-line choice, as the editor holds it (empty: not chosen). */
export interface HarnessChoiceDraft {
  default: string;
  quick: string;
  complex: string;
  effort: ModelEffort | '';
}

export function harnessDraftOf(choice: HarnessModelChoice): HarnessChoiceDraft {
  return { default: choice.models?.default ?? '', quick: choice.models?.quick ?? '', complex: choice.models?.complex ?? '', effort: choice.effort ?? '' };
}

/** The draft as `models.set`'s `harness.choice` (`{}` forgets the choice). */
export function harnessChoiceOf(draft: HarnessChoiceDraft): HarnessModelChoice {
  const models: NonNullable<HarnessModelChoice['models']> = {};
  for (const tier of ['default', 'quick', 'complex'] as const) if (draft[tier].trim()) models[tier] = draft[tier].trim();
  return { ...(Object.keys(models).length ? { models } : {}), ...(draft.effort ? { effort: draft.effort } : {}) };
}

/** The model that answers a tier now: the person's, the profile's, else the default's (empty: the app's own). */
export function tierModelOf(cli: Pick<HarnessCliChoiceView, 'defaults' | 'choice'>, tier: ModelTier): string {
  const chosen = cli.choice.models ?? {};
  return chosen[tier] || cli.defaults[tier] || (tier === 'default' ? '' : chosen.default || cli.defaults.default || '');
}

/** The one line Settings → Models and the AI models panel show of an app's command-line choice. */
export function harnessChoiceSummary(cli: Pick<HarnessCliChoiceView, 'model' | 'efforts' | 'defaults' | 'choice'>, say: Say): string {
  const parts: string[] = [];
  if (cli.model) {
    const model = tierModelOf(cli, 'default');
    parts.push(say('harnessModelLine', { model: model || say('harnessAppDefault') }));
  }
  if (cli.efforts.length) parts.push(say('harnessEffortLine', { effort: cli.choice.effort ? say(EFFORT_LABELS[cli.choice.effort]) : say('harnessAppDefault') }));
  return parts.join(' · ');
}

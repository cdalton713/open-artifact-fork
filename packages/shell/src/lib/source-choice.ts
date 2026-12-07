/**
 * The model and effort of a source, as the consent dialog (the selected source) and the AI models panel (the source in
 * use) offer them: what they start with (the source's own setting), which models and levels it offers, and the
 * `models.set` that keeps a change on the source (the dialog sends it when the person allows the page, "Don't allow"
 * changes nothing; the panel at once). A change is the source's, as in Settings → Models: the other pages that use it
 * get it too. No DOM.
 */

import {
  SAMPLE_EFFORTS,
  type HarnessCliChoiceView,
  type ModelCatalogEntry,
  type ModelEffort,
  type ModelProviderView,
  type ModelsListResponse,
  type ModelsSetRequest,
} from '@openartifactsai/protocol';
import { harnessChoiceOf, harnessDraftOf } from './model-picker.ts';
import { draftOfView, providerConfigOf } from './model-sources.ts';

/** A source whose model or effort can be chosen. */
export type SourceChoice =
  | { kind: 'harness'; provider: string; name: string; title: string; cli: HarnessCliChoiceView }
  | { kind: 'key'; provider: string; view: ModelProviderView };

/** The default model and the effort, as the dialog holds them (`''`: the source's own default). */
export interface ChoiceDraft {
  model: string;
  effort: ModelEffort | '';
}

/**
 * The selected source, when its model or effort can be chosen here: a key source, or an agent app whose command line
 * answers now and takes a model or an effort. An app answering through its adapter or MCP client uses its own session's
 * model: nothing to choose.
 */
export function sourceChoiceOf(provider: string | null, models: Pick<ModelsListResponse, 'providers' | 'harnesses'> | null): SourceChoice | null {
  if (!provider || !models) return null;
  if (provider.startsWith('harness:')) {
    const harness = models.harnesses?.find((h) => h.provider === provider);
    const cli = harness?.cli;
    if (!harness || !cli?.applies || (!cli.model && !cli.efforts.length)) return null;
    return { kind: 'harness', provider, name: provider.slice('harness:'.length), title: harness.title, cli };
  }
  const view = models.providers.find((p) => p.name === provider);
  return view ? { kind: 'key', provider, view } : null;
}

/** The source's name, as the notes say it. */
export function choiceSourceName(choice: SourceChoice): string {
  return choice.kind === 'harness' ? choice.title : choice.view.label || choice.view.name;
}

/** What the source has now. */
export function choiceStart(choice: SourceChoice): ChoiceDraft {
  if (choice.kind === 'harness') return { model: choice.cli.choice.models?.default ?? '', effort: choice.cli.choice.effort ?? '' };
  return { model: choice.view.models.default, effort: choice.view.effort ?? '' };
}

/** Whether a model is chosen here (a key source always names one; an app's command line when it takes one). */
export function choosesModel(choice: SourceChoice): boolean {
  return choice.kind === 'key' || choice.cli.model;
}

/** The levels it takes. */
export function choiceEfforts(choice: SourceChoice): readonly ModelEffort[] {
  return choice.kind === 'harness' ? choice.cli.efforts : SAMPLE_EFFORTS;
}

/** A key source's models to pick from: its tiers and the models a page may name, each once. */
export function keySourceModels(view: Pick<ModelProviderView, 'models' | 'allowModels'>): ModelCatalogEntry[] {
  const ids = [view.models.default, view.models.quick, view.models.complex, ...(view.allowModels ?? [])].filter((id): id is string => !!id);
  return [...new Set(ids)].map((id) => ({ id }));
}

/** The `models.set` that keeps the draft on the source, or `null` when nothing changed (or a key source's model is empty). */
export function choiceRequest(choice: SourceChoice, draft: ChoiceDraft): (ModelsSetRequest & { tabOnly?: boolean }) | null {
  const start = choiceStart(choice);
  if (draft.model.trim() === start.model && draft.effort === start.effort) return null;
  if (choice.kind === 'harness') {
    const current = harnessDraftOf(choice.cli.choice);
    return { harness: { name: choice.name, choice: harnessChoiceOf({ ...current, default: draft.model, effort: draft.effort }) } };
  }
  if (!draft.model.trim()) return null;
  const view = choice.view;
  const edited = draftOfView(view);
  const effort = draft.effort === 'low' || draft.effort === 'medium' || draft.effort === 'high' ? draft.effort : '';
  const config = providerConfigOf({ ...edited, models: { ...edited.models, default: draft.model.trim() }, effort }, view);
  // On a site, a source kept in this tab only stays there.
  return { name: view.name, provider: config, ...((view as { tabOnly?: boolean }).tabOnly ? { tabOnly: true } : {}) };
}

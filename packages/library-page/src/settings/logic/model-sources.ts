/**
 * The add-a-model-source form's logic, shared by the Shell's consent dialog and the settings view: the draft, what
 * changing its type fills in, what is wrong with it, and the `models.set` / `models.test` bodies it becomes. No DOM, so
 * it runs under `node --test`. A key typed into the form leaves only in those two bodies, to the daemon's own origin.
 */

import {
  DEFAULT_ANTHROPIC_MODELS,
  DEFAULT_MODEL_BASE_URLS,
  HARNESS_PROVIDER_PREFIX,
  MODEL_PROVIDER_KINDS,
  type ModelProviderConfig,
  type ModelProviderKind,
  type ModelProviderView,
  type ModelsSetRequest,
  type ModelsTestRequest,
  type SampleEffort,
  type ModelsListResponse,
  type TierModels,
} from '@openartifactsai/protocol';
import type { SettingsKey } from '../words.ts';

/** The form's fields as typed. */
export interface SourceDraft {
  kind: ModelProviderKind;
  /** The name shown in lists (its `models.json` key is {@link sourceKeyOf}). */
  name: string;
  baseUrl: string;
  /** The key as typed, or `${ENV_NAME}`; empty for a local model that needs none. */
  apiKey: string;
  models: { default: string; quick: string; complex: string };
  /** The effort a call that names none is given; absent or empty: the endpoint's own default. */
  effort?: SampleEffort | '';
}

/** The label of each type in the form's Type field. */
export const SOURCE_KIND_LABELS: Readonly<Record<ModelProviderKind, SettingsKey>> = Object.freeze({
  openai: 'sourceKindOpenai',
  anthropic: 'sourceKindAnthropic',
  gemini: 'sourceKindGemini',
});

/** Every type, in the order the form lists them. */
export const SOURCE_KINDS: readonly ModelProviderKind[] = MODEL_PROVIDER_KINDS;

/** The tier models a type starts with: Anthropic's three, none for the others (their endpoint lists them). */
function tierModelsOf(kind: ModelProviderKind): SourceDraft['models'] {
  if (kind === 'anthropic') return { default: DEFAULT_ANTHROPIC_MODELS.default, quick: DEFAULT_ANTHROPIC_MODELS.quick ?? '', complex: DEFAULT_ANTHROPIC_MODELS.complex ?? '' };
  return { default: '', quick: '', complex: '' };
}

/** A new draft of a type: its official endpoint, and Anthropic's tier models for an Anthropic-compatible one. */
export function emptyDraft(kind: ModelProviderKind = 'openai'): SourceDraft {
  return { kind, name: '', baseUrl: DEFAULT_MODEL_BASE_URLS[kind], apiKey: '', models: tierModelsOf(kind) };
}

const isDefaultEndpoint = (url: string): boolean => {
  const trimmed = url.trim().replace(/\/+$/, '');
  return !trimmed || SOURCE_KINDS.some((kind) => DEFAULT_MODEL_BASE_URLS[kind] === trimmed);
};

/**
 * The draft with another type: the endpoint becomes that type's official one (unless it was changed to an address of
 * the person's own, a proxy or a local server, which stays), and the tier models that came from the old type's
 * defaults become the new type's (Anthropic's three, or empty); models the person typed stay.
 */
export function withKind(draft: SourceDraft, kind: ModelProviderKind): SourceDraft {
  if (kind === draft.kind) return draft;
  const before = tierModelsOf(draft.kind);
  const after = tierModelsOf(kind);
  const tier = (name: keyof SourceDraft['models']): string => (draft.models[name].trim() === '' || draft.models[name] === before[name] ? after[name] : draft.models[name]);
  return {
    ...draft,
    kind,
    baseUrl: isDefaultEndpoint(draft.baseUrl) ? DEFAULT_MODEL_BASE_URLS[kind] : draft.baseUrl,
    models: { default: tier('default'), quick: tier('quick'), complex: tier('complex') },
  };
}

/** The longest `models.json` key the form makes. */
const MAX_KEY_LENGTH = 48;

/**
 * The `models.json` key (the source's {@link ProviderRef}) of a name: lower case, runs of anything but a-z and 0-9 as
 * one `-` (`Work OpenAI` → `work-openai`). A name with no such letters (all Chinese, say) gets the type's id.
 */
export function sourceKeyOf(name: string, kind: ModelProviderKind): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_KEY_LENGTH).replace(/-+$/, '');
  return slug || kind;
}

/**
 * The key a new source gets: {@link sourceKeyOf}, with `-2`, `-3`… added when that key is taken by another source
 * (only for a name without letters a-z, whose key is the type's id; a real name that is taken is refused instead).
 */
export function newSourceKey(draft: Pick<SourceDraft, 'name' | 'kind'>, taken: readonly string[]): string {
  const base = sourceKeyOf(draft.name, draft.kind);
  if (!taken.includes(base) || base !== draft.kind) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

/** A key written as `${ENV_NAME}`: read from that environment variable where the daemon runs. */
export const ENV_KEY_PATTERN = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** A key's last four characters as the form shows a saved key (`••••abcd`); never more of it. */
export function redactKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (ENV_KEY_PATTERN.test(trimmed)) return trimmed;
  return `••••${trimmed.length > 8 ? trimmed.slice(-4) : ''}`;
}

/** How a saved source's key shows: `${ENV_NAME}`, the last four characters, or nothing (none set). */
export function savedKeyText(view: Pick<ModelProviderView, 'hasKey' | 'keyHint' | 'keyEnv'>): string {
  if (view.keyEnv) return `\${${view.keyEnv.name}}`;
  if (view.keyHint) return `••••${view.keyHint.slice(-4)}`;
  return view.hasKey ? '••••' : '';
}

/** The saved source a form changes: its key stays, and so do the models a page may name. */
export type EditedSource = Pick<ModelProviderView, 'name' | 'allowModels'>;

/**
 * The draft of a saved source, to change it: what `models.list` shows of it. The key field starts empty, since the
 * Shell never has the key; left empty, the saved key stays ({@link providerConfigOf} leaves `apiKey` out).
 */
export function draftOfView(view: Pick<ModelProviderView, 'kind' | 'label' | 'name' | 'baseUrl' | 'models' | 'effort'>): SourceDraft {
  return {
    kind: view.kind,
    name: view.label || view.name,
    baseUrl: view.baseUrl || DEFAULT_MODEL_BASE_URLS[view.kind],
    apiKey: '',
    models: { default: view.models.default ?? '', quick: view.models.quick ?? '', complex: view.models.complex ?? '' },
    ...(view.effort ? { effort: view.effort } : {}),
  };
}

/**
 * What is wrong with a draft, the first problem only, or `null`. `taken` holds the keys of the sources there are; a
 * saved source being changed (`editing`) keeps its key, so its name may be any other.
 */
export function draftProblem(draft: SourceDraft, taken: readonly string[], editing?: EditedSource | null): SettingsKey | null {
  const name = draft.name.trim();
  if (!name) return 'sourceNameMissing';
  if (name.toLowerCase().startsWith(HARNESS_PROVIDER_PREFIX)) return 'sourceNameReserved';
  if (!editing && taken.includes(newSourceKey(draft, taken))) return 'sourceNameTaken';
  if (!isHttpAddress(draft.baseUrl)) return 'sourceEndpointBad';
  if (!draft.models.default.trim()) return 'sourceModelMissing';
  return null;
}

/**
 * Whether the saved key of the source being changed stays with the draft: only while its kind and the origin of its
 * endpoint are unchanged. Otherwise the key must be typed again (the daemon refuses to send it elsewhere).
 */
export function keyStays(draft: Pick<SourceDraft, 'kind' | 'baseUrl'>, initial: Pick<ModelProviderView, 'kind' | 'baseUrl'>): boolean {
  const origin = (url: string): string => {
    try {
      return new URL(url.trim()).origin;
    } catch {
      return '';
    }
  };
  return draft.kind === initial.kind && origin(draft.baseUrl) === origin(initial.baseUrl || DEFAULT_MODEL_BASE_URLS[initial.kind]);
}

/** An `http:` or `https:` address with a host. */
export function isHttpAddress(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.hostname;
  } catch {
    return false;
  }
}

/**
 * The draft as `models.json` keeps a source. Empty fields are left out (an empty optional tier answers with `default`;
 * an empty key keeps a changed source's saved key). A changed source keeps the models a page may name.
 */
export function providerConfigOf(draft: SourceDraft, editing?: EditedSource | null): ModelProviderConfig {
  const models: TierModels = { default: draft.models.default.trim() };
  const quick = draft.models.quick.trim();
  const complex = draft.models.complex.trim();
  if (quick) models.quick = quick;
  if (complex) models.complex = complex;
  const apiKey = draft.apiKey.trim();
  return {
    kind: draft.kind,
    label: draft.name.trim(),
    baseUrl: draft.baseUrl.trim().replace(/\/+$/, ''),
    ...(apiKey ? { apiKey } : {}),
    models,
    ...(draft.effort ? { effort: draft.effort } : {}),
    ...(editing?.allowModels?.length ? { allowModels: [...editing.allowModels] } : {}),
  };
}

/** `models.set`'s body: a new source under a new key, or a changed one (`editing`) under its own. */
export function saveRequestOf(draft: SourceDraft, taken: readonly string[], editing?: EditedSource | null): ModelsSetRequest {
  return { name: editing ? editing.name : newSourceKey(draft, taken), provider: providerConfigOf(draft, editing) };
}

/**
 * `models.test`'s body for the unsaved draft (Fetch models and Test connection: a default model may still be empty).
 * For a changed source it names the saved one too, so an empty key field tests with the saved key.
 */
export function testRequestOf(draft: SourceDraft, editing?: EditedSource | null): ModelsTestRequest {
  return editing ? { name: editing.name, provider: providerConfigOf(draft, editing) } : { provider: providerConfigOf(draft) };
}

/**
 * The options of a model picker once the endpoint listed its models: the list (sorted, no repeats), with what the
 * field holds kept at the top when the list does not have it.
 */
export function modelOptions(listed: readonly string[], current: string): string[] {
  const list = [...new Set(listed.filter((m) => typeof m === 'string' && m.trim()))].sort((a, b) => a.localeCompare(b));
  const value = current.trim();
  return value && !list.includes(value) ? [value, ...list] : list;
}

/** A source's host name, as the dialog shows it beside the name. */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).hostname;
  } catch {
    return '';
  }
}

/** A source saved by {@link saveSource}: its key, and how `models.list` shows it now (`null` when that read failed). */
export interface SavedSource {
  key: string;
  view: ModelProviderView | null;
}

/**
 * Saves a new source, or changes a saved one (`editing`), with `models.set`, then reads it back (`models.list`) for
 * what may be shown of it: never the key, its last four characters at most. Throws the daemon's refusal.
 */
export async function saveSource(
  api: { modelsList(): Promise<Pick<ModelsListResponse, 'providers'>>; modelsSet(request: ModelsSetRequest & { tabOnly?: boolean }): Promise<unknown> },
  draft: SourceDraft,
  taken: readonly string[],
  editing?: EditedSource | null,
  options: { tabOnly?: boolean } = {},
): Promise<SavedSource> {
  // On a site, "this tab only": the browser keeps the source in memory, never in its storage.
  const request = { ...saveRequestOf(draft, taken, editing), ...(options.tabOnly ? { tabOnly: true } : {}) };
  const key = request.name ?? sourceKeyOf(draft.name, draft.kind);
  await api.modelsSet(request);
  try {
    const list = await api.modelsList();
    return { key, view: list.providers.find((provider) => provider.name === key) ?? null };
  } catch {
    return { key, view: null };
  }
}

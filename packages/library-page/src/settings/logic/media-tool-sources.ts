/**
 * The add-a-source steps' third way, without the DOM: a tool of a connector (`tool: {server, name}` in `models.json`)
 * with a shipped mapping (`preset`) or the person's own (`map`, typed as JSON). The connectors and their tools come from
 * `media.tools`; the checks here are the protocol's own (`mediaToolResolve`), so Save and the daemon agree.
 */

import {
  hostServerName,
  MEDIA_KINDS,
  MEDIA_LIBRARY_ROUTES,
  mediaToolLentSlowKinds,
  mediaToolPreset,
  mediaToolPresetsFor,
  mediaToolResolve,
  type MediaKind,
  type MediaSourceConfig,
  type MediaSourceView,
  type MediaToolMap,
  type MediaToolPresetInfo,
  type MediaToolsResponse,
} from '@openartifactsai/protocol';
import type { SettingsApi } from '../../api.ts';
import type { SettingsKey } from '../words.ts';
import type { MediaDraft } from './media-sources.ts';

/** `media.tools`: the connectors and their tools (it starts the connectors to list them), and the shipped mappings. */
export const mediaToolsCall = (api: Pick<SettingsApi, 'call'>, server?: string): Promise<MediaToolsResponse> =>
  api.call<MediaToolsResponse>(MEDIA_LIBRARY_ROUTES.mediaTools, { body: server ? { server } : {} });

/** The kinds in {@link MEDIA_KINDS}' order. */
const ordered = (kinds: Iterable<string>): MediaKind[] => {
  const set = new Set(kinds);
  return MEDIA_KINDS.filter((kind) => set.has(kind));
};

/** The person's own mapping as typed: the object, or why it is not one. Empty: none. */
export function mediaToolMapOf(text: string | undefined): { map?: MediaToolMap; problem?: SettingsKey } {
  const typed = (text ?? '').trim();
  if (!typed) return {};
  try {
    const value = JSON.parse(typed) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { problem: 'mediaToolMappingBad' };
    return { map: value as MediaToolMap };
  } catch {
    return { problem: 'mediaToolMappingBad' };
  }
}

function mappedKinds(draft: Pick<MediaDraft, 'preset' | 'mapText'>): MediaKind[] {
  const shipped = draft.preset ? (mediaToolPreset(draft.preset)?.kinds ?? []) : [];
  const own = Object.keys(mediaToolMapOf(draft.mapText).map ?? {});
  return ordered([...shipped, ...own]);
}

/** Show all the checkboxes until the mapping names at least one kind. */
export function mediaToolKindsOf(draft: Pick<MediaDraft, 'preset' | 'mapText'>): MediaKind[] {
  const kinds = mappedKinds(draft);
  return kinds.length ? kinds : [...MEDIA_KINDS];
}

/** Keep only visible checks. Leave them alone while the person is still typing the JSON. */
function matchKinds(draft: MediaDraft): MediaDraft {
  const makes = mappedKinds(draft);
  if (!makes.length) return draft;
  const kept = draft.kinds.filter((kind) => makes.includes(kind));
  return { ...draft, kinds: kept.length ? kept : makes };
}

export function withMediaToolMap(draft: MediaDraft, mapText: string): MediaDraft {
  return matchKinds({ ...draft, mapText });
}

/** A shipped mapping as the steps list it: its label, then the kinds it makes in their words (`ElevenLabs (MCP) · Music`). */
export function mediaToolPresetLabel(preset: Pick<MediaToolPresetInfo, 'label' | 'kinds'>, word: (kind: MediaKind) => string): string {
  const kinds = ordered(preset.kinds);
  return kinds.length ? `${preset.label} · ${kinds.map(word).join(', ')}` : preset.label;
}

/** The draft as a tool of a connector: nothing chosen yet, no key (the connector keeps its own), no address. */
export function withMediaTool(draft: MediaDraft): MediaDraft {
  return { ...draft, origin: 'tool', keyMode: 'none', keyEnv: '', apiKey: '', baseUrl: '', models: {}, voice: '', server: '', tool: '', preset: '', mapText: '' };
}

/**
 * The draft with a server and a tool chosen: the shipped mapping for a tool of that name when there is one (the one
 * that makes a kind already checked first), its kinds those checked that it makes (else all it makes).
 */
export function withMediaToolChoice(draft: MediaDraft, server: string, tool: string): MediaDraft {
  const presets = tool ? mediaToolPresetsFor(tool) : [];
  const preset = presets.find((p) => p.kinds.some((k) => draft.kinds.includes(k as MediaKind))) ?? presets[0];
  return matchKinds({ ...draft, origin: 'tool', server, tool, preset: preset?.name ?? '', mapText: preset ? '' : (draft.mapText ?? ''), models: {}, voice: '' });
}

/** The draft with another mapping: a shipped one's name, or `''` (the person's own, typed as JSON). */
export function withMediaToolPreset(draft: MediaDraft, preset: string): MediaDraft {
  const shipped = preset ? mediaToolPreset(preset) : undefined;
  return matchKinds(shipped ? { ...draft, preset: shipped.name, mapText: '' } : { ...draft, preset: '' });
}

/** A saved tool source as a draft, to change it: its own mapping shown as JSON. */
export function mediaToolDraftOfView(view: MediaSourceView): MediaDraft {
  const models: Partial<Record<MediaKind, string>> = {};
  for (const kind of view.kinds) if (typeof view[kind]?.model === 'string') models[kind] = view[kind]!.model!;
  return {
    origin: 'tool',
    provider: '',
    command: '',
    kinds: ordered(view.kinds),
    name: view.name,
    keyMode: 'none',
    keyEnv: '',
    apiKey: '',
    baseUrl: '',
    models,
    voice: typeof view.speech?.voice === 'string' ? view.speech.voice : '',
    makeDefault: false,
    server: view.tool?.server ?? '',
    tool: view.tool?.name ?? '',
    preset: view.preset ?? '',
    mapText: view.map ? JSON.stringify(view.map, null, 2) : '',
  };
}

/** The draft still binds the saved source's tool, so what was saved for it (its models, a voice) applies. */
export const mediaToolSameOrigin = (draft: Pick<MediaDraft, 'origin' | 'server' | 'tool'>, editing: Pick<MediaSourceView, 'tool'>): boolean =>
  draft.origin === 'tool' && !!editing.tool && editing.tool.server === draft.server && editing.tool.name === draft.tool;

/** What a new tool source is named after: its shipped mapping, else its tool. */
export const mediaToolBaseName = (draft: Pick<MediaDraft, 'tool' | 'preset'>): string =>
  (draft.preset || draft.tool || 'my-tool').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 48) || 'my-tool';

/** What lists call a tool source with no label of its own: its shipped mapping's name, else the source's. */
export function mediaToolDefaultLabel(view: Pick<MediaSourceView, 'name' | 'preset'>): string {
  return (view.preset ? mediaToolPreset(view.preset)?.label : undefined) ?? view.name;
}

/** The source's tool fields as `models.json` takes them. */
export function mediaToolFields(draft: MediaDraft): Pick<MediaSourceConfig, 'tool' | 'preset' | 'map'> {
  const { map } = mediaToolMapOf(draft.mapText);
  return { tool: { server: (draft.server ?? '').trim(), name: (draft.tool ?? '').trim() }, ...(draft.preset ? { preset: draft.preset } : {}), ...(map ? { map } : {}) };
}

/** What the first step lacks for a tool: the server and the tool, a mapping, and one that maps every kind checked. */
export function mediaToolStepProblem(draft: MediaDraft): SettingsKey | null {
  if (!draft.server?.trim() || !draft.tool?.trim()) return 'mediaToolMissing';
  const own = mediaToolMapOf(draft.mapText);
  if (own.problem) return own.problem;
  if (!draft.preset && !own.map) return 'mediaToolMappingMissing';
  if (!draft.kinds.length) return null;
  const resolved = mediaToolResolve({ kinds: draft.kinds, ...mediaToolFields(draft) });
  return 'problem' in resolved ? 'mediaToolMappingBad' : null;
}

/**
 * The kinds a server an agent app lends may not finish in one call (the app waits 2 minutes): a piece of music or a
 * video its mapping makes in one call. None for a connector of `connectors.json`, or a mapping that waits on the job.
 */
export function mediaToolLentSlowKindsOf(draft: MediaDraft): MediaKind[] {
  if (!draft.server || hostServerName(draft.server.trim()) === null || !draft.tool?.trim() || !draft.kinds.length) return [];
  if (mediaToolMapOf(draft.mapText).problem) return [];
  const resolved = mediaToolResolve({ kinds: draft.kinds, ...mediaToolFields(draft) });
  return 'problem' in resolved ? [] : mediaToolLentSlowKinds(draft.kinds, resolved.map);
}

/** Why the mapping does not fit, in the protocol's words (shown under the mapping), or ''. */
export function mediaToolMappingText(draft: MediaDraft): string {
  if (!draft.server?.trim() || !draft.tool?.trim() || !draft.kinds.length) return '';
  const own = mediaToolMapOf(draft.mapText);
  if (own.problem || (!draft.preset && !own.map)) return '';
  const resolved = mediaToolResolve({ kinds: draft.kinds, ...mediaToolFields(draft) });
  return 'problem' in resolved ? resolved.problem : '';
}

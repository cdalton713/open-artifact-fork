/**
 * New sessions in DSH: the person picks DSH for an artifact no session owns, on the artifact's page, and DSH starts a
 * session whose first message is what they asked for (`session.start`). They pick its model and reasoning effort from
 * DSH's own catalog first (`session.models`).
 *
 * The session is started the way the app starts one for the person: `sessionController.create`, `selectModel`, then
 * `prompt`, which makes the message the person's own (not a notice, as a wake is). It joins a workspace so it shows in
 * the app's navigation: the one whose folder holds the artifact, else the first the app lists.
 */
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import type { SessionModelChoice, SessionModelsResult } from '@openartifactsai/protocol';
import type { DshModelCatalog, DshModelSelection, DshSessionController, DshWorkspace } from './dsh.ts';

/** The id a model goes by in `session.models` and comes back with in `session.start`: its provider route and its name. */
export const modelId = (selection: Pick<DshModelSelection, 'provider' | 'model'>): string => `${selection.provider}/${selection.model}`;

/** DSH's catalog as `session.models` lists it: every model under its provider's name, with the efforts it offers. */
export function sessionModelsOf(catalog: DshModelCatalog | null | undefined): SessionModelsResult {
  const models: SessionModelChoice[] = [];
  for (const group of catalog?.groups ?? []) {
    for (const model of group.models ?? []) {
      const efforts = (model.reasoning?.efforts ?? []).map((effort) => ({ id: effort.id, label: effort.name || effort.id }));
      const fallback = model.reasoning?.defaultEffort;
      models.push({
        id: modelId({ provider: group.id, model: model.id }),
        label: model.name || model.id,
        group: group.name || group.id,
        ...(efforts.length ? { efforts } : {}),
        ...(fallback && efforts.some((effort) => effort.id === fallback) ? { defaultEffort: fallback } : {}),
      });
    }
  }
  const usual = catalog?.default;
  const listed = usual ? models.find((model) => model.id === modelId(usual)) : undefined;
  if (!listed) return { models };
  const effort = usual?.reasoningEffort;
  return { models, default: { model: listed.id, ...(effort && listed.efforts?.some((e) => e.id === effort) ? { effort } : {}) } };
}

/**
 * The model a `session.models` id names, with the effort when that model offers it; undefined for an id the catalog
 * does not list now. Looked up in the catalog rather than taken apart: a provider or a model may have a `/` in its name.
 */
export function selectionOf(catalog: DshModelCatalog | null | undefined, id: string, effort?: string): DshModelSelection | undefined {
  for (const group of catalog?.groups ?? []) {
    for (const model of group.models ?? []) {
      if (modelId({ provider: group.id, model: model.id }) !== id) continue;
      const offered = !!effort && (model.reasoning?.efforts ?? []).some((e) => e.id === effort);
      return { provider: group.id, model: model.id, ...(offered ? { reasoningEffort: effort } : {}) };
    }
  }
  return undefined;
}

/** Whether `folder` is `root` or inside it. */
const holds = (root: string, folder: string): boolean => {
  const rest = relative(root, folder);
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
};

/**
 * The workspace a session started for an artifact joins: the one whose folder holds the artifact (the innermost of
 * them), else the first the app lists; none when the app has none.
 */
export function workspaceFor(workspaces: readonly DshWorkspace[], root: string): DshWorkspace | undefined {
  const around = workspaces.filter((w) => !!w?.id && !!w.path && !!root && holds(w.path, root)).sort((a, b) => b.path.length - a.path.length);
  return around[0] ?? workspaces.find((w) => !!w?.id);
}

/** Whether this DSH can start a session and send it its first message. */
export const startsSessions = (controller: DshSessionController | undefined): controller is DshSessionController & Required<Pick<DshSessionController, 'create' | 'prompt'>> =>
  typeof controller?.create === 'function' && typeof controller.prompt === 'function';

/** What {@link startSession} is asked for. */
export interface StartRequest {
  /** The session's first message. */
  text: string;
  /** The artifact's folder. */
  root: string;
  /** A `session.models` id, and one of that model's efforts. */
  model?: string;
  effort?: string;
}

/** What {@link startSession} works with. */
export interface StartHost {
  controller: DshSessionController & Required<Pick<DshSessionController, 'create' | 'prompt'>>;
  /** The app's workspaces, in its order. */
  workspaces: readonly DshWorkspace[];
  /** The folder a session works in when the app has no workspace (the plugin's `workspace` setting). */
  cwd?: string;
}

/**
 * Starts a session and sends it `text`; its id. Throws when the model is not one DSH lists now (before anything is
 * started), when DSH refuses the model, or when the session cannot be started or does not take the message.
 */
export async function startSession(host: StartHost, request: StartRequest): Promise<string> {
  const { controller } = host;
  let selection: DshModelSelection | undefined;
  if (request.model) {
    if (typeof controller.selectModel !== 'function' || typeof controller.modelCatalog !== 'function') throw new Error('This DSH cannot pick a session\'s model.');
    const catalog = await controller.modelCatalog();
    selection = selectionOf(catalog, request.model, request.effort);
    if (!selection) throw new Error(`DSH does not list the model ${request.model} now.`);
    if (request.effort && !selection.reasoningEffort) throw new Error(`The model ${request.model} does not offer the reasoning effort ${request.effort}.`);
    // Already what a new session runs on: nothing to select.
    const usual = catalog.default;
    if (usual && modelId(usual) === request.model && (usual.reasoningEffort ?? '') === (selection.reasoningEffort ?? '')) selection = undefined;
  }
  const workspace = workspaceFor(host.workspaces, request.root);
  const { sessionId } = await controller.create(workspace ? { workspaceId: workspace.id } : host.cwd ? { cwd: host.cwd } : {});
  if (!sessionId) throw new Error('DSH started no session.');
  if (selection) await controller.selectModel!({ sessionId, ...selection });
  await controller.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: request.text }] }, new AbortController().signal);
  return sessionId;
}

/**
 * Who a template's start form hands the new artifact to: what its picker lists ({@link startTargets}), which one it
 * opens on ({@link pickTarget}), what it remembers of the person's choice, and what the host is told ({@link startTo}).
 * Pure: no DOM; what is remembered goes through the storage it is given.
 *
 * Four kinds, by how much is left for the person to do: a session that is open already and an app that starts one both
 * take the work at once; an app opened with the message filled in waits for Return there; and copy is for any other
 * app. An open session is never picked for the person: it may be in the middle of something else.
 *
 * And one that is never in the list: `here`, on a page shown in a conversation (a side panel). The person is talking to
 * that agent already, so there is nothing to pick.
 */
import type { HandOverChoices, ModelPick } from './hand-over.ts';

export type StartTarget =
  | { kind: 'session'; id: string; key: string; label: string; app: string; name: string; running: boolean; seenAt?: string }
  | { kind: 'app'; id: string; adapter: string; harness: string; label: string; models: boolean }
  | { kind: 'link'; id: string; adapter: string; harness: string; label: string; pluginMissing?: true }
  | { kind: 'copy'; id: 'copy' }
  | { kind: 'here'; id: 'here' };

export interface StartTargetGroup {
  kind: Exclude<StartTarget['kind'], 'here'>;
  targets: StartTarget[];
}

const COPY: StartTarget = { kind: 'copy', id: 'copy' };
/** The conversation the page is shown in. */
export const HERE: StartTarget = { kind: 'here', id: 'here' };

/** The picker's groups, in its order; the ones with nothing in them are left out. Copy is always there. */
export function startTargets(choices: HandOverChoices | null): StartTargetGroup[] {
  const sessions = [...(choices?.sessions ?? []), ...(choices?.recent ?? [])];
  const groups: StartTargetGroup[] = [
    {
      kind: 'session',
      targets: sessions.map((s) => ({ kind: 'session', id: `session:${s.key}`, key: s.key, label: s.label, app: s.app, name: s.name, running: s.running, ...(s.seenAt ? { seenAt: s.seenAt } : {}) })),
    },
    { kind: 'app', targets: (choices?.apps ?? []).map((a) => ({ kind: 'app', id: `app:${a.harness}`, adapter: a.adapter, harness: a.harness, label: a.label, models: a.models })) },
    { kind: 'link', targets: (choices?.links ?? []).map((a) => ({ kind: 'link', id: a.adapter, adapter: a.adapter, harness: a.harness, label: a.label, ...(a.pluginMissing ? { pluginMissing: true as const } : {}) })) },
    { kind: 'copy', targets: [COPY] },
  ];
  return groups.filter((group) => group.targets.length > 0);
}

/**
 * The target the picker is on. `chosen` (a target's id): the one picked in this form, and null once it is no longer
 * offered: the person picks again, nothing else takes its place. `''`: none picked yet, so the one used last
 * (`remembered`) while it is offered, else the first app that starts by itself, else the first to open that has the
 * plugin, else copy.
 */
export function pickTarget(groups: readonly StartTargetGroup[], chosen: string, remembered: string | null): StartTarget | null {
  const all = groups.flatMap((group) => group.targets);
  if (chosen) return all.find((target) => target.id === chosen) ?? null;
  const offered = all.filter((target) => target.kind !== 'session');
  return offered.find((target) => target.id === remembered) ?? offered.find((target) => target.kind !== 'link' || !target.pluginMissing) ?? null;
}

const TARGET_KEY = 'open-artifacts.start-target';

type Kept = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** The target used last, by its id; null when there is none, or nothing can be read. */
export function readTarget(storage: Kept): string | null {
  try {
    return storage?.getItem(TARGET_KEY) || null;
  } catch {
    return null;
  }
}

/** Keeps the target used, for the next form to open on. A session is not kept (the next template is another piece of work), nor is `here`, which nobody picked. */
export function saveTarget(storage: Kept, target: StartTarget): void {
  if (target.kind === 'session' || target.kind === 'here') return;
  try {
    storage?.setItem(TARGET_KEY, target.id);
  } catch {
    // No storage: the choice lasts this form.
  }
}

/** Who the host hands the artifact to once it is made ({@link PageHost.create}). */
export type StartTo =
  | { kind: 'session'; key: string; label: string }
  | { kind: 'app'; adapter: string; label: string; model?: string; effort?: string }
  | { kind: 'link'; adapter: string; label: string }
  | { kind: 'copy' }
  | { kind: 'here' };

/** {@link StartTo} of a target; `on`: the model and effort picked for a new session (none: the app's own default). */
export function startTo(target: StartTarget, on?: ModelPick | null): StartTo {
  switch (target.kind) {
    case 'session':
      return { kind: 'session', key: target.key, label: target.label };
    case 'app':
      return { kind: 'app', adapter: target.adapter, label: target.label, ...(on?.model ? { model: on.model, ...(on.effort ? { effort: on.effort } : {}) } : {}) };
    case 'link':
      return { kind: 'link', adapter: target.adapter, label: target.label };
    default:
      return { kind: target.kind };
  }
}

/** What the person picked in a start form, kept while its template installs: the target's id, and the model for each app picked one for. */
export interface StartChoice {
  target: string;
  models: Record<string, ModelPick>;
  /** Not picked now: the target this template was handed to last. The form opens on it while it is offered, as on the one used last. */
  again?: true;
}

/**
 * Who an artifact no session owns can be handed to, and on what model: what the pickers on the artifact's page and on
 * the home page's start form are made from (`GET harnesses`, `harnesses.models`). Pure: no DOM, no store.
 */

import type { HarnessesResponse, SessionModelChoice, SessionModelsResult } from '@openartifactsai/protocol';

/** A session the person can hand an artifact no session owns to (the Ask pane). */
export interface AssignableSession {
  /** Its key, for `artifacts.assign`. */
  key: string;
  /** Its app's name and the session's title (or id). */
  label: string;
  /** The two parts of `label`: its app's name, and what tells it from the app's other sessions. */
  app: string;
  name: string;
  /** What its app calls its agent, when the daemon says. */
  agentName?: string;
  running: boolean;
  /**
   * When the daemon last heard from it: only for one that is not online and is woken to take the artifact. One that
   * waits for messages (`waiting`) is there now, and has none.
   */
  seenAt?: string;
}

/**
 * The sessions seen lately that are not online but that the daemon can wake (`recent`): the app's name, then the
 * session's title, else the folder it works in, else the start of its id. In the daemon's order: the latest first.
 */
export function recentSessions(info: Pick<HarnessesResponse, 'harnesses' | 'recent'> | null | undefined): AssignableSession[] {
  if (!info?.recent) return [];
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  return info.recent
    .filter((s) => !!s?.key && !!s.session && !!s.harness)
    .map((s) => {
      const folder = (s.workspace ?? '').split(/[\\/]/).filter(Boolean).pop();
      const app = s.harnessTitle || titles.get(s.harness) || s.harness;
      const name = s.title || folder || s.session.slice(0, 8);
      return { key: s.key, label: `${app} · ${name}`, app, name, ...(s.agentName ? { agentName: s.agentName } : {}), running: !!s.running, ...(s.waiting || s.running ? {} : { seenAt: s.seenAt }) };
    });
}

/**
 * The sessions online now (`live`) that an artifact can be handed to, the busy ones first, then by name. A session
 * without an id (one known by its folder only) is not one to pick.
 */
export function assignableSessions(info: Pick<HarnessesResponse, 'harnesses' | 'sessions'> | null | undefined): AssignableSession[] {
  if (!info) return [];
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  const agents = new Map(info.harnesses.map((h) => [h.name, h.agentName]));
  return info.sessions
    .filter((s) => s.live && !!s.session && !!s.key)
    .map((s) => {
      const app = titles.get(s.harness) ?? s.harness;
      const name = s.title || s.session || s.key;
      const agentName = agents.get(s.harness);
      return { key: s.key, label: `${app} · ${name}`, app, name, ...(agentName ? { agentName } : {}), running: s.status === 'running' };
    })
    .sort((a, b) => Number(b.running) - Number(a.running) || a.label.localeCompare(b.label));
}

/**
 * An app that can start a new session for an artifact: a connected one whose adapter said `caps.sessions.start`, or
 * one the daemon starts itself (`starters`).
 */
export interface StartableApp {
  /** Its adapter connection, or its `starters[].id`: what `artifacts.start` takes as `adapter`. */
  adapter: string;
  /** The app's harness name: what the person's last model choice there is kept under. */
  harness: string;
  /** The app's name. */
  label: string;
  /** What it calls its agent, when the daemon says. */
  agentName?: string;
  /** It lists the models a new session can run on (`caps.sessions.models`): the person picks one, and its effort. */
  models: boolean;
}

/** An app that is opened with the message filled in, for the person to send there (`link:<harness>:<link>`). */
export interface OpenableApp {
  /** Its `starters[].id`: what `artifacts.start` takes as `adapter`. */
  adapter: string;
  harness: string;
  label: string;
  agentName?: string;
  /** The app was found without Open Artifacts: the person adds it there first. Never picked for them. */
  pluginMissing?: true;
}

/**
 * Who an artifact no session owns can be handed to now: the sessions online, the connected apps that can start a new
 * session for it, the apps that can be opened with the message filled in (`links`), the sessions seen lately that the daemon can wake (`recent`), and the names of the connected agent
 * apps that offer none of these (one with a session online or a way to start one is not among them): the person
 * starts a session there and pastes the prompt.
 */
export interface HandOverChoices {
  sessions: AssignableSession[];
  apps: StartableApp[];
  links: OpenableApp[];
  recent: AssignableSession[];
  idle: string[];
}

/**
 * {@link HandOverChoices} from what the daemon lists (`GET harnesses`). An app with two windows connected shows once.
 * `opens`: an app opened on the daemon's computer comes up in front of the person ({@link opensAppsHere}).
 */
export function handOverChoices(info: Pick<HarnessesResponse, 'harnesses' | 'adapters' | 'sessions' | 'starters' | 'recent'> | null | undefined, opens = true): HandOverChoices {
  const sessions = assignableSessions(info);
  if (!info) return { sessions, apps: [], links: [], recent: [], idle: [] };
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  const online = new Set(info.sessions.filter((s) => s.live && !!s.session && !!s.key).map((s) => s.harness));
  const apps: StartableApp[] = [];
  const links: OpenableApp[] = [];
  const idle: string[] = [];
  const seen = new Set<string>();
  for (const adapter of info.adapters ?? []) {
    if (!adapter?.id || !adapter.harness || seen.has(adapter.harness)) continue;
    const starts = adapter.caps?.sessions?.start === true && !adapter.polling;
    // An agent app says how its agent reaches the tools; a host that only shows pages (a viewer app) says none.
    if (!starts && (adapter.caps?.tools === undefined || online.has(adapter.harness))) continue;
    seen.add(adapter.harness);
    const label = titles.get(adapter.harness) ?? adapter.harness;
    const agentName = info.harnesses.find((h) => h.name === adapter.harness)?.agentName;
    if (starts) apps.push({ adapter: adapter.id, harness: adapter.harness, label, ...(agentName ? { agentName } : {}), models: adapter.caps?.sessions?.models === true });
    else idle.push(label);
  }
  // Apps the daemon starts a session of itself (their own command line): offered like the others, once per app, and
  // an app offered this way is not also named as one to paste the prompt into.
  for (const starter of info.starters ?? []) {
    if (!starter?.id || !starter.harness) continue;
    // One app can have several (its desktop app, its terminal): each is a choice of its own.
    const link = starter.mode === 'link';
    if (link ? !opens || links.some((app) => app.adapter === starter.id) : apps.some((app) => app.harness === starter.harness)) continue;
    const label = starter.title || titles.get(starter.harness) || starter.harness;
    const agent = starter.agentName ? { agentName: starter.agentName } : {};
    if (link) links.push({ adapter: starter.id, harness: starter.harness, label, ...agent, ...(starter.pluginMissing ? { pluginMissing: true as const } : {}) });
    else apps.push({ adapter: starter.id, harness: starter.harness, label, ...agent, models: starter.models === true });
    const named = idle.indexOf(titles.get(starter.harness) ?? starter.harness);
    if (named >= 0) idle.splice(named, 1);
  }
  const byName = (a: string, b: string): number => a.localeCompare(b);
  // An app that starts a session by itself is not also one to open and send in.
  return { sessions, apps: apps.sort((a, b) => byName(a.label, b.label)), links: links.filter((link) => !apps.some((app) => app.harness === link.harness)), recent: recentSessions(info), idle: idle.sort(byName) };
}

/** The value of a hand-over choice in the picker: a session's key, or an app that starts a new session. */
export const handOverValue = (choice: { session: string } | { adapter: string }): string => ('session' in choice ? `session:${choice.session}` : `app:${choice.adapter}`);

/**
 * Default to the first session online, then the first app that starts one, then the first app to open with the message
 * filled in, then the session seen last; an app without the plugin only when there is nobody else. Never substitute
 * another recipient for an explicit choice that is no longer offered.
 */
export function handOverPick(choices: HandOverChoices, chosen: string): string {
  const values = [
    ...choices.sessions.map((s) => handOverValue({ session: s.key })),
    ...choices.apps.map((a) => handOverValue({ adapter: a.adapter })),
    ...choices.links.filter((a) => !a.pluginMissing).map((a) => handOverValue({ adapter: a.adapter })),
    ...choices.recent.map((s) => handOverValue({ session: s.key })),
    ...choices.links.filter((a) => a.pluginMissing).map((a) => handOverValue({ adapter: a.adapter })),
  ];
  if (!chosen) return values[0] ?? '';
  return values.includes(chosen) ? chosen : '';
}

/** There is someone to hand it to: a session online, an app to start or open one in, or a session the daemon can wake. */
export const offersHandOver = (choices: HandOverChoices | null): choices is HandOverChoices => !!choices && choices.sessions.length + choices.apps.length + choices.links.length + choices.recent.length > 0;

/**
 * Whether an app opened on the daemon's computer comes up in front of the person: not when their browser says it runs
 * on another system (behind a forward from another computer the address says the same, so this is all a page can
 * tell). A daemon that does not say what it runs on is taken at its word.
 */
export const opensAppsHere = (computer: string | null | undefined, browser: string | null): boolean => !computer || browser === null || computer === browser;

/** The model a new session runs on and its reasoning effort, as the picker holds them (`''`: none to say). */
export interface ModelPick {
  model: string;
  effort: string;
}

/**
 * Whether the picker offers "the app's default" beside the listed models: the app lists models and names none of them
 * as its default, so only the app knows what a session starts on when no model is sent.
 */
export const offersAppDefault = (list: SessionModelsResult | null | undefined): boolean => !!list?.models.length && !list.default?.model;

/**
 * The model and effort the picker holds for a new session, from what the app lists. The model: `chosen` while the app
 * still lists it, else the app's default; an app that names no default starts on its own (no model is sent, see
 * {@link offersAppDefault}), and one whose default is not in its list on the first listed. The effort: `chosen` while
 * that model offers it, else the app's default effort when the model is its default model, else the model's own
 * default, else its first; none for a model that offers none. Nothing listed: nothing to say, and the session starts
 * on the app's default.
 */
export function modelPick(list: SessionModelsResult | null | undefined, chosen: Partial<ModelPick> = {}): ModelPick {
  const models = list?.models ?? [];
  const model = models.find((m) => m.id === chosen.model) ?? models.find((m) => m.id === list?.default?.model) ?? (offersAppDefault(list) ? undefined : models[0]);
  if (!model) return { model: '', effort: '' };
  const offers = (id: string | undefined): id is string => !!id && (model.efforts ?? []).some((e) => e.id === id);
  const effort = [chosen.model === model.id ? chosen.effort : undefined, list?.default?.model === model.id ? list.default.effort : undefined, model.defaultEffort, model.efforts?.[0]?.id].find(offers);
  return { model: model.id, effort: effort ?? '' };
}

/** The listed models under their headings, in the order listed; one group without a heading when none has one. */
export function modelGroups(list: SessionModelsResult | null | undefined): Array<{ group: string; models: SessionModelChoice[] }> {
  const groups: Array<{ group: string; models: SessionModelChoice[] }> = [];
  for (const model of list?.models ?? []) {
    const name = model.group ?? '';
    const group = groups.find((g) => g.group === name);
    if (group) group.models.push(model);
    else groups.push({ group: name, models: [model] });
  }
  return groups;
}

/** Where the model and effort the person last started a session with are kept, per app (`localStorage`, JSON). */
export const START_MODEL_KEY = 'open-artifacts-start-model';

type Kept = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** The model and effort the person last started a session with in each app, by harness name. */
export function lastModels(storage: Kept): Record<string, Partial<ModelPick>> {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(START_MODEL_KEY) ?? '{}');
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, Partial<ModelPick>>) : {};
  } catch {
    return {};
  }
}

/** Keeps the person's choice for the app's next new session. */
export function keepLastModel(storage: Kept, harness: string, pick: ModelPick): void {
  try {
    storage?.setItem(START_MODEL_KEY, JSON.stringify({ ...lastModels(storage), [harness]: pick }));
  } catch {
    // No storage: the choice lasts this page.
  }
}

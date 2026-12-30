/**
 * What the Export page's "Send to" does: the daemon's `send.*` routes and events, with their answers written to the
 * store (`send`) by the steps of `send.ts`. The daemon's own Shell only (`maySend`). Setting a target up is Settings'.
 */

import type { SendError, SendRun } from '@openartifactsai/protocol';
import { sendSignInRefusal, sendTargetTitle, sendText } from '@openartifactsai/library-page/settings';
import { toast } from '@openartifactsai/ui';
import { ApiError, api } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { openExternal } from './bridge.ts';
import { docTabs, draftRisk, openPage, openWords, editForm, formProblem, leavePage, maySend, partOf, requestOf, resultLink, sendErrorOf, tabOfHash, targetOf, uploadProblem, webAddress, withEntry, withFacts, withoutError, withRun, type SendState } from './send.ts';
import { isExportPage, useShell } from './store.ts';

/** How often a send that runs is asked about, ms: its events may be lost (the stream broke, the computer slept). */
const POLL_MS = 4000;

const send = (): SendState => useShell.getState().send;
const update = (step: (state: SendState) => SendState): void => useShell.getState().updateSend(step);
const setError = (name: string, error: SendError): void => update((state) => ({ ...state, errors: withEntry(state.errors, name, error) }));
const setBusy = (name: string, busy: SendState['busy'][string] | undefined): void => update((state) => ({ ...state, busy: withEntry(state.busy, name, busy) }));

/** The artifact's id where it may be sent from, else `null`. */
function sendable(): string | null {
  const { boot, report } = useShell.getState();
  return boot && maySend(boot, report) ? boot.id : null;
}

/** A refusal as a failure; a daemon that did not answer, in the person's words. */
const failureOf = (error: unknown): SendError => {
  const failure = sendErrorOf(error);
  return error instanceof ApiError && error.status === 0 ? { ...failure, message: t('sendOutNoAnswer') } : failure;
};

/** The latest read of each part: an older answer that comes late is dropped. */
const reads = new Map<string, number>();
let readGen = 0;

/** Reads `send.facts` for one part and puts it in the store; throws what the daemon refused with. */
async function readPart(id: string, asked: string, changed = false): Promise<void> {
  const gen = ++readGen;
  reads.set(asked, gen);
  const answer = await api.sendFacts(id, asked || undefined);
  if (reads.get(asked) !== gen || useShell.getState().boot?.id !== id) return;
  update((state) => withFacts(state, asked, answer, { changed }));
  for (const run of Object.values(send().runs)) if (run.state === 'running') void followRun(run);
}

/**
 * Reads where this artifact can be sent and what the forms show of it: for the tab the doc shows, and for the form of
 * the open page (or of the target `form`). A type that cannot be sent, or a daemon that does not know how, has no "Send to".
 */
export async function loadSend(options: { changed?: boolean; form?: string } = {}): Promise<void> {
  const id = sendable();
  if (!id) return;
  const tab = tabOfHash(location.hash);
  const knows = (name: string): boolean => docTabs(send()).some((entry) => entry.id === name);
  const select = (part: string): void => update((state) => ({ ...state, tab: partOf({ tabs: docTabs(state) }, part) }));
  try {
    // A tab is asked for by name once the doc is known to have it: the address may name one that is gone, or the only one.
    const first = knows(tab) ? tab : '';
    try {
      await readPart(id, first, options.changed);
    } catch (error) {
      if (!first || !(error instanceof ApiError) || error.code !== 'not_found') throw error;
      await readPart(id, '', options.changed);
    }
    if (knows(tab) && !send().parts[tab]) await readPart(id, tab, options.changed);
    select(tab);
    const { page, forms, tab: selected } = send();
    const others = new Set([page, options.form].map((name) => (name ? forms[name]?.tab : undefined)));
    for (const other of others) if (other && other !== selected) await readPart(id, other, options.changed);
  } catch (error) {
    // An answer that says no; any other failure leaves what is shown.
    const no = error instanceof ApiError && (error.status === 404 || error.code === 'unsupported');
    if (no && useShell.getState().boot?.id === id) update((state) => ({ ...state, targets: null, page: null }));
  }
}

/** The targets changed (`send/changed`): read again where they show, or did. */
export function onSendTargets(): void {
  const { shareOpen, sharePage } = useShell.getState();
  if (send().targets || (shareOpen && isExportPage(sharePage))) void loadSend({ changed: true });
}

/** The target's name on this page. */
export const targetTitle = (run: SendRun): string => {
  const target = targetOf(send(), run.to);
  return target ? sendText(sendTargetTitle(target), t) : run.label || run.to;
};

/** Whether the page of `name` is on screen. */
const onScreen = (name: string): boolean => {
  const { shareOpen, sharePage } = useShell.getState();
  return shareOpen && sharePage === 'export' && send().page === name;
};

/** The toast that says how the last send to each target ended, by its name: its page says it better. */
const toasts = new Map<string, string>();

/** Says how a send ended to a person who is not looking at its page. */
function sayEnded(run: SendRun): void {
  if (!send().followed.includes(run.id) || onScreen(run.to) || run.state === 'cancelled') return;
  const target = targetTitle(run);
  if (run.state === 'failed') {
    toasts.set(run.to, toast.add({ title: t('sendOutToastFailed', { target }), type: 'error' }));
    return;
  }
  const to = targetOf(send(), run.to);
  const link = resultLink(run, to);
  const action = link ? { actionProps: { children: t(openWords(run, to)), onClick: () => openExternal(link) } } : {};
  toasts.set(run.to, toast.add({ title: t('sendOutToastDone', { target }), ...action }));
}

/** A send's state came. */
export function onSendProgress(run: SendRun): void {
  const before = send().runs[run.to];
  update((state) => withRun(state, run));
  const now = send().runs[run.to];
  if (now === before || now?.id !== run.id) return;
  if (now.state === 'running') return void followRun(now);
  if (before?.id === now.id && before.state !== 'running') return;
  sayEnded(now);
  // What was sent last is what the form starts with now.
  if (send().targets) void loadSend({ form: now.to });
}

const following = new Set<string>();

/** Asks about a send until it ends, in case its events do not come. */
async function followRun(run: SendRun): Promise<void> {
  if (following.has(run.id)) return;
  following.add(run.id);
  try {
    for (;;) {
      await new Promise((done) => setTimeout(done, POLL_MS));
      const now = send().runs[run.to];
      if (now?.id !== run.id || now.state !== 'running') return;
      try {
        onSendProgress(await api.sendRun(run.id));
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'not_found') continue;
        // The service started again meanwhile: nobody knows how far it came.
        onSendProgress({ ...now, state: 'failed', endedAt: new Date().toISOString(), error: { code: 'uncertain', message: '' } });
      }
    }
  } finally {
    following.delete(run.id);
  }
}

// ---- the page -------------------------------------------------------------------------------------------------------

/** Opens a target's page. A form left at another tab than the doc shows reads that tab again. */
export function openSendPage(name: string): void {
  update((state) => openPage(state, name));
  const told = toasts.get(name);
  if (told !== undefined) toast.close(told);
  toasts.delete(name);
  const id = sendable();
  const { forms, tab } = send();
  const other = forms[name]?.tab;
  if (id && other && other !== tab) void readPart(id, other).catch(() => undefined);
}
export const leaveSendPage = (): void => update(leavePage);

/** Changes the form; another part of the doc is read, with its own title, summary and last send. */
export async function changeSend(name: string, field: string, value: string | boolean): Promise<void> {
  update((state) => editForm(state, name, field, value));
  const id = sendable();
  if (field !== 'tab' || !id) return;
  try {
    await readPart(id, String(value));
  } catch (error) {
    if (send().forms[name]?.tab === value) setError(name, failureOf(error));
  }
}

/** Sends the form as it is; what is wrong with it is said by its field. */
export async function startSend(name: string, options: { force?: boolean } = {}): Promise<void> {
  const id = sendable();
  const target = targetOf(send(), name);
  const form = send().forms[name];
  // A site that keeps no drafts gets nothing until the person says "publish": the form tells them.
  if (!id || !target || !form || send().busy[name] || draftRisk(target, form) === 'no') return;
  const problem = formProblem(target, form);
  if (problem) return setError(name, problem);
  update((state) => withoutError(state, name));
  setBusy(name, 'start');
  try {
    const run = await api.sendStart(requestOf(id, target, form, options));
    update((state) => ({ ...state, followed: state.followed.includes(run.id) ? state.followed : [...state.followed, run.id] }));
    onSendProgress(run);
  } catch (error) {
    // It can no longer be sent there (its type changed): the row is gone, or the whole group.
    if (error instanceof ApiError && error.code === 'unsupported') await loadSend();
    if (targetOf(send(), name)) setError(name, failureOf(error));
    // Something else is being sent there: its progress shows.
    if (error instanceof ApiError && error.code === 'busy') void loadSend();
  } finally {
    setBusy(name, undefined);
  }
}

/**
 * Sends it as a new one: what was made last time is gone, or stays as it is. Where the new post may be public at once,
 * the form says so first, with the switch that an update does not have: the person presses Send there.
 */
export function sendAsNew(name: string): void {
  update((state) => editForm(state, name, 'mode', 'new'));
  const target = targetOf(send(), name);
  const form = send().forms[name];
  if (target && form && draftRisk(target, form)) return;
  void startSend(name);
}

export async function cancelSend(name: string): Promise<void> {
  const run = send().runs[name];
  if (run?.state !== 'running' || send().busy[name]) return;
  setBusy(name, 'cancel');
  try {
    onSendProgress(await api.sendCancel(run.id));
  } catch {
    // It ended meanwhile, or the service does not answer: what the next read says.
    void loadSend();
  } finally {
    setBusy(name, undefined);
  }
}

/** Uploads a picture for the field `field` and picks it; answers what went wrong, in words, or `null`. */
export async function uploadSendPicture(name: string, field: string, file: File): Promise<string | null> {
  const problem = uploadProblem(file);
  if (problem) return t(problem);
  if (send().busy[name]) return null;
  setBusy(name, 'upload');
  try {
    const { ref } = await api.sendUpload(file);
    await changeSend(name, field, ref);
    return null;
  } catch (error) {
    return t('sendOutCoverFailed', { error: failureOf(error).message });
  } finally {
    setBusy(name, undefined);
  }
}

/** Signs in to a target: its page opens in the browser, and `send/changed` tells when it is done. */
export async function signInSend(name: string): Promise<void> {
  if (send().busy[name]) return;
  setBusy(name, 'signin');
  try {
    const url = webAddress((await api.sendSignIn(name)).url);
    if (!url) return setError(name, { code: 'upstream_error', message: t('sendOutBadAddress') });
    update((state) => ({ ...state, signIns: { ...state.signIns, [name]: url } }));
    openExternal(url);
  } catch (error) {
    const refusal = error instanceof ApiError ? sendSignInRefusal(error.code) : null;
    setError(name, refusal ? { ...failureOf(error), code: 'error' as SendError['code'], message: t(refusal) } : failureOf(error));
  } finally {
    setBusy(name, undefined);
  }
}

/** Lets agents send to a target when the person asks them to, or takes that back. */
export async function letAgentsSend(name: string, allowed: boolean): Promise<void> {
  if (send().busy[name]) return;
  setBusy(name, 'agent');
  try {
    const { targets } = await api.sendAgent(name, allowed);
    const agent = targets.find((target) => target.name === name)?.agent;
    update((state) => withoutError({ ...state, targets: state.targets?.map((target) => (target.name === name && agent ? { ...target, agent } : target)) ?? null }, name));
  } catch (error) {
    setError(name, failureOf(error));
  } finally {
    setBusy(name, undefined);
  }
}

/**
 * Opens Settings at "Send targets", in a tab of its own: the form here stays as it is. With `service`, on the steps that
 * set up a target there.
 */
export function openSendSettings(service?: string): void {
  openExternal(`${location.origin}/#settings/send${service ? `/${encodeURIComponent(service)}` : ''}`);
}

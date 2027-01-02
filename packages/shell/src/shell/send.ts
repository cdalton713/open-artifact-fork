/**
 * The Export page's "Send to" without the DOM and the store: what the tab offers, a target's form with its defaults
 * and checks, which view its page shows, a send's steps and results in words, and what helps with each failure. The
 * words for how a target stands and for a failure are the settings' (`@openartifactsai/library-page/settings`), so
 * both places say the same.
 *
 * A host app's *destinations* (`HostDestination`) are not this: those ask the agent to do something.
 */

import { sendFieldFrom, sendFieldProblem, sendFieldsProblem, type ChromeReport, type SendDocFacts, type SendError, type SendErrorCode, type SendFactsResponse, type SendField, type SendNote, type SendRequest, type SendRun, type SendTargetView, type ShellBoot } from '@openartifactsai/protocol';
import { sendDraftsOf, sendTargetState, type SendTargetState } from '@openartifactsai/library-page/settings';
import type { MessageKey } from '../lib/i18n.ts';

/** The whole doc, as `SendRequest.tab` names it. */
export const WHOLE_DOC = 'all';
/** The largest picture `send.upload` takes, bytes. */
export const UPLOAD_MAX = 10 * 1024 * 1024;
/** How long an ended send still shows when its target's page opens in a tab that did not see it run, ms. */
export const ENDED_SHOWN_MS = 10 * 60_000;

// ---- the store's part -----------------------------------------------------------------------------------------------

/** What the person fills in to send to one target. */
export interface SendForm {
  /** The part to send: a tab's id, {@link WHOLE_DOC}, or '' for a doc that has one part. */
  tab: string;
  title: string;
  fields: Record<string, string | boolean>;
  mode: 'new' | 'update';
  /** What the person changed (`tab`, `title`, `mode`, a field's name): another tab's defaults leave it alone. */
  touched: readonly string[];
}

/** One part of the doc as `send.facts` answered it: what the form shows, and the last send of it to each target. */
export type SendPart = Pick<SendFactsResponse, 'facts' | 'last'>;

/** The Export page's "Send to": no secret is ever in it (a target's view holds none). */
export interface SendState {
  /** The targets this artifact can go to, from the latest answer; `null` before the first, and for a type that cannot be sent (no group then). */
  targets: readonly SendTargetView[] | null;
  /** The parts read, by their id ('' for a doc with one part). */
  parts: Readonly<Record<string, SendPart>>;
  /** The part a new form starts with: the doc's selected tab. */
  tab: string;
  /** The target whose page is open, or `null`. */
  page: string | null;
  /** The target whose page was just left: its row takes the keyboard. */
  left: string | null;
  forms: Readonly<Record<string, SendForm>>;
  /** The latest send to each target, by its name. */
  runs: Readonly<Record<string, SendRun>>;
  /** The sends this tab began or showed running, by id: it says how they ended. */
  followed: readonly string[];
  /** The ended send the person put away, by the target's name. */
  putAway: Readonly<Record<string, string>>;
  /** Why the last try did not start, by the target's name: a check here, or the daemon's refusal. */
  errors: Readonly<Record<string, SendError>>;
  /** What runs now, by the target's name. */
  busy: Readonly<Record<string, 'start' | 'cancel' | 'upload' | 'signin' | 'agent'>>;
  /** The address of a sign-in under way, by the target's name. */
  signIns: Readonly<Record<string, string>>;
}

export const EMPTY_SEND: SendState = Object.freeze({ targets: null, parts: {}, tab: '', page: null, left: null, forms: {}, runs: {}, followed: [], putAway: {}, errors: {}, busy: {}, signIns: {} });

/** `record` with `name` set, or without it (`undefined`). */
export function withEntry<T>(record: Readonly<Record<string, T>>, name: string, value: T | undefined): Record<string, T> {
  const { [name]: _gone, ...rest } = record;
  return value === undefined ? rest : { ...rest, [name]: value };
}

// ---- what is offered ------------------------------------------------------------------------------------------------

/**
 * Whether this Shell may send at all: the person's own, on this computer. Not a site's Shell or a published copy
 * (`cloud`), not a kept revision (`snapshot`), not a type server's own, which guests on the network see too; nor the
 * page of an older version, which the folder no longer is.
 */
export function maySend(boot: Pick<ShellBoot, 'cloud' | 'typeServer' | 'snapshot'> | null, report: Pick<ChromeReport, 'saved'>): boolean {
  return !!boot && !boot.cloud && !boot.typeServer && !boot.snapshot && report.saved !== 'readonly';
}

/** The tab a doc's address names (`#<tab>` or `#<tab>.<block>`); '' for none. */
export function tabOfHash(hash: string): string {
  return /^#([0-9a-f]{8}-[0-9a-f]{4})(?:\.|$)/.exec(hash)?.[1] ?? '';
}

/** The part an answer is for: the one asked when the doc has it, else the first; '' for a doc with one part. */
export function partOf(facts: Pick<SendDocFacts, 'tabs'>, asked: string): string {
  if (!facts.tabs.length) return '';
  if (asked === WHOLE_DOC) return WHOLE_DOC;
  return (facts.tabs.find((tab) => tab.id === asked) ?? facts.tabs[0]!).id;
}

/** The target called `name`, as the latest answer has it. */
export const targetOf = (state: Pick<SendState, 'targets'>, name: string | null): SendTargetView | null => state.targets?.find((target) => target.name === name) ?? null;
/** The part a target's form is for, once read. */
export const formPart = (state: Pick<SendState, 'parts' | 'tab' | 'forms'>, name: string): SendPart | null => state.parts[state.forms[name]?.tab ?? state.tab] ?? null;
/** The doc's tabs, from whichever part is read. */
export const docTabs = (state: Pick<SendState, 'parts'>): SendDocFacts['tabs'] => Object.values(state.parts)[0]?.facts.tabs ?? [];

/** The parts a target can be sent: each tab, and the whole doc unless it is made into one article. Empty: nothing to choose. */
export function partsOf(tabs: SendDocFacts['tabs'], target: Pick<SendTargetView, 'format'>): { id: string; name: string | null }[] {
  if (tabs.length < 2) return [];
  return [...tabs, ...(target.format === 'article' ? [] : [{ id: WHOLE_DOC, name: null }])];
}

// ---- the form -------------------------------------------------------------------------------------------------------

/** Whether this part's last send can be replaced. */
export const canUpdate = (target: Pick<SendTargetView, 'name' | 'update'>, part: Pick<SendPart, 'last'>): boolean => target.update === 'replace' && !!part.last[target.name];

/** A field as it starts: what was sent last time, else what the doc says of itself, else its first words for a summary or the field's default. */
function fieldDefault(field: SendField, target: Pick<SendTargetView, 'name'>, { facts, last }: SendPart): string | boolean {
  // Said again for each new one: that the last post was published at once does not publish the next.
  if (field.type === 'switch' && field.newOnly) return field.default === true;
  const before = last[target.name]?.fields[field.name];
  if (field.type === 'switch') return typeof before === 'boolean' ? before : field.default === true;
  if (typeof before === 'string') return field.type === 'choice' && !field.choices?.some((choice) => choice.id === before) ? '' : before;
  const own = sendFieldFrom(field, facts);
  if (own !== undefined) return own;
  if (field.type === 'choice' && field.required) return field.choices?.[0]?.id ?? '';
  if (field.name === 'digest' && (field.type === 'text' || field.type === 'textarea')) return [...facts.digest].slice(0, field.maxLength ?? facts.digest.length).join('');
  return '';
}

/** A target's form as it opens for a part. */
export function newForm(target: SendTargetView, part: SendPart, tab: string): SendForm {
  return {
    tab,
    title: part.last[target.name]?.title ?? part.facts.title,
    fields: Object.fromEntries(target.fields.map((field) => [field.name, fieldDefault(field, target, part)])),
    mode: canUpdate(target, part) ? 'update' : 'new',
    touched: [],
  };
}

/** The form with a part's defaults, but for what the person changed; and no field the target no longer has. */
export function refreshForm(form: SendForm, target: SendTargetView, part: SendPart): SendForm {
  const fresh = newForm(target, part, form.tab);
  const kept = (name: string): boolean => form.touched.includes(name);
  return {
    ...fresh,
    title: kept('title') ? form.title : fresh.title,
    fields: Object.fromEntries(Object.entries(fresh.fields).map(([name, value]) => [name, kept(name) && name in form.fields ? form.fields[name]! : value])),
    // Nothing to update: the choice is gone whatever was picked.
    mode: canUpdate(target, part) && kept('mode') ? form.mode : fresh.mode,
    touched: form.touched,
  };
}

/** The form after the person changed its title, its mode or one of its fields. */
export function changeForm(form: SendForm, name: string, value: string | boolean): SendForm {
  const touched = form.touched.includes(name) ? form.touched : [...form.touched, name];
  if (name === 'title') return { ...form, title: String(value), touched };
  if (name === 'tab') return { ...form, tab: String(value), touched };
  if (name === 'mode') return { ...form, mode: value === 'new' ? 'new' : 'update', touched };
  return { ...form, fields: { ...form.fields, [name]: value }, touched };
}

/** The fields that count for this send: one for something new only is not among them while the last one is updated. */
const sentFields = (target: Pick<SendTargetView, 'fields'>, form: Pick<SendForm, 'mode'>): SendField[] => target.fields.filter((field) => !field.newOnly || form.mode === 'new');

/** What is wrong with the form, or `null`: the check the daemon makes too. */
export function formProblem(target: SendTargetView, form: SendForm): SendError | null {
  const fields = sentFields(target, form);
  return sendFieldsProblem({ ...target, fields }, form.title, Object.fromEntries(fields.map(({ name }) => [name, form.fields[name]])));
}

/**
 * What is wrong with a field that the person can be told before they press Send: a text that is no web address where one
 * is asked for. What is missing or too long the form shows in other ways.
 */
export function earlyProblem(field: SendField, form: Pick<SendForm, 'fields'>): SendError | null {
  const problem = field.format ? sendFieldProblem(field, form.fields[field.name]) : null;
  return problem?.data?.expected ? problem : null;
}

/** Whether a field stands as the doc's own information filled it: neither the person nor an earlier send said so. */
export function fromDoc(field: SendField, target: Pick<SendTargetView, 'name'>, form: Pick<SendForm, 'fields' | 'touched'>, { facts, last }: SendPart): boolean {
  if (form.touched.includes(field.name) || typeof last[target.name]?.fields[field.name] === 'string') return false;
  const own = sendFieldFrom(field, facts);
  return own !== undefined && own === form.fields[field.name];
}

/** `send.start`'s body. Fields the person emptied go along as empty, so that last time's do not come back. */
export function requestOf(artifact: string, target: SendTargetView, form: SendForm, options: { force?: boolean } = {}): SendRequest {
  return {
    artifact,
    to: target.name,
    ...(form.tab ? { tab: form.tab } : {}),
    title: form.title.trim(),
    fields: Object.fromEntries(sentFields(target, form).map((field) => [field.name, typeof form.fields[field.name] === 'string' ? (form.fields[field.name] as string).trim() : (form.fields[field.name] ?? '')])),
    mode: form.mode,
    ...(options.force ? { force: true } : {}),
  };
}

/** Whether a field names a picture uploaded for a send. The daemon keeps it for an hour and never has it in `last`: only the form knows it. */
const isUploaded = (value: string | boolean | undefined): boolean => typeof value === 'string' && value.startsWith('upload/');

/** A picked file `send.upload` does not take, or `null`. */
export const uploadProblem = (file: Pick<Blob, 'type' | 'size'>): MessageKey | null => (!/^image\//.test(file.type) ? 'sendOutCoverType' : file.size > UPLOAD_MAX ? 'sendOutCoverLarge' : null);

/** The labels and hints of the fields this page knows, by the service and the field. */
const FIELD_WORDS: Readonly<Record<string, Readonly<Record<string, { label: MessageKey; hint?: MessageKey; none?: MessageKey; /** The switch it counts under. */ under?: string }>>>> = {
  wechat: {
    author: { label: 'sendOutAuthor' },
    digest: { label: 'sendOutDigest', hint: 'sendOutDigestHint' },
    cover: { label: 'sendOutCover', none: 'sendOutCoverFirst' },
    sourceUrl: { label: 'sendOutSourceUrl', hint: 'sendOutSourceUrlHint' },
    comments: { label: 'sendOutComments' },
    fansOnly: { label: 'sendOutFansOnly', under: 'comments' },
  },
  // The fields of its own that a site asks for come with their words.
  micropub: {
    digest: { label: 'sendOutDigest' },
    tags: { label: 'sendOutTags', hint: 'sendOutTagsHint' },
    cover: { label: 'sendOutCover' },
    slug: { label: 'sendOutSlug', hint: 'sendOutSlugHint' },
    // Its hint is by what the site says of drafts (`publishHint`).
    publish: { label: 'sendOutPublish' },
    destination: { label: 'sendOutDestination' },
  },
};

/** The words this page has for a field, by its service. */
const wordsOf = (target: Pick<SendTargetView, 'provider'>, name: string) => {
  const service = target.provider !== undefined && Object.hasOwn(FIELD_WORDS, target.provider) ? FIELD_WORDS[target.provider]! : {};
  return Object.hasOwn(service, name) ? service[name] : undefined;
};

/** The fields a form shows: not one that would change nothing, as its switch is off or the last one is updated. */
export const shownFields = (target: Pick<SendTargetView, 'provider' | 'fields'>, form: Pick<SendForm, 'fields' | 'mode'>): SendField[] =>
  sentFields(target, form).filter((field) => {
    const under = wordsOf(target, field.name)?.under;
    return !under || form.fields[under] === true;
  });

/** Words by key, or a text shown as it came (a service or a program this page has no words for). */
export type Words = { key: MessageKey } | { text: string };

/** A field's label, its hint, and what a picture field says for none. */
export function fieldWords(target: Pick<SendTargetView, 'provider' | 'drafts'>, field: SendField, form: Pick<SendForm, 'fields' | 'mode'>): { label: Words; hint: Words | null; none: MessageKey } {
  const words = wordsOf(target, field.name);
  // A post that is there has an address already.
  const kept = words?.hint === 'sendOutSlugHint' && form.mode === 'update';
  const hint = words && field.name === PUBLISH ? publishHint(target, form) : kept ? 'sendOutSlugKeep' : words?.hint;
  return {
    label: words ? { key: words.label } : { text: field.label },
    hint: hint ? { key: hint } : !words && field.help ? { text: field.help } : null,
    none: words?.none ?? 'sendOutCoverNone',
  };
}

// ---- a blog or website ----------------------------------------------------------------------------------------------

/** The switch of a site's form that makes the post public at once. */
export const PUBLISH = 'publish';

/**
 * What to say before a new post goes to a site as a draft: `unknown`, the site does not say whether it keeps drafts, so
 * the post may be public at once; `no`, it keeps none, so nothing can be sent until {@link PUBLISH} is on. `null`:
 * nothing (a post to be published, an update, a service that is no site).
 */
export function draftRisk(target: Pick<SendTargetView, 'provider' | 'drafts'>, form: Pick<SendForm, 'fields' | 'mode'>): 'unknown' | 'no' | null {
  const drafts = sendDraftsOf(target);
  return drafts === null || drafts === 'yes' || form.mode !== 'new' || form.fields[PUBLISH] === true ? null : drafts;
}

/** What the switch {@link PUBLISH} says under it. */
function publishHint(target: Pick<SendTargetView, 'provider' | 'drafts'>, form: Pick<SendForm, 'fields' | 'mode'>): MessageKey | undefined {
  const drafts = sendDraftsOf(target);
  if (drafts === 'yes') return 'sendOutPublishHint';
  if (drafts === 'no') return draftRisk(target, form) ? 'sendOutPublishNeeded' : undefined;
  return 'sendOutPublishAsk';
}

// ---- a send ---------------------------------------------------------------------------------------------------------

/** The later of two states of a target's sends: an answer read before the end does not bring a send back to life. */
export function laterRun(known: SendRun | undefined, given: SendRun): SendRun {
  if (!known) return given;
  if (known.id === given.id) return known.state !== 'running' && given.state === 'running' ? known : given;
  return Date.parse(given.startedAt) >= Date.parse(known.startedAt) ? given : known;
}

// ---- what happens to the state --------------------------------------------------------------------------------------

/** The state without what a target's page said went wrong last. */
export function withoutError(state: SendState, name: string): SendState {
  const run = state.runs[name];
  return {
    ...state,
    errors: withEntry(state.errors, name, undefined),
    ...(run && run.state !== 'running' && run.state !== 'done' ? { putAway: { ...state.putAway, [name]: run.id } } : {}),
  };
}

/**
 * `send.facts` answered for the part `asked`: the targets, that part, and the sends. Forms take the new defaults where
 * the person changed nothing. `changed`: read because the targets changed (`send/changed`), as after a sign-in.
 */
export function withFacts(state: SendState, asked: string, answer: SendFactsResponse, { changed = false }: { changed?: boolean } = {}): SendState {
  const { facts, last, targets } = answer;
  const part = partOf(facts, asked);
  const has = (id: string): boolean => (facts.tabs.length ? id === WHOLE_DOC || facts.tabs.some((tab) => tab.id === id) : id === '');
  const parts: Record<string, SendPart> = { ...Object.fromEntries(Object.entries(state.parts).filter(([id]) => has(id))), [part]: { facts, last } };
  let next: SendState = { ...state, targets, parts, tab: has(state.tab) ? state.tab : part };
  for (const run of Object.values(answer.runs)) next = withRun(next, run);
  const forms: Record<string, SendForm> = {};
  for (const target of targets) {
    const form = state.forms[target.name];
    if (form) {
      const tab = has(form.tab) ? form.tab : part;
      forms[target.name] = parts[tab] ? refreshForm({ ...form, tab }, target, parts[tab]) : { ...form, tab };
    }
    // Signed in since it said so: nothing is wrong any more.
    const before = targetOf(state, target.name)?.signIn?.state;
    if (target.signIn?.state === 'in' && (before !== 'in' || (changed && state.signIns[target.name] !== undefined))) {
      next = { ...next, signIns: withEntry(next.signIns, target.name, undefined) };
      const run = next.runs[target.name];
      if ((next.errors[target.name] ?? (run?.state === 'failed' ? run.error : undefined))?.code === 'needs_sign_in') next = withoutError(next, target.name);
    }
  }
  // A page of a target that is gone has nothing to show.
  return { ...next, forms, page: targets.some((target) => target.name === state.page) ? state.page : null };
}

/** A send's state came: by an event, from `send.start`, `send.run` or `send.facts`. */
export function withRun(state: SendState, given: SendRun): SendState {
  const known = state.runs[given.to];
  const run = laterRun(known, given);
  if (run === known) return state;
  const form = state.forms[run.to];
  return {
    ...state,
    runs: { ...state.runs, [run.to]: run },
    // Shown while it runs: this tab says how it ended.
    followed: run.state === 'running' && state.page === run.to && !state.followed.includes(run.id) ? [...state.followed, run.id] : state.followed,
    // What was sent is what the next send starts with, from the same tab.
    ...(run.state === 'done' && known?.state !== 'done' && form ? { forms: { ...state.forms, [run.to]: { ...form, touched: form.touched.filter((field) => field === 'tab' || isUploaded(form.fields[field])) } } } : {}),
  };
}

/** Opens a target's page. A form the person changed is as they left it; another starts with the doc's selected tab. */
export function openPage(state: SendState, name: string): SendState {
  const target = targetOf(state, name);
  if (!target) return state;
  const run = state.runs[name];
  const form = state.forms[name];
  const part = state.parts[state.tab];
  return {
    ...state,
    page: name,
    left: null,
    followed: run?.state === 'running' && !state.followed.includes(run.id) ? [...state.followed, run.id] : state.followed,
    ...((!form || (!form.touched.length && run?.state !== 'running')) && part ? { forms: { ...state.forms, [name]: newForm(target, part, state.tab) } } : {}),
  };
}

/** Back from a target's page to the list. A result that was read is put away. */
export function leavePage(state: SendState): SendState {
  const { page } = state;
  if (page === null) return state;
  const run = state.runs[page];
  return { ...state, page: null, left: page, ...(run?.state === 'done' ? { putAway: { ...state.putAway, [page]: run.id } } : {}) };
}

/**
 * The panel closed. Its page is there again the next time while there is something to come back to: a send that runs, a
 * failure, or a form the person changed.
 */
export function closePage(state: SendState): SendState {
  const { page } = state;
  if (page === null) return state.left === null ? state : { ...state, left: null };
  const run = shownRun(state, page);
  // A result that was on screen has been read.
  const stays = run?.state !== 'done' && (run?.state === 'running' || run?.state === 'failed' || !!state.errors[page] || !!state.forms[page]?.touched.length);
  return stays ? { ...state, left: null } : { ...leavePage(state), left: null };
}

/** The person changed the form of the target `name`: `field` is `tab`, `title`, `mode` or a field's name. */
export function editForm(state: SendState, name: string, field: string, value: string | boolean): SendState {
  const target = targetOf(state, name);
  const form = state.forms[name];
  if (!target || !form) return state;
  let edited = changeForm(form, field, value);
  const part = state.parts[edited.tab];
  if (field === 'tab' && part) edited = refreshForm(edited, target, part);
  const next = { ...state, forms: { ...state.forms, [name]: edited } };
  const run = shownRun(state, name);
  const error = state.errors[name] ?? (run && run.state !== 'running' && run.state !== 'done' ? runError(run) : null);
  // What was wrong with this field, or with the way or the part it was sent, is being changed.
  return error && (field === 'tab' || field === 'mode' || errorField(error, target) === field) ? withoutError(next, name) : next;
}

/** What a target's page shows. */
export type SendView =
  /** Something is missing before it can be sent to. */
  | { view: 'blocked'; state: SendTargetState; error: SendError | null }
  | { view: 'running'; run: SendRun }
  | { view: 'done'; run: SendRun }
  | { view: 'form'; error: SendError | null };

/** The latest send to a target that still says something here: one running, or one that ended and was not put away. */
export function shownRun(state: Pick<SendState, 'runs' | 'followed' | 'putAway'>, name: string, now = Date.now()): SendRun | null {
  const run = state.runs[name];
  if (!run || run.state === 'running') return run ?? null;
  if (state.putAway[name] === run.id) return null;
  return state.followed.includes(run.id) || now - Date.parse(run.endedAt ?? run.startedAt) < ENDED_SHOWN_MS ? run : null;
}

/** The view of a target's page. `t` puts a setting's name into the words for what is missing. */
export function sendView(state: SendState, target: SendTargetView, t: (key: MessageKey, vars?: Record<string, string>) => string, now = Date.now()): SendView {
  const run = shownRun(state, target.name, now);
  if (run?.state === 'running') return { view: 'running', run };
  if (run?.state === 'done') return { view: 'done', run };
  const stands = sendTargetState(target, t);
  const error = state.errors[target.name] ?? (run ? runError(run) : null);
  // Not being signed in is what the state says already.
  if (stands.state !== 'ready') return { view: 'blocked', state: stands, error: error?.code === 'needs_sign_in' ? null : error };
  return { view: 'form', error };
}

/** How many files the last send left at the service without ending well: the next one uses them again. */
export function keptFiles(state: Pick<SendState, 'runs'>, name: string): number {
  const run = state.runs[name];
  return run && run.state !== 'running' && run.state !== 'done' ? (run.kept ?? 0) : 0;
}

/** Why a send ended without a result. */
const runError = (run: SendRun): SendError => run.error ?? { code: run.state === 'cancelled' ? 'cancelled' : 'upstream_error', message: '' };

/** A step in words. `convert`: the type makes the file; the others are the service's. */
export function stepWords(run: Pick<SendRun, 'step' | 'stepText'>): Words {
  if (run.stepText) return { text: run.stepText };
  switch (run.step) {
    case 'convert':
      return { key: 'sendOutStepConvert' };
    case 'check':
      return { key: 'sendOutStepCheck' };
    case 'connect':
      return { key: 'sendOutStepConnect' };
    case 'pictures':
      return { key: 'sendOutStepPictures' };
    case 'upload':
      return { key: 'sendOutStepUpload' };
    case 'create':
      return { key: 'sendOutStepCreate' };
    case 'wait':
      return { key: 'sendOutStepWait' };
    default:
      return { key: 'sendOutStepStart' };
  }
}

/** How far a step is, when it counts: 0 to 1. */
export const stepShare = ({ done, total }: Pick<SendRun, 'done' | 'total'>): number | null => (total && total > 0 && done !== undefined ? Math.min(1, Math.max(0, done / total)) : null);

/** What a send that ended well made. At a site a new post is a draft or published, and one that does not say so may have made either of a draft. */
export function resultWords(run: Pick<SendRun, 'result'>, target: Pick<SendTargetView, 'leaves' | 'provider' | 'drafts'> | null): MessageKey {
  if (run.result?.state === 'updated') return 'sendOutUpdated';
  const drafts = target && sendDraftsOf(target);
  if (drafts) return run.result?.state !== 'draft' ? 'sendOutPublished' : drafts === 'yes' ? 'sendOutSiteDrafted' : 'sendOutSiteDraftSent';
  return run.result?.state === 'draft' || target?.leaves === 'draft' ? 'sendOutDrafted' : 'sendOutCreated';
}

/** Where the result is: its own address, else the service's page for a draft; '' when there is none. */
export function resultLink(run: Pick<SendRun, 'result'>, target: Pick<SendTargetView, 'name' | 'provider' | 'settings' | 'leaves'> | null): string {
  const url = webAddress(run.result?.url);
  return url || (target && run.result?.state === 'draft' ? lookAt(target, null) : '');
}

/** Whether a draft was sent to a site that may have published it: the person is asked to look. */
export const draftUnsure = (run: Pick<SendRun, 'result'>, target: Pick<SendTargetView, 'provider' | 'drafts'>): boolean => run.result?.state === 'draft' && sendDraftsOf(target) === 'unknown';

/** What the button that opens a result says: a site's draft is opened itself, others are in a place for drafts. */
export const openWords = (run: Pick<SendRun, 'result'>, target: Pick<SendTargetView, 'leaves' | 'provider' | 'drafts'> | null): MessageKey =>
  target && sendDraftsOf(target) === null && (run.result?.state === 'draft' || target.leaves === 'draft') ? 'sendOutOpenDrafts' : 'sendOutOpen';

/** The names a type or a service gives what did not come along, in words; one not listed is shown as it came. */
const NOTE_WORDS: Readonly<Record<string, MessageKey>> = {
  image: 'sendOutNoteImage',
  chart: 'sendOutNoteChart',
  video: 'sendOutNoteVideo',
  'image (not available here)': 'sendOutNoteImage',
  'image (could not be converted)': 'sendOutNoteImage',
  'embed snapshot (not drawn here)': 'sendOutNoteChart',
  'video (its picture and link)': 'sendOutNoteVideoPicture',
  'video (its link)': 'sendOutNoteVideoLink',
  'video (description only)': 'sendOutNoteVideo',
  'video (the site did not take the file)': 'sendOutNoteVideoRefused',
  'merged cells (Markdown)': 'sendOutNoteMergedCells',
  'The site has taken the post and is still building its page: it opens a little later.': 'sendOutNoteBuilding',
  'link (its address)': 'sendOutNoteLink',
  'diagram (its source)': 'sendOutNoteDiagram',
  'formula (its source)': 'sendOutNoteFormula',
  'Comments are off: this account cannot open them.': 'sendOutNoteComments',
  'SVG animate element': 'sendOutNoteSvgAnimate',
  'SVG animateTransform element': 'sendOutNoteSvgTransform',
  'SVG animateMotion element': 'sendOutNoteSvgMotion',
  'SVG set element': 'sendOutNoteSvgSet',
  'SVG image element': 'sendOutNoteSvgImage',
  'The draft could not be read back, so whether WeChat kept its animations is not known.': 'sendOutNoteUnseen',
  'WeChat does not keep everything in this article. The article action of the page lists what.': 'sendOutNoteWechatParts',
  'pending section': 'sendOutNotePending',
  'The doc has more blocks than fit in one; the rest was left out.': 'sendOutNoteBlocks',
  'A table has more cells than fit; the rest was left out.': 'sendOutNoteCells',
  'A table has more columns than fit; the rest was left out.': 'sendOutNoteColumns',
  'A paragraph is longer than fits; the rest was left out.': 'sendOutNoteParagraph',
  'Some pictures did not arrive.': 'sendOutNotePictures',
  'There is not enough space there.': 'sendOutNoteSpace',
};

/** What did not come along, in groups: left out, simplified, and what to look at. Equal lines are counted together. */
export function noteGroups(notes: readonly SendNote[]): { code: SendNote['code']; title: MessageKey; lines: { what: Words; count: number }[] }[] {
  const titles = [['dropped', 'sendOutLeftOut'], ['kept_as_text', 'sendOutSimplified'], ['warning', 'sendOutCheck']] as const;
  return titles.flatMap(([code, title]) => {
    const lines = new Map<string, { what: Words; count: number }>();
    for (const note of notes) {
      if (note.code !== code || !note.what) continue;
      const key = Object.hasOwn(NOTE_WORDS, note.what) ? NOTE_WORDS[note.what]! : undefined;
      const line = lines.get(key ?? note.what);
      const count = Math.max(1, note.count || 1);
      if (line) line.count += count;
      else lines.set(key ?? note.what, { what: key ? { key } : { text: note.what }, count });
    }
    return lines.size ? [{ code, title, lines: [...lines.values()] }] : [];
  });
}

// ---- failures -------------------------------------------------------------------------------------------------------

/** What a failure offers beside its words. */
export type SendRemedy = 'signin' | 'settings' | 'ip' | 'force' | 'new' | 'look';

const REMEDIES: Readonly<Partial<Record<SendErrorCode, readonly SendRemedy[]>>> = {
  needs_sign_in: ['signin', 'settings'],
  bad_credentials: ['settings'],
  ip_not_allowed: ['ip', 'settings'],
  remote_changed: ['force', 'look'],
  previous_gone: ['new'],
  uncertain: ['look'],
  cancelled: ['look'],
};

/** What helps with a failure, the first the likeliest; empty when sending again is all there is. */
export function remediesOf(error: SendError, about: { there: string; setting: boolean }): SendRemedy[] {
  // A setting of the target is changed where it was set.
  if (about.setting) return ['settings'];
  return (REMEDIES[error.code] ?? []).filter((remedy) => {
    if (remedy === 'ip') return !!error.data?.ip;
    // A send cancelled before it reached the service left nothing there.
    if (remedy === 'look') return !!about.there && (error.code !== 'cancelled' || !!error.fix);
    return true;
  });
}

/** The field of the form a failure is at (`title` or a field's name); '' for one that is about all of it. */
export function errorField(error: SendError | null, target: Pick<SendTargetView, 'fields'>): string {
  const field = error?.data?.field;
  return field && (field === 'title' || target.fields.some((f) => f.name === field)) ? field : '';
}

/** Where to look for what may have been made there: the last send's own address, else the service's page. */
export function lookAt(target: Pick<SendTargetView, 'name' | 'provider' | 'settings'>, part: Pick<SendPart, 'last'> | null, error?: SendError | null): string {
  const last = webAddress(part?.last[target.name]?.url);
  // It may have made another one: the list of them says so, the last one does not.
  if (last && error?.code !== 'uncertain' && error?.code !== 'cancelled') return last;
  switch (target.provider) {
    case 'wechat':
      return 'https://mp.weixin.qq.com/';
    case 'feishu':
      return target.settings['region'] === 'lark' ? 'https://www.larksuite.com/drive/' : 'https://www.feishu.cn/drive/';
    case 'google':
      return 'https://docs.google.com/document/';
    case 'micropub':
      // Where its posts are listed is the site's own affair: its front page.
      return originOf(target.settings['endpoint']) || last;
    default:
      return last;
  }
}

/** A refusal of `send.*` as a failure: the daemon's code, words and data. One that did not reach it is said as it came. */
export function sendErrorOf(error: unknown): SendError {
  const given = (error && typeof error === 'object' ? error : {}) as { code?: unknown; message?: unknown; fix?: unknown; current?: unknown };
  const data = given.current && typeof given.current === 'object' ? (given.current as SendError['data']) : undefined;
  return {
    code: (typeof given.code === 'string' ? given.code : 'error') as SendErrorCode,
    message: typeof given.message === 'string' ? given.message : String(error),
    ...(typeof given.fix === 'string' && given.fix ? { fix: given.fix } : {}),
    ...(data ? { data } : {}),
  };
}

/** A web address a result or a sign-in may open; '' for anything else. */
export const webAddress = (url: string | undefined): string => (url && /^https?:\/\//i.test(url) ? url : '');

/** The front page of the site a web address is at; '' for anything else. */
const originOf = (url: string | undefined): string => (webAddress(url) && URL.canParse(url!) ? `${new URL(url!).origin}/` : '');

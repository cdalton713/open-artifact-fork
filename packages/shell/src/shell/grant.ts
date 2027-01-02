/**
 * The consent dialog's logic: which asks it shows, the rows of its source list, and the answers its buttons send. No
 * DOM, no store, so it runs under `node --test`.
 */

import { preselectOf } from '@openartifactsai/model-gateway';
import { isMediaKind, type MediaGrantAsk } from '@openartifactsai/protocol';
import type { GrantAskEvent, GrantChoice, GrantScope, GrantsAnswerRequest, GrantsRevokeRequest, HarnessNoteCode, ModelProviderKind, ModelsListResponse, ProviderRef } from '@openartifactsai/protocol';
import type { MessageKey } from '../lib/i18n.ts';
import { viaWords } from '../lib/usage.ts';

/**
 * The asks waiting for this Shell's artifact, oldest first: the dialog shows the first. An ask for another artifact,
 * or one already in the list, leaves it as it is, so a second ask never stacks a second dialog.
 */
export function withAsk(asks: readonly GrantAskEvent[], event: GrantAskEvent, artifactId: string): readonly GrantAskEvent[] {
  if (event.artifactId !== artifactId || !event.ask) return asks;
  // A model ask, or a media ask that says what it is for; a cap this Shell does not know is left alone.
  if (event.cap !== 'sample' && !(event.cap === 'media' && isMediaAsk(event))) return asks;
  if (asks.some((ask) => ask.ask === event.ask)) return asks;
  return [...asks, event];
}

/**
 * The list with the questions `grants.list` says are open (`pending`), as {@link withAsk} adds them. A Shell that
 * loads while one waits needs them: the daemon replays open questions only to a new event stream, and the Shells of
 * a browser share one, so a second tab never hears that replay.
 */
export function withPending(asks: readonly GrantAskEvent[], pending: readonly GrantAskEvent[] | undefined, artifactId: string): readonly GrantAskEvent[] {
  return (pending ?? []).reduce((list, event) => withAsk(list, event, artifactId), asks);
}

/** The list without the asks of `ids` (answered here or elsewhere); the same list when none of them is in it. */
export function withoutAsks(asks: readonly GrantAskEvent[], ids: readonly string[]): readonly GrantAskEvent[] {
  const next = asks.filter((ask) => !ids.includes(ask.ask));
  return next.length === asks.length ? asks : next;
}

/** Whether an ask is a media ask (`cap: 'media'`) with its kind and source. */
export function isMediaAsk(ask: Pick<GrantAskEvent, 'cap' | 'media'>): ask is GrantAskEvent & { media: MediaGrantAsk } {
  const media = ask.media;
  return ask.cap === 'media' && !!media && isMediaKind(media.kind) && typeof media.source === 'string' && !!media.source;
}

/** The words of a media ask: its title and the sentence under it, by kind. */
export const MEDIA_ASK_KEYS: Readonly<Record<MediaGrantAsk['kind'], { title: MessageKey; body: MessageKey }>> = Object.freeze({
  speech: { title: 'grantMediaSpeechTitle', body: 'grantMediaSpeechBody' },
  transcript: { title: 'grantMediaTranscriptTitle', body: 'grantMediaTranscriptBody' },
  image: { title: 'grantMediaImageTitle', body: 'grantMediaImageBody' },
  music: { title: 'grantMediaMusicTitle', body: 'grantMediaMusicBody' },
  sfx: { title: 'grantMediaSfxTitle', body: 'grantMediaSfxBody' },
  video: { title: 'grantMediaVideoTitle', body: 'grantMediaVideoBody' },
});

/**
 * A media ask's answer (`grants.answer`): allowed for this artifact with the ask's source, "Don't allow", or closed.
 * The daemon records an allowance as the kind's source, a refusal for the artifact's media; closing records nothing.
 */
export function mediaAnswerOf(ask: Pick<GrantAskEvent, 'ask' | 'media'>, answer: 'allow' | 'deny' | 'dismissed'): GrantsAnswerRequest {
  if (answer === 'allow') return { ask: ask.ask, allow: true, provider: ask.media?.source ?? '', scope: 'artifact' };
  return answer === 'dismissed' ? { ask: ask.ask, allow: false, dismissed: true } : { ask: ask.ask, allow: false };
}

/** The ask the dialog shows, or `null`. */
export function shownAsk(asks: readonly GrantAskEvent[]): GrantAskEvent | null {
  return asks[0] ?? null;
}

/** A source the person added from the dialog: a row of its list until the daemon's next ask has it. */
export interface AddedSource {
  provider: ProviderRef;
  kind: ModelProviderKind;
  label: string;
  host: string;
  /** The saved key as it may be shown (`••••abcd`, `${ENV}`), or empty. */
  keyText: string;
}

type Say = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** One row of the dialog's source list. */
export interface ChoiceRow {
  provider: ProviderRef;
  /** The source's name, with a key source's host (`OpenAI · api.openai.com`). */
  label: string;
  /** Whose money it is: `your API key` for a key source, else the daemon's note. */
  detail: string;
  disabled: boolean;
  /** Why it is disabled. */
  reason: string;
  /** It may be allowed for this artifact only: the dialog offers no wider tier while it is selected. */
  artifactOnly?: boolean;
  /** Its detail is a warning (a command line that can read files while it writes), drawn as one. */
  warning?: boolean;
}

/** The words of each note the daemon names by code (`{app}`: the agent app's name). */
export const NOTE_KEYS: Readonly<Record<HarnessNoteCode, MessageKey>> = Object.freeze({
  plan: 'grantNotePlan',
  'cli-read-only': 'grantNoteCliReadOnly',
});

/** A harness choice's note in the Shell's words: by its code when it has one the Shell knows, else the daemon's English. */
export function noteText(choice: Pick<GrantChoice, 'label' | 'note' | 'noteCode'>, say: Say): string {
  const key = choice.noteCode ? NOTE_KEYS[choice.noteCode] : undefined;
  return key ? say(key, { app: choice.label }) : (choice.note ?? '');
}

/** A row of the list for one of the ask's choices. */
function rowOf(choice: GrantChoice, say: Say): ChoiceRow {
  const keySource = choice.kind !== 'harness';
  const label = keySource && choice.host ? `${choice.label} · ${choice.host}` : choice.label;
  // An agent app says that it answers through the app, and its note (whose plan pays).
  const detail = keySource ? (choice.note ? `${say('grantYourKey')} · ${choice.note}` : say('grantYourKey')) : [viaWords(choice.way, say), noteText(choice, say)].filter(Boolean).join(' · ');
  const disabled = !choice.available;
  return {
    provider: choice.provider,
    label,
    detail,
    disabled,
    reason: disabled ? choice.reason || say('grantUnavailable') : '',
    ...(choice.artifactOnly ? { artifactOnly: true } : {}),
    ...(choice.noteCode === 'cli-read-only' ? { warning: true } : {}),
  };
}

/** The rows of the source list: the ask's choices in its order, then the sources added here that it does not have yet. */
export function choiceRows(ask: GrantAskEvent, added: readonly AddedSource[], say: Say): ChoiceRow[] {
  const rows = ask.choices.map((choice) => rowOf(choice, say));
  for (const source of added) {
    if (rows.some((row) => row.provider === source.provider)) continue;
    rows.push({
      provider: source.provider,
      label: source.host ? `${source.label} · ${source.host}` : source.label,
      detail: source.keyText ? say('grantYourKeyEnding', { key: source.keyText }) : say('grantYourKey'),
      disabled: false,
      reason: '',
    });
  }
  return rows;
}

/** The value of the list's last radio, which opens the add-a-source form. */
export const ADD_SOURCE = '\u0000add';

/**
 * The row selected as the dialog opens: the ask's `preselect` when it can be picked, else the first that can, else
 * none. A source that may be allowed for one artifact only (a read-only command line) is never picked for the person
 * while another can be: they choose it themselves.
 */
export function initialChoice(rows: readonly ChoiceRow[], preselect: ProviderRef | undefined): ProviderRef | null {
  const open = (row: ChoiceRow): boolean => !row.disabled && !row.artifactOnly;
  const pick =
    rows.find((row) => row.provider === preselect && open(row)) ??
    rows.find(open) ??
    rows.find((row) => row.provider === preselect && !row.disabled) ??
    rows.find((row) => !row.disabled);
  return pick?.provider ?? null;
}

/**
 * What stays selected when the rows change (a source was added, the ask was replaced): the selection if it still can
 * be picked (or is the add-a-source row), else {@link initialChoice}.
 */
export function keptChoice(rows: readonly ChoiceRow[], selected: string | null, preselect: ProviderRef | undefined): string | null {
  if (selected === ADD_SOURCE) return selected;
  if (selected && rows.some((row) => row.provider === selected && !row.disabled)) return selected;
  return initialChoice(rows, preselect);
}

/** Whether the Allow buttons (and Enter) can answer: a source that can be picked is selected. */
export function canAllow(rows: readonly ChoiceRow[], selected: string | null): boolean {
  return !!selected && selected !== ADD_SOURCE && rows.some((row) => row.provider === selected && !row.disabled);
}

/** The three ways to allow, as the split button offers them: its main action first, then its menu's. */
export const ALLOW_SCOPES: readonly GrantScope[] = Object.freeze(['artifact', 'type', 'all']);

/**
 * The tiers the dialog offers for the selected row: the ask's own list (`scopes`: a site offers only "this page" for an
 * artifact the account does not own), and only "this page" for a source that may be allowed for one artifact only.
 */
export function allowScopes(ask: Pick<GrantAskEvent, 'scopes'>, row: Pick<ChoiceRow, 'artifactOnly'> | null | undefined): GrantScope[] {
  if (row?.artifactOnly) return ['artifact'];
  const offered = ask.scopes?.length ? ask.scopes : ALLOW_SCOPES;
  return ALLOW_SCOPES.filter((scope) => offered.includes(scope) || scope === 'artifact');
}

/** The words of each way to allow (`{type}` is the artifact's type's name). */
export const SCOPE_LABELS: Readonly<Record<GrantScope, MessageKey>> = Object.freeze({
  artifact: 'grantAllowPage',
  type: 'grantAllowType',
  all: 'grantAllowAll',
});

/** How the dialog was answered: allowed with a source in a tier; "Don't allow"; or closed without an answer. */
export type GrantAnswer = { allow: true; provider: ProviderRef; scope: GrantScope } | { allow: false; dismissed?: boolean };

/**
 * `grants.answer`'s body: allowed with the selected source in a tier, or not allowed. Closing the dialog (Escape, its
 * close button, a press outside) is `dismissed`: the daemon refuses the call but asks again later, where "Don't allow"
 * holds for the view.
 */
export function answerOf(ask: Pick<GrantAskEvent, 'ask'>, answer: GrantAnswer): GrantsAnswerRequest {
  if (answer.allow) return { ask: ask.ask, allow: true, provider: answer.provider, scope: answer.scope };
  return answer.dismissed ? { ask: ask.ask, allow: false, dismissed: true } : { ask: ask.ask, allow: false };
}

/**
 * The other waiting asks of the artifact that an answer to `shown` answers too, so they do not open one after the
 * other: a refusal (or closing the dialog) covers all of them; an allowance covers those that offer the same source and declare no images the
 * shown ask did not, nor web search (an ask declaring either after one without it is the person's to answer).
 */
export function coveredAsks(asks: readonly GrantAskEvent[], shown: GrantAskEvent, answer: GrantsAnswerRequest): GrantAskEvent[] {
  return asks.filter((ask) => {
    if (ask.ask === shown.ask || ask.artifactId !== shown.artifactId) return false;
    // A media answer is about one kind and its source; a model answer is not about media.
    if (shown.cap === 'media' || ask.cap === 'media') return shown.cap === ask.cap && ask.media?.kind === shown.media?.kind && (!answer.allow || ask.media?.source === shown.media?.source);
    if (!answer.allow) return true;
    if ((ask.images && !shown.images) || (ask.webSearch && !shown.webSearch)) return false;
    return ask.choices.some((choice) => choice.provider === answer.provider && choice.available);
  });
}

/** The sentences under the title: what the page sends (text, or text and images), and that the model may search the web. */
export function bodyKey(ask: Pick<GrantAskEvent, 'images' | 'webSearch'>): MessageKey {
  if (ask.webSearch) return ask.images ? 'grantBodyImagesSearch' : 'grantBodySearch';
  return ask.images ? 'grantBodyImages' : 'grantBody';
}

// ---- permissions.request("sample"): the same dialog, asked without a model call -----------------------------------

/** The ids of the asks this Shell made itself, for a page's `permissions.request("sample")`: no call waits on them. */
export const REQUEST_ASK_PREFIX = 'page-request:';

/** Whether an ask is one of this Shell's own (a page's `permissions.request`), answered here rather than by the daemon. */
export function isRequestAsk(ask: Pick<GrantAskEvent, 'ask'>): boolean {
  return ask.ask.startsWith(REQUEST_ASK_PREFIX);
}

/**
 * The dialog's choices as the daemon offers them for a call, from `models.list`: the agent apps first, then the key
 * sources; preselected, an app that can answer (never one allowed for one artifact only while another can), else the
 * default key source, else the first that can answer.
 */
export function choicesOfModels(models: Pick<ModelsListResponse, 'default' | 'providers' | 'harnesses'>): { choices: GrantChoice[]; preselect?: ProviderRef } {
  const harnesses: GrantChoice[] = (models.harnesses ?? []).map((h) => ({
    provider: h.provider,
    kind: 'harness',
    label: h.title,
    available: h.available,
    ...(h.reason ? { reason: h.reason } : {}),
    ...(h.note ? { note: h.note } : {}),
    ...(h.noteCode ? { noteCode: h.noteCode } : {}),
    ...(h.artifactOnly ? { artifactOnly: true } : {}),
    ...(h.way ? { way: h.way } : {}),
  }));
  const keys: GrantChoice[] = (models.providers ?? []).map((p) => {
    const unset = p.keyEnv && !p.keyEnv.set ? p.keyEnv.name : null;
    return { provider: p.name, kind: p.kind, label: p.label || p.name, host: p.host, available: !unset, ...(unset ? { reason: `${unset} is not set` } : {}) };
  });
  const choices = [...harnesses, ...keys];
  const preselect = preselectOf(harnesses, keys, models.default);
  return preselect ? { choices, preselect } : { choices };
}

/** The ask a page's `permissions.request("sample")` opens (call id `id`): the dialog a call would show. */
export function requestAskOf(
  id: string,
  artifact: { id: string; title: string },
  models: Pick<ModelsListResponse, 'default' | 'providers' | 'harnesses'>,
  images: boolean,
  webSearch = false,
): GrantAskEvent {
  const { choices, preselect } = choicesOfModels(models);
  return { type: 'grant/ask', ask: `${REQUEST_ASK_PREFIX}${id}`, artifactId: artifact.id, cap: 'sample', images, ...(webSearch ? { webSearch } : {}), title: artifact.title, choices, ...(preselect ? { preselect } : {}) };
}

/**
 * How an answer to a request ask is recorded: allowed, the tier recorded with the source (`grants.revoke` with
 * `provider`); "Don't allow" and closing record nothing (they hold for the view, as a call's decline does). The
 * artifact is named at every tier (an explicit answer: the daemon never says later that it started unasked); at the
 * artifact tier, `images` when the dialog said the page can send them; at every tier, `webSearch` when it said the
 * model can search the web.
 */
export function requestRecordOf(answer: GrantAnswer, target: { artifactId: string; typeId: string }, images = false, webSearch = false): GrantsRevokeRequest | null {
  if (!answer.allow) return null;
  const allowed = { artifactId: target.artifactId, provider: answer.provider, ...(webSearch ? { webSearch: true } : {}) };
  if (answer.scope === 'all') return { scope: 'all', ...allowed };
  if (answer.scope === 'type') return { scope: 'type', typeId: target.typeId, ...allowed };
  return { scope: 'artifact', ...allowed, ...(images ? { images: true } : {}) };
}

/** What the page hears after the person answered a request ask. */
export function requestStateOf(answer: GrantAnswer): 'granted' | 'prompt' | 'denied' {
  return answer.allow ? 'granted' : answer.dismissed ? 'prompt' : 'denied';
}

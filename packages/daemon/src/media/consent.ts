/**
 * The person's consent to a page's (or a type's own editor's) media calls: the same dialog and the same `grants.json`
 * as a page's `sample` calls, per artifact and kind.
 *
 * - `grants.json` `artifacts[id].media.allow[kind] = {source, at}` lets a call of that kind through while the same
 *   source answers; another source asks again. `media.denied` ("Don't allow") refuses every kind until the person
 *   changes it (the AI models panel), or allows a kind in a later dialog.
 * - With nothing recorded the call waits and `grant/ask` goes out with `cap: 'media'` and the kind, the source and
 *   whether it sends what it is given off this computer: every Shell showing the artifact opens the dialog, the first
 *   answer counts (`grants.answer`), and `grant/answered` closes the others. When no Shell shows the artifact, the
 *   call's stream also gets an `ask` line with the artifact's Shell address.
 * - One question per artifact, kind and source: calls that need it while it is open wait on it. Closing the dialog
 *   without answering refuses the waiting calls and records nothing.
 * - A Shell that knows only `cap: 'sample'` leaves a media ask alone: it neither shows it nor answers it.
 * - The agent's calls (`Artifact call media`) never ask: they have no `authorize`.
 */

import { randomBytes } from 'node:crypto';
import { OpenArtifactsError, type GrantAnsweredEvent, type GrantAskEvent, type MediaKind, type MediaStreamEvent } from '@openartifactsai/protocol';
import type { GrantStore } from '../models/grants.ts';
import { MediaFailure } from './command.ts';

/** The ids of media asks: `grants.answer` hands them here. */
export const MEDIA_ASK_PREFIX = 'media_';
/** How many answered or dropped ask ids are remembered, so a late second answer hears "already answered". */
const CLOSED_KEPT = 200;

/** What {@link MediaConsent} needs from the daemon. */
export interface MediaConsentOptions {
  grants: GrantStore;
  emit(event: GrantAskEvent | GrantAnsweredEvent): void;
  /** Whether a Shell may be showing the artifact (one that can open the dialog). */
  shellShowing(artifactId: string): boolean;
  /** The Shell page of an artifact, where the person can answer. */
  shellUrl(artifactId: string): string;
  log(line: string): void;
  now?: () => number;
}

/** The call asking. */
export interface MediaConsentCall {
  artifactId: string;
  /** The artifact's title, as the dialog names it. */
  title: string;
  /** For a page of a third-party type: the dialog's line saying so. */
  typeNotice?: string;
  /** Writes a line on the call's own stream. */
  stream?(event: MediaStreamEvent): void;
}

/** The source that would answer. */
export interface MediaConsentSource {
  kind: MediaKind;
  name: string;
  label: string;
  remote: boolean;
}

interface Waiter {
  resolve(): void;
  reject(error: unknown): void;
}

interface PendingAsk {
  event: GrantAskEvent;
  key: string;
  waiters: Set<Waiter>;
}

export class MediaConsent {
  readonly #o: MediaConsentOptions;
  readonly #asks = new Map<string, PendingAsk>();
  /** The open ask of each artifact, kind and source. */
  readonly #askOf = new Map<string, string>();
  readonly #closed: string[] = [];

  constructor(options: MediaConsentOptions) {
    this.#o = options;
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  /** Whether a call of `kind` with `source` would go ahead without a question (`granted`), is refused, or would ask. */
  state(artifactId: string, kind: MediaKind, source: string): 'granted' | 'denied' | 'prompt' {
    const media = this.#o.grants.read().artifacts?.[artifactId]?.media;
    if (media?.denied) return 'denied';
    return media?.allow?.[kind]?.source === source ? 'granted' : 'prompt';
  }

  /** Lets the call go ahead with `source`, asking the person first when nothing recorded allows it; throws `not_granted` or `cancelled`. */
  async authorize(call: MediaConsentCall, source: MediaConsentSource, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new MediaFailure('cancelled', 'The call was cancelled.');
    const state = this.state(call.artifactId, source.kind, source.name);
    if (state === 'granted') return;
    if (state === 'denied') {
      throw new MediaFailure('not_granted', 'The person does not allow this page to make media.', { fix: 'The person can change it in the AI models panel of the page.' });
    }
    const key = `${call.artifactId}\n${source.kind}\n${source.name}`;
    let id = this.#askOf.get(key);
    let ask = id ? this.#asks.get(id) : undefined;
    if (!ask) {
      id = `${MEDIA_ASK_PREFIX}${randomBytes(9).toString('base64url')}`;
      const event: GrantAskEvent = {
        type: 'grant/ask',
        ask: id,
        artifactId: call.artifactId,
        cap: 'media',
        media: { kind: source.kind, source: source.name, label: source.label, remote: source.remote },
        images: false,
        title: call.title,
        ...(call.typeNotice ? { typeNotice: call.typeNotice } : {}),
        choices: [],
      };
      ask = { event, key, waiters: new Set() };
      this.#asks.set(id, ask);
      this.#askOf.set(key, id);
      this.#o.emit(event);
    }
    const pending = ask;
    const askId = id!;
    call.stream?.({ t: 'wait', for: 'consent' });
    if (!this.#o.shellShowing(call.artifactId)) call.stream?.({ t: 'ask', url: this.#o.shellUrl(call.artifactId) });
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        pending.waiters.delete(waiter);
        // Nobody waits on the question any more: Shells close its dialog.
        if (!pending.waiters.size && this.#asks.get(askId) === pending) this.#close(askId, false);
        reject(new MediaFailure('cancelled', 'The call was cancelled.'));
      };
      const waiter: Waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      pending.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Whether an ask id is one of this service's (answered through `grants.answer`). */
  owns(ask: unknown): boolean {
    return typeof ask === 'string' && ask.startsWith(MEDIA_ASK_PREFIX);
  }

  /** The open questions (of one artifact): a Shell that connects late opens them. */
  pending(artifactId?: string): GrantAskEvent[] {
    return [...this.#asks.values()].map((a) => a.event).filter((e) => !artifactId || e.artifactId === artifactId);
  }

  /**
   * `grants.answer` for a media ask: allowing records the kind with the source asked about (and takes back a "Don't
   * allow" of the artifact), and lets the waiting calls go on; "Don't allow" records the refusal; closing the dialog
   * (`dismissed`) refuses the waiting calls and records nothing.
   */
  answer(request: { ask?: unknown; allow?: unknown; dismissed?: unknown }): { allowed: boolean; artifactId: string; what: string } {
    const id = typeof request.ask === 'string' ? request.ask : '';
    const ask = this.#asks.get(id);
    if (!ask) {
      if (this.#closed.includes(id)) throw new OpenArtifactsError('not_found', 'That question was answered already, or no call waits on it any more.');
      throw new OpenArtifactsError('not_found', `No question ${id || '(no ask id)'}.`);
    }
    if (typeof request.allow !== 'boolean') throw new OpenArtifactsError('invalid_argument', 'allow: true or false.');
    const { artifactId, media } = ask.event;
    const { kind, source } = media!;
    const at = new Date(this.#now()).toISOString();
    if (request.allow) {
      this.#o.grants.setMedia(artifactId, (m) => {
        m.allow = { ...m.allow, [kind]: { source, at } };
        delete m.denied;
      });
      this.#close(id, true);
      for (const waiter of ask.waiters) waiter.resolve();
      return { allowed: true, artifactId, what: `allowed ${artifactId} to make ${kind} with the media source ${source}` };
    }
    const dismissed = request.dismissed === true;
    if (!dismissed) {
      this.#o.grants.setMedia(artifactId, (m) => {
        m.denied = { at };
      });
    }
    this.#close(id, false);
    const why = dismissed ? 'The person closed the question without allowing it.' : 'The person did not allow this page to make media.';
    for (const waiter of ask.waiters) waiter.reject(new MediaFailure('not_granted', why));
    return { allowed: false, artifactId, what: `${dismissed ? 'closed the media question of' : 'did not allow'} ${artifactId} (${kind})` };
  }

  /**
   * The AI models panel took back the page's permission for `kind` (every kind, and a "Don't allow", without one): the
   * next call asks again. Answers whether anything changed.
   */
  forget(artifactId: string, kind?: MediaKind): boolean {
    let changed = false;
    this.#o.grants.setMedia(artifactId, (m) => {
      if (kind) {
        if (m.allow?.[kind]) {
          delete m.allow[kind];
          changed = true;
        }
        return;
      }
      if (m.allow && Object.keys(m.allow).length) changed = true;
      if (m.denied) changed = true;
      delete m.allow;
      delete m.denied;
    });
    return changed;
  }

  /** Drops an artifact's open questions (it was deleted, or changed under them): their calls are refused, saying `why`. */
  dropArtifact(artifactId: string, why = 'The artifact was deleted.'): void {
    for (const [id, ask] of [...this.#asks]) {
      if (ask.event.artifactId !== artifactId) continue;
      this.#close(id, false);
      for (const waiter of ask.waiters) waiter.reject(new MediaFailure('not_granted', why));
    }
  }

  #close(id: string, allowed: boolean): void {
    const ask = this.#asks.get(id);
    if (!ask) return;
    this.#asks.delete(id);
    if (this.#askOf.get(ask.key) === id) this.#askOf.delete(ask.key);
    this.#closed.push(id);
    if (this.#closed.length > CLOSED_KEPT) this.#closed.shift();
    this.#o.emit({ type: 'grant/answered', ask: id, artifactId: ask.event.artifactId, allowed });
  }
}

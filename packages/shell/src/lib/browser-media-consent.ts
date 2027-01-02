/**
 * On a site, the viewer's consent to a page's (or an editor's) media calls, kept in this browser: the same dialog and
 * the same rules as on a computer (the daemon's `media/consent.ts`), over the permissions this browser keeps for the
 * account (`oa.grants.v1:<account>`, beside a page's `sample` permissions).
 *
 * - `artifacts[id].media.allow[kind] = {source, at}` lets a call of that kind through while the same source answers;
 *   another source asks again. `media.denied` ("Don't allow") refuses every kind until the viewer changes it.
 * - With nothing recorded the call waits and `grant/ask` goes out with `cap: 'media'`: this Shell opens the dialog and
 *   the answer comes back through `grants.answer` (an ask id starting `media_`).
 * - One question per artifact, kind and source; closing the dialog refuses the waiting calls and records nothing.
 */

import { OpenArtifactsError, type GrantAnsweredEvent, type GrantAskEvent, type GrantsFile, type MediaArtifactGrants, type MediaKind } from '@openartifactsai/protocol';

/** The ids of media asks: `grants.answer` hands them here. */
export const MEDIA_ASK_PREFIX = 'media_';
const CLOSED_KEPT = 200;

/** A refusal or cancellation, with its code. */
export class MediaConsentFailure extends Error {
  readonly code: 'not_granted' | 'cancelled';
  constructor(code: 'not_granted' | 'cancelled', message: string) {
    super(message);
    this.code = code;
  }
}

/** Where the permissions are kept. */
export interface MediaGrantsStore {
  read(): GrantsFile;
  write(file: GrantsFile): void;
}

/** What {@link BrowserMediaConsent} needs. */
export interface BrowserMediaConsentOptions {
  grants: MediaGrantsStore;
  emit(event: GrantAskEvent | GrantAnsweredEvent): void;
  now?: () => number;
}

/** The source that would answer. */
export interface MediaConsentSource {
  kind: MediaKind;
  name: string;
  label: string;
  remote: boolean;
}

interface PendingAsk {
  event: GrantAskEvent;
  key: string;
  waiters: Set<{ resolve(): void; reject(error: unknown): void }>;
}

const randomId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');

/** One artifact's media entry changed in place, written back (an empty entry goes). */
export function setMediaGrants(file: GrantsFile, artifactId: string, change: (media: MediaArtifactGrants) => void): GrantsFile {
  const artifacts = { ...file.artifacts };
  const entry = { ...artifacts[artifactId] };
  const media: MediaArtifactGrants = JSON.parse(JSON.stringify(entry.media ?? {}));
  change(media);
  if (media.allow && !Object.keys(media.allow).length) delete media.allow;
  if (media.sources && !Object.keys(media.sources).length) delete media.sources;
  if (Object.keys(media).length) entry.media = media;
  else delete entry.media;
  if (Object.keys(entry).length) artifacts[artifactId] = entry;
  else delete artifacts[artifactId];
  return { ...file, artifacts };
}

export class BrowserMediaConsent {
  readonly #o: BrowserMediaConsentOptions;
  readonly #asks = new Map<string, PendingAsk>();
  readonly #askOf = new Map<string, string>();
  readonly #closed: string[] = [];

  constructor(options: BrowserMediaConsentOptions) {
    this.#o = options;
  }

  #change(artifactId: string, change: (media: MediaArtifactGrants) => void): void {
    this.#o.grants.write(setMediaGrants(this.#o.grants.read(), artifactId, change));
  }

  /** The artifact's media entry. */
  entry(artifactId: string): MediaArtifactGrants {
    return this.#o.grants.read().artifacts?.[artifactId]?.media ?? {};
  }

  /** Whether a call of `kind` with `source` would go ahead (`granted`), is refused, or would ask. */
  state(artifactId: string, kind: MediaKind, source: string): 'granted' | 'denied' | 'prompt' {
    const media = this.entry(artifactId);
    if (media.denied) return 'denied';
    return media.allow?.[kind]?.source === source ? 'granted' : 'prompt';
  }

  /** Lets the call go ahead with `source`, asking first when nothing recorded allows it; rejects `not_granted` or `cancelled`. */
  async authorize(call: { artifactId: string; title: string; onWait?(): void }, source: MediaConsentSource, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new MediaConsentFailure('cancelled', 'The call was cancelled.');
    const state = this.state(call.artifactId, source.kind, source.name);
    if (state === 'granted') return;
    if (state === 'denied') throw new MediaConsentFailure('not_granted', 'You do not allow this page to make media.');
    const key = `${call.artifactId}\n${source.kind}\n${source.name}`;
    let id = this.#askOf.get(key);
    let ask = id ? this.#asks.get(id) : undefined;
    if (!ask) {
      id = `${MEDIA_ASK_PREFIX}${randomId()}`;
      const event: GrantAskEvent = {
        type: 'grant/ask',
        ask: id,
        artifactId: call.artifactId,
        cap: 'media',
        media: { kind: source.kind, source: source.name, label: source.label, remote: source.remote },
        images: false,
        title: call.title,
        choices: [],
      };
      ask = { event, key, waiters: new Set() };
      this.#asks.set(id, ask);
      this.#askOf.set(key, id);
      this.#o.emit(event);
    }
    const pending = ask;
    const askId = id!;
    call.onWait?.();
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (error: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      const onAbort = (): void => {
        pending.waiters.delete(waiter);
        if (!pending.waiters.size && this.#asks.get(askId) === pending) this.#close(askId, false);
        reject(new MediaConsentFailure('cancelled', 'The call was cancelled.'));
      };
      pending.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Whether an ask id is a media ask. */
  owns(ask: unknown): boolean {
    return typeof ask === 'string' && ask.startsWith(MEDIA_ASK_PREFIX);
  }

  /** The open questions (of one artifact). */
  pending(artifactId?: string): GrantAskEvent[] {
    return [...this.#asks.values()].map((a) => a.event).filter((e) => !artifactId || e.artifactId === artifactId);
  }

  /** `grants.answer` for a media ask (see the file's comment). */
  answer(request: { ask?: unknown; allow?: unknown; dismissed?: unknown }): { allowed: boolean; artifactId: string } {
    const id = typeof request.ask === 'string' ? request.ask : '';
    const ask = this.#asks.get(id);
    if (!ask) {
      if (this.#closed.includes(id)) throw new OpenArtifactsError('not_found', 'That question was answered already, or no call waits on it any more.');
      throw new OpenArtifactsError('not_found', `No question ${id || '(no ask id)'}.`);
    }
    if (typeof request.allow !== 'boolean') throw new OpenArtifactsError('invalid_argument', 'allow: true or false.');
    const { artifactId, media } = ask.event;
    const { kind, source } = media!;
    const at = new Date((this.#o.now ?? Date.now)()).toISOString();
    if (request.allow) {
      this.#change(artifactId, (m) => {
        m.allow = { ...m.allow, [kind]: { source, at } };
        delete m.denied;
      });
      this.#close(id, true);
      for (const waiter of ask.waiters) waiter.resolve();
      return { allowed: true, artifactId };
    }
    const dismissed = request.dismissed === true;
    if (!dismissed) this.#change(artifactId, (m) => void (m.denied = { at }));
    this.#close(id, false);
    const why = dismissed ? 'You closed the question without allowing it.' : 'You did not allow this page to make media.';
    for (const waiter of ask.waiters) waiter.reject(new MediaConsentFailure('not_granted', why));
    return { allowed: false, artifactId };
  }

  /** Takes back the artifact's permission for `kind` (every kind, and a "Don't allow", without one). */
  forget(artifactId: string, kind?: MediaKind): boolean {
    let changed = false;
    this.#change(artifactId, (m) => {
      if (kind) {
        if (m.allow?.[kind]) {
          delete m.allow[kind];
          changed = true;
        }
        return;
      }
      changed = !!(m.allow && Object.keys(m.allow).length) || !!m.denied;
      delete m.allow;
      delete m.denied;
    });
    return changed;
  }

  /** The artifact's own source of a kind (null: back to the default). */
  setSource(artifactId: string, kind: MediaKind, source: string | null): void {
    this.#change(artifactId, (m) => {
      const sources = { ...m.sources };
      if (source) sources[kind] = source;
      else delete sources[kind];
      m.sources = sources;
    });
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

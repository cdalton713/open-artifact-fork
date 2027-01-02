/**
 * The person's consent to a page's `sample` calls, as the gateway's host ({@link GatewayHost}): the daemon's on this
 * computer, and a site's Shell in the browser (with the viewer's own key). Where permissions are kept is the owner's
 * ({@link ConsentGrants}); everything said here is the same for both.
 *
 * - A recorded permission (`grants.json`, artifact → type → all) lets the call through with its source. A "not this
 *   page" denial refuses it. A recorded source that no longer exists asks again: it is never swapped for another one.
 * - With nothing recorded the call waits, and `grant/ask` goes out on the Library event stream: every Shell showing the
 *   artifact opens the dialog, the first answer counts (`grants.answer`), and `grant/answered` closes the others. When
 *   no Shell shows the artifact, the call's own stream also gets an `ask` line with the artifact's Shell address.
 * - One question at a time per artifact: calls that need one while it is open wait on it.
 * - "Don't allow" holds for the artifact, in memory only (a reload or a new view of the page does not reset it), until
 *   the person changes its permission ({@link ConsentHost.reset}: the AI models panel, a page's
 *   `permissions.request`, the settings). Closing the dialog without answering refuses the call too, opens no other
 *   dialog for the artifact for {@link SAMPLE_CONSENT_COOLDOWN_MS}, and an artifact whose dialog was closed
 *   {@link SAMPLE_CONSENT_MAX_DISMISSALS} times asks no more until then.
 * - A source that may be allowed for one artifact only ({@link ResolvedSource.artifactOnly}) is never preselected
 *   while another can answer, its dialog offers the artifact tier only, a wider answer is refused, and a `type` or
 *   `all` permission recorded with it asks again. So do the wider tiers that {@link ConsentHostOptions.scopesFor}
 *   leaves out (a site: an artifact the viewer does not own).
 * - A permission recorded with an identity (an MCP client's own name) asks again when the source answering now has
 *   another one.
 * - A call aborted while it waits stops waiting; a question nobody waits on any more is dropped (`grant/answered`).
 */

import {
  OpenArtifactsError,
  SAMPLE_CONSENT_COOLDOWN_MS,
  SAMPLE_CONSENT_MAX_DISMISSALS,
  type GrantAskEvent,
  type GrantChoice,
  type GrantScope,
  type GrantsAnswerRequest,
  type ProviderRef,
  type SampleGrantLookup,
  type SampleLibraryEvent,
  type SampleStreamEvent,
  type SampleUsageRecord,
} from '@openartifactsai/protocol';
import { cancelled, SampleFailure } from './failure.ts';
import type { GatewayHost, ResolvedSource, SampleCallContext } from './gateway.ts';

/** Where the person's permissions are kept: `grants.json` on this computer, a browser's storage on a site. */
export interface ConsentGrants {
  /** The permission that governs an artifact's `sample` calls. */
  lookup(artifactId: string, typeId: string, imagesDeclared: boolean, ownOnly?: boolean, webSearchDeclared?: boolean): SampleGrantLookup;
  /** Records "allowed, with this source" in a tier (with who answers, as the dialog showed it). */
  allow(scope: GrantScope, target: { artifactId: string; typeId: string }, provider: ProviderRef, imagesDeclared: boolean, who?: GrantWho, webSearchDeclared?: boolean): void;
}

/** Who answers, as a permission records it ({@link SampleGrant.identity}, `title`). */
export interface GrantWho {
  identity?: string;
  title?: string;
}

const ALL_SCOPES: readonly GrantScope[] = Object.freeze(['artifact', 'type', 'all']);

/** Who calls, as its owner hands it to the gateway: the gateway passes the same object back to its host. */
export interface ConsentCallContext extends SampleCallContext {
  /** The view the call comes from (the Type API's `view`): a decline holds for it. */
  view: string;
  /** The artifact's title, as the dialog names it. */
  title: string;
  /** For a page of a third-party type: the dialog's line saying so. */
  typeNotice?: string;
  /** Writes a line on the call's own stream (the Type API's NDJSON answer). */
  stream?: (event: SampleStreamEvent) => void;
  /** Set once the call may go ahead: the source, and whether a tier above the artifact let it through unasked. */
  started?: { provider: ProviderRef; source: string; firstUnasked?: Exclude<GrantScope, 'artifact'> };
  /** The app whose session owns the artifact: its Harness source is listed first. */
  owner?: { harness: string; session?: string | null; workspace?: string | null };
  /** The apps that opened a view of the artifact: listed after the owner's. */
  openers?: string[];
}

/** What {@link ConsentHost} needs from its owner. */
export interface ConsentHostOptions {
  grants: ConsentGrants;
  /** The key sources the dialog offers, and the one to preselect. */
  keyChoices(): { choices: GrantChoice[]; preselect?: ProviderRef };
  /** The source a recorded ref stands for now, or null when it no longer exists or cannot answer. */
  sourceOf(ref: ProviderRef, context?: ConsentCallContext): ResolvedSource | null;
  /** The Harness sources the dialog offers, in the order it lists them (default {@link harnessChoices}; a site has none). */
  harnessChoices?(context?: ConsentCallContext): GrantChoice[];
  /** The tiers the person may allow a call's artifact at (default all three; a site: the artifact only for one the viewer does not own). */
  scopesFor?(context: ConsentCallContext): readonly GrantScope[];
  /** Whether an artifact made a call before (the first call let through unasked is said once). */
  used(artifactId: string): boolean;
  /** Sends an event to the Shells (the Library event stream). */
  emit(event: SampleLibraryEvent): void;
  /** Whether a Shell may be showing the artifact (one that can open the dialog). */
  shellShowing(artifactId: string): boolean;
  /** The Shell page of an artifact, where the person can answer. */
  shellUrl(artifactId: string): string;
  /** The call may go ahead ({@link ConsentCallContext.started} is set). */
  started(context: ConsentCallContext): void;
  /** One usage record per call that reached a source. */
  record(record: SampleUsageRecord): void;
  log(line: string): void;
  now?: () => number;
  /** How long a closed dialog keeps the artifact from asking again, ms. Default {@link SAMPLE_CONSENT_COOLDOWN_MS}. */
  cooldownMs?: number;
  /** A new random id (an ask's); default 9 random bytes, base64url. */
  newId?: () => string;
}

/** `n` random bytes as base64url, from the web platform's `crypto`. */
function randomId(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface Waiter {
  context: ConsentCallContext;
  resolve(source: ResolvedSource): void;
  reject(error: unknown): void;
  /** Asks a question of its own: the one answered did not tell of all this call may do. */
  askAgain(): void;
}

interface PendingAsk {
  event: GrantAskEvent;
  typeId: string;
  imagesDeclared: boolean;
  webSearchDeclared: boolean;
  waiters: Set<Waiter>;
}

/** The Harness sources of a dialog when its owner names none ({@link ConsentHostOptions.harnessChoices}). */
export function harnessChoices(): GrantChoice[] {
  return [];
}

/**
 * The source a dialog preselects: an agent app that can answer, then the default key source, then the first that can
 * answer; a source that may be allowed for one artifact only ({@link GrantChoice.artifactOnly}) only when no other
 * can answer.
 */
export function preselectOf(harnesses: readonly GrantChoice[], keys: readonly GrantChoice[], defaultKey?: ProviderRef | null): ProviderRef | undefined {
  const choices = [...harnesses, ...keys];
  const open = (c: GrantChoice): boolean => c.available && !c.artifactOnly;
  const keyDefault = defaultKey ? keys.find((c) => c.provider === defaultKey && open(c)) : undefined;
  return (harnesses.find(open) ?? keyDefault ?? choices.find(open) ?? choices.find((c) => c.available))?.provider;
}

/** Who answers for a source, as its permission records it. */
function whoOf(source: ResolvedSource): GrantWho | undefined {
  if (!source.identity) return undefined;
  return { identity: source.identity, title: source.provider.describe().label };
}

/** How many answered or dropped ask ids are remembered, so a late second answer hears "already answered". */
const CLOSED_KEPT = 200;


export class ConsentHost implements GatewayHost {
  readonly #options: ConsentHostOptions;
  readonly #now: () => number;
  readonly #asks = new Map<string, PendingAsk>();
  /** The open ask of each artifact. */
  readonly #askOf = new Map<string, string>();
  readonly #closed: string[] = [];
  /** Artifacts whose dialog the person answered "Don't allow". */
  readonly #declined = new Set<string>();
  readonly #dismissals = new Map<string, number>();
  readonly #cooldownUntil = new Map<string, number>();
  readonly #firstNoted = new Set<string>();

  constructor(options: ConsentHostOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  async authorize(context: SampleCallContext, _call: { images: boolean }, onWait: () => void, signal: AbortSignal): Promise<ResolvedSource> {
    const c = context as ConsentCallContext;
    if (signal.aborted) throw cancelled();
    if (this.#declined.has(c.artifactId)) throw new SampleFailure('not_granted', 'The person did not allow this page to use a model.');
    const found = this.#options.grants.lookup(c.artifactId, c.typeId, c.imagesDeclared, false, c.webSearchDeclared);
    if (found.state === 'denied') throw new SampleFailure('not_granted', 'The person does not allow this page to use a model.');
    if (found.state === 'granted') {
      const source = this.#options.sourceOf(found.grant.provider, c);
      const refusal = source ? this.#grantRefusal(c, found.scope, found.grant, source) : null;
      if (refusal) this.#options.log(`sample: ${c.artifactId}: ${refusal}: asking again`);
      else if (source) {
        const tier = found.scope === 'artifact' ? undefined : found.scope;
        const unasked = !!tier && !this.#firstNoted.has(c.artifactId) && !this.#options.used(c.artifactId);
        if (tier) this.#firstNoted.add(c.artifactId);
        this.#go(c, source, unasked ? tier : undefined);
        return source;
      }
      if (!source) this.#options.log(`sample: ${c.artifactId} was allowed with ${found.grant.provider}, which no longer answers: asking again`);
    }
    return this.#ask(c, onWait, signal);
  }

  preview(context: SampleCallContext): ResolvedSource | null {
    const c = context as ConsentCallContext;
    const found = this.#options.grants.lookup(context.artifactId, context.typeId, context.imagesDeclared, false, context.webSearchDeclared);
    if (found.state === 'granted') {
      const source = this.#options.sourceOf(found.grant.provider, c);
      if (source && !this.#grantRefusal(c, found.scope, found.grant, source)) return source;
    }
    const { preselect } = this.#choices(c);
    return preselect ? this.#options.sourceOf(preselect, c) : null;
  }

  record(record: SampleUsageRecord): void {
    this.#options.record(record);
  }

  /** The tiers the person may allow the artifact of `context` at. */
  #scopes(context?: ConsentCallContext): readonly GrantScope[] {
    const said = context && this.#options.scopesFor ? this.#options.scopesFor(context) : ALL_SCOPES;
    return said.includes('artifact') ? said : ['artifact', ...said];
  }

  /** Why a recorded permission does not let this call through, or null (see the module comment). */
  #grantRefusal(c: ConsentCallContext, scope: GrantScope, grant: { identity?: string }, source: ResolvedSource): string | null {
    if (scope !== 'artifact' && !this.#scopes(c).includes(scope)) return `the ${scope} tier does not cover this artifact here`;
    if (scope !== 'artifact' && source.artifactOnly) return `${source.ref} may be allowed for one artifact at a time, not by the ${scope} tier`;
    if ((grant.identity ?? '') !== (source.identity ?? '') && (grant.identity || source.identity)) return `${source.ref} is answered by another app now (${source.identity || 'unnamed'}, allowed: ${grant.identity || 'unnamed'})`;
    return null;
  }

  /** The open questions: a Shell that connects late is sent them, and `grants.list` lists them. */
  pending(): GrantAskEvent[] {
    return [...this.#asks.values()].map((ask) => ask.event);
  }

  /**
   * `grants.answer`: the first answer to an ask counts. Allowing records the permission in the tier asked for and
   * lets every waiting call go on with the chosen source; anything else refuses them (see the module comment).
   */
  answer(request: Partial<GrantsAnswerRequest>): { allowed: boolean; artifactId: string } {
    const id = typeof request.ask === 'string' ? request.ask : '';
    const ask = this.#asks.get(id);
    if (!ask) {
      // `not_found` for both: a Shell closes its dialog on it.
      if (this.#closed.includes(id)) throw new OpenArtifactsError('not_found', 'That question was answered already, or no call waits on it any more.');
      throw new OpenArtifactsError('not_found', `No question ${id || '(no ask id)'}.`);
    }
    if (typeof request.allow !== 'boolean') throw new OpenArtifactsError('invalid_argument', 'allow: true or false.');
    const artifactId = ask.event.artifactId;
    if (request.allow) {
      const provider = typeof request.provider === 'string' && request.provider ? request.provider : ask.event.preselect;
      if (!provider) throw new OpenArtifactsError('invalid_argument', 'provider: the source chosen.');
      // A source the person added in the dialog (after the question went out) is as good as one it offered.
      const choice = this.#choices().choices.find((c) => c.provider === provider);
      if (choice && !choice.available) throw new OpenArtifactsError('invalid_argument', `provider: ${choice.label} cannot answer now${choice.reason ? ` (${choice.reason})` : ''}.`);
      const scope: GrantScope = request.scope ?? 'artifact';
      if (scope !== 'artifact' && scope !== 'type' && scope !== 'all') throw new OpenArtifactsError('invalid_argument', 'scope: artifact, type or all.');
      // The waiters are all of this artifact: the first one's context names it for a Harness source.
      const context = [...ask.waiters][0]?.context;
      const source = this.#options.sourceOf(provider, context);
      if (!source) throw new OpenArtifactsError('invalid_argument', `provider: there is no model source ${provider}.`);
      if (scope !== 'artifact' && !(ask.event.scopes ?? ALL_SCOPES).includes(scope)) throw new OpenArtifactsError('invalid_argument', `scope: this artifact may be allowed by itself only here (${scope} is not offered).`);
      if (scope !== 'artifact' && (source.artifactOnly || choice?.artifactOnly)) throw new OpenArtifactsError('invalid_argument', `scope: ${choice?.label ?? provider} may be allowed for this artifact only, not for ${scope === 'all' ? 'every artifact' : 'every artifact of its type'}.`);
      this.#options.grants.allow(scope, { artifactId, typeId: ask.typeId }, provider, ask.imagesDeclared, whoOf(source), ask.webSearchDeclared);
      // Asked and answered: the Shell need not say later that the page started unasked.
      this.#firstNoted.add(artifactId);
      this.#close(id, true);
      for (const waiter of ask.waiters) {
        // The page came to declare web search while the question was open: the person was not told of it.
        if (waiter.context.webSearchDeclared && !ask.webSearchDeclared) {
          waiter.askAgain();
          continue;
        }
        this.#go(waiter.context, source);
        waiter.resolve(source);
      }
      return { allowed: true, artifactId };
    }
    this.#close(id, false);
    if (request.dismissed === true) {
      this.#cooldownUntil.set(artifactId, this.#now() + (this.#options.cooldownMs ?? SAMPLE_CONSENT_COOLDOWN_MS));
      this.#dismissals.set(artifactId, (this.#dismissals.get(artifactId) ?? 0) + 1);
    } else {
      this.#declined.add(artifactId);
    }
    for (const waiter of ask.waiters) waiter.reject(new SampleFailure('not_granted', request.dismissed === true ? 'The person closed the dialog without allowing this page to use a model.' : 'The person did not allow this page to use a model.'));
    return { allowed: false, artifactId };
  }

  /**
   * The person answered for this artifact outside a call's dialog (its page's `permissions.request("sample")`, or a
   * change of source): as with a dialog's answer, the Shell need not say later that the page started unasked.
   */
  noted(artifactId: string): void {
    this.#firstNoted.add(artifactId);
    this.reset(artifactId);
  }

  /**
   * The person changed the artifact's permission outside a dialog (took it back, chose a source, answered its page's
   * `permissions.request`): a "Don't allow", the closed dialogs and their cooldown no longer hold.
   */
  reset(artifactId: string): void {
    this.#declined.delete(artifactId);
    this.#dismissals.delete(artifactId);
    this.#cooldownUntil.delete(artifactId);
  }

  /** Closes the artifact's open question, if it has one: its calls are refused, saying `why`. */
  dropAsk(artifactId: string, why: string): void {
    const askId = this.#askOf.get(artifactId);
    const ask = askId ? this.#asks.get(askId) : undefined;
    if (!askId || !ask) return;
    this.#close(askId, false);
    for (const waiter of ask.waiters) waiter.reject(new SampleFailure('not_granted', why));
  }

  /** Drops what an artifact's views were told (it was deleted). */
  forget(artifactId: string): void {
    this.dropAsk(artifactId, 'The artifact was deleted.');
    this.reset(artifactId);
    this.#firstNoted.delete(artifactId);
  }

  #go(context: ConsentCallContext, source: ResolvedSource, firstUnasked?: Exclude<GrantScope, 'artifact'>): void {
    context.started = { provider: source.ref, source: source.provider.describe().label, ...(firstUnasked ? { firstUnasked } : {}) };
    this.#options.started(context);
  }

  #choices(context?: ConsentCallContext): { choices: GrantChoice[]; preselect?: ProviderRef } {
    const keys = this.#options.keyChoices();
    const harnesses = this.#options.harnessChoices ? this.#options.harnessChoices(context) : harnessChoices();
    const choices = [...harnesses, ...keys.choices];
    const preselect = preselectOf(harnesses, keys.choices, keys.preselect);
    return preselect ? { choices, preselect } : { choices };
  }

  #ask(c: ConsentCallContext, onWait: () => void, signal: AbortSignal): Promise<ResolvedSource> {
    if ((this.#dismissals.get(c.artifactId) ?? 0) >= SAMPLE_CONSENT_MAX_DISMISSALS) {
      throw new SampleFailure('not_granted', 'The person closed the dialog for this page more than once: it asks no more until they change its permission in the AI models panel.');
    }
    let askId = this.#askOf.get(c.artifactId);
    let ask = askId ? this.#asks.get(askId) : undefined;
    if (!ask) {
      if ((this.#cooldownUntil.get(c.artifactId) ?? 0) > this.#now()) {
        throw new SampleFailure('not_granted', 'The person closed the dialog moments ago: this page is not asking again yet.');
      }
      askId = `ask_${this.#options.newId ? this.#options.newId() : randomId(9)}`;
      const { choices, preselect } = this.#choices(c);
      const scopes = this.#scopes(c);
      const event: GrantAskEvent = {
        type: 'grant/ask',
        ask: askId,
        artifactId: c.artifactId,
        cap: 'sample',
        images: c.imagesDeclared,
        ...(c.webSearchDeclared ? { webSearch: true } : {}),
        title: c.title,
        ...(c.typeNotice ? { typeNotice: c.typeNotice } : {}),
        choices,
        ...(preselect ? { preselect } : {}),
        ...(scopes.length < ALL_SCOPES.length ? { scopes: [...scopes] } : {}),
      };
      ask = { event, typeId: c.typeId, imagesDeclared: c.imagesDeclared, webSearchDeclared: c.webSearchDeclared === true, waiters: new Set() };
      this.#asks.set(askId, ask);
      this.#askOf.set(c.artifactId, askId);
      this.#options.emit(event);
    }
    const pending = ask;
    const id = askId!;
    return new Promise<ResolvedSource>((resolve, reject) => {
      const onAbort = (): void => {
        pending.waiters.delete(waiter);
        // Nobody waits on the question any more: Shells close its dialog.
        if (!pending.waiters.size && this.#asks.get(id) === pending) this.#close(id, false);
        reject(cancelled());
      };
      const waiter: Waiter = {
        context: c,
        resolve: (source) => {
          signal.removeEventListener('abort', onAbort);
          resolve(source);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
        askAgain: () => {
          signal.removeEventListener('abort', onAbort);
          resolve((async () => this.#ask(c, onWait, signal))());
        },
      };
      pending.waiters.add(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
      onWait();
      if (!this.#options.shellShowing(c.artifactId)) c.stream?.({ t: 'ask', url: this.#options.shellUrl(c.artifactId) });
    });
  }

  #close(id: string, allowed: boolean): void {
    const ask = this.#asks.get(id);
    if (!ask) return;
    this.#asks.delete(id);
    if (this.#askOf.get(ask.event.artifactId) === id) this.#askOf.delete(ask.event.artifactId);
    this.#closed.push(id);
    if (this.#closed.length > CLOSED_KEPT) this.#closed.shift();
    this.#options.emit({ type: 'grant/answered', ask: id, artifactId: ask.event.artifactId, allowed });
  }
}

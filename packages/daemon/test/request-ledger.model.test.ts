/**
 * What the pages send to the agent, followed through every way it can move, in random order: asked from a page, taken
 * by an attach, a tool call, a hook or an open poll, delivered live, put back, moved with the artifact when its owner
 * changes (adopt, assign, left without one), and settled when a turn ends. After each burst the same four things must
 * hold, whatever the order was:
 *
 * 1. Every request the daemon accepted is in exactly one place: an inbox, or a session's hands.
 * 2. The ledger says where: `waiting` for one in an inbox, `taken` or `done` for one a session has.
 * 3. One that waits is in the inbox of the session that owns its artifact now (the unowned inbox when none does).
 * 4. What the artifact's page hears (`waiting`, and each request by id) is the same as 1–3.
 *
 * Between those, without first letting the polling adapters come for what is kept for them:
 *
 * 5. A request no session has in its hands yet is `waiting`, wherever it is on its way (being merged, kept for an
 *    adapter's next poll, taken out to be delivered again). A turn that ends meanwhile does not make it done.
 *
 * And at the end, once every session that says when its turns end has ended one: nothing it took is still `taken`.
 *
 * 2026-12-03 (#120): each of these was broken on one path or another while every single path had its own test. A new
 * way for a message to move is added here as one more step; the checks stay as they are.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { artifactUrl, wakeItemsOf, type DaemonState, type InboxMessage, type SessionRef, type TypeApiPresence } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { sessionKeyOf } from '../src/store.ts';
import { UNOWNED_KEY } from '../src/wake.ts';

// A short merge window: more wakes are routed while something else moves.
process.env.OPEN_ARTIFACTS_WAKE_MERGE_MS = '2';

let daemon: Daemon;
let state: DaemonState;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

/** A small seeded generator (mulberry32): a failing run is run again from its seed. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Sent {
  /** The request's id, as the daemon answered it. */
  id: string;
  /** A word only this request's text has. */
  token: string;
  artifactId: string;
}

/** One run: its sessions, artifacts, what was sent and who holds what. */
class World {
  readonly workspace = tempDir('open-artifacts-model-ws-');
  readonly rand: () => number;
  readonly log: string[] = [];
  /** Sessions whose adapter polls: they say when a turn starts and ends. */
  readonly polling: SessionRef[];
  /** A session known by its hooks only, and one that only calls tools. */
  readonly hooked: SessionRef;
  readonly calling: SessionRef;
  readonly artifacts: string[] = [];
  readonly sent: Sent[] = [];
  /** Sends on their way. */
  readonly sending: Promise<void>[] = [];
  /** What each session has in its hands, by session key: the message texts. */
  readonly held = new Map<string, string[]>();
  /** The whole messages a session got (an attach or a poll gives them), to put back. */
  readonly whole = new Map<string, InboxMessage[]>();
  readonly attached = new Set<string>();
  readonly polls = new Map<string, { stop: AbortController; done: Promise<void> }>();
  readonly seed: number;
  private n = 0;

  constructor(seed: number) {
    this.seed = seed;
    this.rand = random(seed);
    const name = (kind: string): string => `${kind}-${seed}`;
    this.polling = [
      { harness: 'model-app', session: name('p1'), workspace: this.workspace },
      { harness: 'model-app', session: name('p2'), workspace: this.workspace },
    ];
    this.hooked = { harness: 'model-hooks', session: name('h1'), workspace: this.workspace };
    this.calling = { harness: 'model-app', session: name('t1'), workspace: this.workspace };
    for (let i = 0; i < 3; i += 1) {
      const owner = this.pick<SessionRef | null>([...this.sessions, null]);
      this.artifacts.push(daemon.store.create({ root: join(this.workspace, `a-${i}`), type: 'design', owner, title: `Model ${seed}.${i}` }).id);
    }
  }

  get sessions(): SessionRef[] {
    return [...this.polling, this.hooked, this.calling];
  }

  pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.rand() * from.length)]!;
  }

  private got(session: SessionRef, texts: readonly string[], whole: readonly InboxMessage[] = []): void {
    const key = sessionKeyOf(session)!;
    if (texts.length) this.held.set(key, [...(this.held.get(key) ?? []), ...texts]);
    if (whole.length) this.whole.set(key, [...(this.whole.get(key) ?? []), ...whole]);
  }

  private params(session: SessionRef): { harness: string; session: string; workspace: string } {
    return { harness: session.harness, session: session.session!, workspace: session.workspace! };
  }

  // ---- the steps ----

  /** The person asks from an artifact's page. Not awaited: the wake is routed while other steps run. */
  send(): void {
    const artifactId = this.pick(this.artifacts);
    const token = `REQ${this.seed}x${++this.n}.`;
    this.log.push(`send ${token} -> ${artifactId}`);
    this.sending.push(
      (async () => {
        const response = await fetch(`${state.url}/api/open-artifacts.artifacts.ask`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: state.url },
          body: JSON.stringify({ id: artifactId, text: `Please ${token}` }),
        });
        const answer = (await response.json()) as { via?: string; id?: string };
        if (response.status !== 200 || !answer.id || answer.via === 'failed' || answer.via === 'dropped') return;
        this.sent.push({ id: answer.id, token, artifactId });
      })(),
    );
  }

  attach(session: SessionRef, status: 'idle' | 'running' = 'idle'): void {
    this.log.push(`attach ${session.session} ${status}`);
    const { inbox } = daemon.harnesses.pollAttach({ ...this.params(session), status });
    this.attached.add(sessionKeyOf(session)!);
    this.got(session, inbox.map((m) => m.text), inbox);
  }

  detach(session: SessionRef): void {
    this.log.push(`detach ${session.session}`);
    this.closePoll(session);
    daemon.harnesses.pollDetach(this.params(session));
    this.attached.delete(sessionKeyOf(session)!);
  }

  /** A long poll left open: a wake that comes meanwhile is handed to it. */
  openPoll(session: SessionRef): void {
    const key = sessionKeyOf(session)!;
    if (!this.attached.has(key) || this.polls.has(key)) return;
    this.log.push(`poll ${session.session}`);
    const stop = new AbortController();
    const done = daemon.harnesses.pollWait({ ...this.params(session), timeoutMs: 20_000 }, stop.signal).then(({ messages }) => {
      this.polls.delete(key);
      this.got(session, messages.map((m) => m.text), messages);
    });
    this.polls.set(key, { stop, done });
  }

  closePoll(session: SessionRef): void {
    this.polls.get(sessionKeyOf(session)!)?.stop.abort();
  }

  status(session: SessionRef, status: 'idle' | 'running'): void {
    if (!this.attached.has(sessionKeyOf(session)!)) return;
    this.log.push(`status ${session.session} ${status}`);
    daemon.harnesses.pollStatus({ ...this.params(session), status });
  }

  async toolCall(session: SessionRef): Promise<void> {
    this.log.push(`tool call ${session.session}`);
    const result = await daemon.tools.call('Artifact', { action: 'list' }, session);
    this.got(session, (result.messages as string[] | undefined) ?? []);
  }

  async hook(session: SessionRef, event = 'UserPromptSubmit'): Promise<void> {
    this.log.push(`hook ${event} ${session.session}`);
    const response = await fetch(`${state.url}/api/open-artifacts.hook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ ...this.params(session), pids: [], event }),
    });
    assert.equal(response.status, 200);
    this.got(session, ((await response.json()) as { messages: string[] }).messages);
  }

  /** The session's adapter puts back one message it took and could not hand on. */
  giveBack(session: SessionRef): void {
    const key = sessionKeyOf(session)!;
    const whole = this.whole.get(key) ?? [];
    const message = whole.shift();
    if (!message) return;
    this.log.push(`give back ${session.session}: ${message.text.match(/REQ\S+/)?.[0]}`);
    const held = this.held.get(key) ?? [];
    held.splice(held.indexOf(message.text), 1);
    daemon.inbox.giveBack(key, [message]);
  }

  async adopt(session: SessionRef): Promise<void> {
    const id = this.pick(this.artifacts);
    this.log.push(`adopt ${id} by ${session.session}`);
    const result = await daemon.tools.call('Artifact', { action: 'adopt', url: artifactUrl(id) }, session);
    this.got(session, (result.messages as string[] | undefined) ?? []);
  }

  /** The artifact is left without an owner (its session's workspace was removed, say). */
  orphan(): void {
    const id = this.pick(this.artifacts);
    this.log.push(`orphan ${id}`);
    daemon.store.update(id, { owner: null });
  }

  /** The person hands an artifact nobody owns to a session that is online. */
  async assign(session: SessionRef): Promise<void> {
    const key = sessionKeyOf(session)!;
    const id = this.artifacts.find((a) => !daemon.store.get(a)?.owner);
    if (!id || !this.attached.has(key)) return;
    this.log.push(`assign ${id} to ${session.session}`);
    const response = await fetch(`${state.url}/api/open-artifacts.artifacts.assign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: state.url },
      body: JSON.stringify({ id, session: key }),
    });
    assert.equal(response.status, 200, await response.clone().text());
  }

  async step(): Promise<void> {
    const r = this.rand();
    const poller = this.pick(this.polling);
    const anyone = this.pick(this.sessions);
    if (r < 0.3) return this.send();
    if (r < 0.38) return this.attach(poller, this.rand() < 0.3 ? 'running' : 'idle');
    if (r < 0.43) return this.detach(poller);
    if (r < 0.5) return this.openPoll(poller);
    if (r < 0.54) return this.closePoll(poller);
    if (r < 0.62) return this.status(poller, this.rand() < 0.5 ? 'running' : 'idle');
    if (r < 0.7) return this.toolCall(anyone);
    if (r < 0.76) return this.hook(this.hooked);
    if (r < 0.82) return this.giveBack(poller);
    if (r < 0.9) return this.adopt(anyone);
    if (r < 0.95) return this.orphan();
    return this.assign(poller);
  }

  // ---- the checks ----

  /** Lets what is on its way arrive, and takes what waits in the pollers' own queues into their hands. */
  async settle(): Promise<void> {
    await Promise.all(this.sending.splice(0));
    // An assign or a put-back delivers what waited one by one: give those a moment too.
    await new Promise((done) => setTimeout(done, 15));
    for (const session of this.polling) {
      const key = sessionKeyOf(session)!;
      if (!this.attached.has(key)) continue;
      this.closePoll(session);
      await this.polls.get(key)?.done;
      const stop = new AbortController();
      const drained = daemon.harnesses.pollWait({ ...this.params(session), timeoutMs: 1000 }, stop.signal);
      stop.abort();
      const { messages } = await drained;
      this.got(session, messages.map((m) => m.text), messages);
    }
  }

  /**
   * 5. What no session has yet is `waiting`. Unlike {@link check} this does not empty the pollers' queues first: a
   * wake kept for an adapter that has not polled is exactly what it looks at.
   */
  async checkOnTheWay(): Promise<void> {
    await Promise.all(this.sending.splice(0));
    // An open poll that was handed a message resolves in a moment.
    await new Promise((done) => setTimeout(done, 15));
    for (const item of this.sent) {
      if ([...this.held.values()].some((texts) => texts.some((text) => text.includes(item.token)))) continue;
      const entry = daemon.requests.of(item.artifactId).find((e) => e.id === item.id);
      if (!entry) this.fail(`${item.token} (${item.id}) is not in the ledger, and no session has it`);
      if (entry.state !== 'waiting') this.fail(`${item.token} is with no session yet, and the ledger says ${entry.state}`);
    }
  }

  private fail(what: string): never {
    assert.fail(`${what}\nseed ${this.seed}:\n  ${this.log.join('\n  ')}`);
  }

  async check(): Promise<void> {
    await this.settle();
    const keys = [...this.sessions.map((s) => sessionKeyOf(s)!), sessionKeyOf({ harness: 'model-app', session: null, workspace: this.workspace })!, sessionKeyOf({ harness: 'model-hooks', session: null, workspace: this.workspace })!, UNOWNED_KEY];
    const inboxes = new Map(keys.map((key) => [key, daemon.inbox.peek(key)]));
    const mine = new Set(this.artifacts);
    for (const item of this.sent) {
      const where: string[] = [];
      for (const [key, messages] of inboxes) for (const m of messages) if (m.text.includes(item.token)) where.push(`inbox ${key}`);
      for (const [key, texts] of this.held) for (const text of texts) if (text.includes(item.token)) where.push(`held by ${key}`);
      // 1. In exactly one place.
      if (where.length !== 1) this.fail(`${item.token} (${item.id}) is in ${where.length} places: ${where.join(', ') || 'nowhere'}`);
      // 2. The ledger says where.
      const entry = daemon.requests.of(item.artifactId).find((e) => e.id === item.id);
      if (!entry) this.fail(`${item.token} (${item.id}) is not in the ledger; it is in ${where[0]}`);
      const waits = where[0]!.startsWith('inbox');
      if (waits ? entry.state !== 'waiting' : entry.state !== 'taken' && entry.state !== 'done') this.fail(`${item.token} is in ${where[0]} and the ledger says ${entry.state}`);
    }
    // 3. What waits for an artifact's owner is with the session that owns it now.
    for (const [key, messages] of inboxes) {
      for (const m of messages) {
        if (!m.artifactId || !mine.has(m.artifactId) || !wakeItemsOf(m).length) continue;
        const owner = sessionKeyOf(daemon.store.get(m.artifactId)?.owner) ?? UNOWNED_KEY;
        if (key !== owner) this.fail(`a request of ${m.artifactId} waits in ${key}; its owner is ${owner}`);
      }
    }
    // 4. What the page hears.
    for (const id of this.artifacts) {
      const response = await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } });
      const presence = (await response.json()) as TypeApiPresence;
      const waiting = [...inboxes.values()].flat().filter((m) => m.artifactId === id).flatMap((m) => wakeItemsOf(m)).length;
      if (presence.waiting !== waiting) this.fail(`the page of ${id} hears ${presence.waiting} waiting; ${waiting} wait in the inboxes`);
      const listed = (presence.requests ?? []).filter((r) => r.state === 'waiting').length;
      if (listed !== waiting) this.fail(`the page of ${id} is told of ${listed} waiting by id; ${waiting} wait in the inboxes`);
    }
  }

  /** Every polling session takes what waits for it and ends a turn: nothing it took may still be `taken`. */
  async end(): Promise<void> {
    await this.settle();
    for (const session of this.polling) {
      this.attach(session, 'running');
      this.status(session, 'idle');
    }
    // The hook that runs when the agent stops hands over what waits (the turn goes on with it); the next has nothing
    // to hand over, and the turn ends.
    await this.hook(this.hooked, 'Stop');
    await this.hook(this.hooked, 'Stop');
    await this.check();
    const settled = new Set([...this.polling, this.hooked].map((s) => sessionKeyOf(s)!));
    for (const item of this.sent) {
      const holder = [...this.held].find(([, texts]) => texts.some((text) => text.includes(item.token)))?.[0];
      if (!holder || !settled.has(holder)) continue;
      const entry = daemon.requests.of(item.artifactId).find((e) => e.id === item.id)!;
      if (entry.state !== 'done') this.fail(`${item.token} was taken by ${holder}, whose turn ended, and is still ${entry.state}`);
    }
    for (const session of this.polling) this.detach(session);
  }
}

const SEEDS = Number(process.env.OPEN_ARTIFACTS_MODEL_SEEDS) || 40;
const FIRST = Number(process.env.OPEN_ARTIFACTS_MODEL_SEED) || 1;

test(`requests stay in one place, with their artifact's owner, and the ledger says where (${SEEDS} random runs)`, async () => {
  let sent = 0;
  for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
    const world = new World(seed);
    for (let i = 0; i < 40; i += 1) {
      await world.step();
      if (i % 6 === 2) await world.checkOnTheWay();
      if (i % 6 === 5) await world.check();
    }
    await world.end();
    sent += world.sent.length;
  }
  assert.ok(sent > SEEDS * 5, `the runs sent requests (${sent})`);
});

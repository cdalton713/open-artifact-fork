/**
 * Opening an app with the message that hands it an artifact filled in (`app-links.ts`, `artifacts.start` with a
 * `link:` id): the links come from profiles on disk only, are offered only while this computer has an app for them and
 * only to a page on this computer, and what they open changes nothing until a session adopts the artifact.
 */

import { tempDir, TEST_HOME } from './helpers.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { ArtifactView, DaemonState, HarnessesResponse, InboxMessage, ShellBoot, StartSessionResult } from '@openartifactsai/protocol';
import { defaultContext } from '../src/agent-apps/context.ts';
import { hasOpenArtifacts } from '../src/agent-apps/ready.ts';
import { AppLinks, linkMessage, linkStarterOf, linkUrl } from '../src/app-links.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { linksOf, sanitizeAdapterProfile, shippedProfilesDir, validLinks } from '../src/harness-profiles.ts';
import { waitingStartRequest } from '../src/start-request.ts';

const SHIPPED = shippedProfilesDir();
const LINK = { id: 'desktop', title: 'Claude Desktop', url: 'claude://code/new?q=${text}', maxChars: 14_000 };

describe('a profile\'s links', () => {
  test('one address of the app\'s own scheme, with the message once in its query', () => {
    assert.deepEqual(validLinks([LINK]), [LINK]);
    assert.deepEqual(validLinks([{ ...LINK, maxChars: undefined, url: 'codex://new?mode=x&prompt=${text}&a=1' }]), [{ id: 'desktop', title: 'Claude Desktop', url: 'codex://new?mode=x&prompt=${text}&a=1' }]);
    for (const url of [
      'https://example.com/?q=${text}',
      'file://x?q=${text}',
      'javascript://x?q=${text}',
      'open-artifacts://x?q=${text}',
      'claude://code/new',
      'claude://code/${text}?q=1',
      'claude://code/new?q=${text}&r=${text}',
      'claude://code/new?q=${session}',
      'claude://code/new?q=${text} --x',
      'claude://code/new?q="${text}"',
      '-claude://code/new?q=${text}',
    ]) assert.equal(validLinks([{ ...LINK, url }]), null, url);
    assert.equal(validLinks([]), null);
    assert.equal(validLinks([LINK, LINK]), null, 'two of one name');
    assert.equal(validLinks([{ ...LINK, id: 'Desk top' }]), null);
    assert.equal(validLinks([{ ...LINK, title: '' }]), null);
    assert.equal(validLinks([{ ...LINK, maxChars: 10 }]), null);
  });

  test('the shipped ones: Claude Desktop, Claude Code in a terminal and Codex', () => {
    const had = process.env.OPEN_ARTIFACTS_HARNESS_PROFILES;
    process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = SHIPPED;
    try {
      assert.deepEqual(linksOf('claude-code').map((l) => [l.id, l.url]), [['desktop', 'claude://code/new?q=${text}'], ['terminal', 'claude-cli://open?q=${text}']]);
      assert.deepEqual(linksOf('codex').map((l) => [l.id, l.url]), [['desktop', 'codex://new?prompt=${text}']]);
    } finally {
      if (had === undefined) delete process.env.OPEN_ARTIFACTS_HARNESS_PROFILES;
      else process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = had;
    }
  });

  test('never one an adapter reported', () => {
    const { profile, dropped } = sanitizeAdapterProfile({ title: 'Some app', link: [LINK] });
    assert.equal(profile.link, undefined);
    assert.ok(dropped.includes('link'));
    const dir = join(TEST_HOME, 'harnesses');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'told-app.json'), JSON.stringify({ name: 'told-app', title: 'Told', source: 'adapter', link: [LINK] }));
    const lines: string[] = [];
    assert.deepEqual(linksOf('told-app', (line) => lines.push(line)), []);
    assert.match(lines.join('\n'), /never opened/);
    writeFileSync(join(dir, 'own-app.json'), JSON.stringify({ name: 'own-app', title: 'Own', link: [LINK] }));
    assert.deepEqual(linksOf('own-app'), [LINK]);
  });
});

describe('the message and its address', () => {
  test('any text comes back whole from the address', () => {
    const text = '第一行 100% & = # + "quoted" \'single\'\n$& $1 ${text} /slash\\ 😀';
    const url = new URL(linkUrl(LINK, text));
    assert.equal(url.searchParams.get('q'), text);
    assert.deepEqual([...url.searchParams.keys()], ['q']);
  });

  test('starts with one short line of names, never with a slash', () => {
    const text = linkMessage({ type: '/evil\ntemplate\u202e  name', title: `${'长'.repeat(200)}` }, ['take it', null, '  ']);
    const [lead, blank, ...rest] = text.split('\n');
    assert.match(lead!, /^Open Artifacts · \/evil template name · 长+…$/);
    assert.ok(Array.from(lead!).length < 170);
    assert.equal(blank, '');
    assert.deepEqual(rest, ['take it']);
    assert.equal(linkMessage({ type: 'Brief', title: 'Brief' }, ['x']), 'Open Artifacts · Brief\n\nx');
  });

  test('ids name a harness and its link', () => {
    assert.deepEqual(linkStarterOf('link:claude-code:desktop'), { harness: 'claude-code', link: 'desktop' });
    for (const id of ['link:claude-code', 'link::desktop', 'link:a:b:c', 'profile:claude-code', 'link:']) assert.equal(linkStarterOf(id), null, id);
  });
});

describe('which apps are offered', () => {
  const two = { ready: () => true, harnesses: () => ['claude-code', 'codex'], linksOf: (name: string) => (name === 'codex' ? [{ id: 'desktop', title: 'Codex', url: 'codex://new?prompt=${text}' }] : [LINK, { id: 'terminal', title: 'Terminal', url: 'claude-cli://open?q=${text}' }]) };

  test('only those with an app here, asked once while the answer is fresh', async () => {
    let asked = 0;
    let now = 0;
    const links = new AppLinks({ ...two, env: {}, now: () => now, handled: async (schemes) => { asked += 1; return new Set(schemes.filter((s) => s !== 'claude-cli')); } });
    const [first, again] = await Promise.all([links.starters(), links.starters()]);
    assert.deepEqual(first, [
      { id: 'link:claude-code:desktop', harness: 'claude-code', title: 'Claude Desktop', models: false, mode: 'link' },
      { id: 'link:codex:desktop', harness: 'codex', title: 'Codex', models: false, mode: 'link' },
    ]);
    assert.deepEqual(again, first);
    assert.equal(await links.find('link:claude-code:terminal'), null, 'no app for it here');
    assert.equal((await links.find('link:codex:desktop'))?.title, 'Codex');
    assert.equal(asked, 1);
    now = 61_000;
    assert.deepEqual((await links.starters(new Set(['claude-code']))).map((s) => s.id), ['link:codex:desktop']);
    assert.equal(asked, 2);
  });

  test('the first to open a new session in: the harness\'s own, else one that has Open Artifacts', async () => {
    const links = (ready: (name: string) => boolean | null) => new AppLinks({ ...two, ready, env: {}, handled: async (schemes) => new Set(schemes.filter((s) => s !== 'claude-cli')) });
    assert.equal((await links(() => null).first('codex'))?.title, 'Codex');
    assert.equal(await links(() => true).first('cursor'), null, 'not another app for a session that has one');
    assert.equal((await links((name) => name === 'codex').first(null))?.title, 'Codex');
    assert.equal(await links(() => null).first(null), null, 'an app that may lack it is not picked for the person');
    assert.equal((await links(() => null).first(null, new Set(['claude-code'])))?.title, 'Claude Desktop', 'but one with a session here has it');
  });

  test('a slow or failing look-up leaves them out and does not hold the answer', async () => {
    let answer: (found: Set<string>) => void = () => undefined;
    const slow = new AppLinks({ ...two, env: {}, handled: () => new Promise((done) => { answer = done; }) });
    assert.deepEqual(await slow.starters(new Set(), new Set(), 20), []);
    answer(new Set(['codex']));
    assert.deepEqual((await slow.starters()).map((s) => s.id), ['link:codex:desktop']);
    const broken = new AppLinks({ ...two, env: {}, handled: async () => { throw new Error('no such tool'); } });
    assert.deepEqual(await broken.starters(), []);
  });

  test('an app without the plugin is marked, unless it cannot be told or a session of it was heard from', async () => {
    const marked = async (ready: (harness: string) => boolean | null, connected?: Set<string>): Promise<string[]> => {
      const links = new AppLinks({ ...two, ready, env: {}, handled: async (schemes) => new Set(schemes) });
      return (await links.starters(new Set(), connected)).filter((s) => s.pluginMissing).map((s) => s.id);
    };
    assert.deepEqual(await marked((harness) => harness === 'codex'), ['link:claude-code:desktop', 'link:claude-code:terminal']);
    assert.deepEqual(await marked(() => false, new Set(['claude-code'])), ['link:codex:desktop']);
    assert.deepEqual(await marked(() => null), []);
  });

  test('whether an app has it is read from its own files: the plugin turned on, or a copy of the skill', () => {
    const home = tempDir('open-artifacts-ready-');
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), text);
    };
    const ctx = defaultContext({ userHome: home, home: join(home, 'oa'), env: {} });
    assert.equal(hasOpenArtifacts('no-such-app', ctx), null, 'nothing knows where it keeps its plugins');
    assert.equal(hasOpenArtifacts('claude-code', ctx), false);
    assert.equal(hasOpenArtifacts('codex', ctx), false);

    const plugin = join(home, 'plugin');
    put('plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'open-artifacts', version: '1.0.0' }));
    put('.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'open-artifacts@open-artifacts': [{ scope: 'user', installPath: plugin, version: '1.0.0' }] } }));
    put('.claude/plugins/known_marketplaces.json', JSON.stringify({ 'open-artifacts': { source: { source: 'directory', path: plugin } } }));
    assert.equal(hasOpenArtifacts('claude-code', ctx), true);
    assert.equal(hasOpenArtifacts('codex', ctx), false, 'one app\'s plugin is not another\'s');
    put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'open-artifacts@open-artifacts': false } }));
    assert.equal(hasOpenArtifacts('claude-code', ctx), false, 'turned off');

    const had = process.env.OPEN_ARTIFACTS_HARNESS_PROFILES;
    process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = SHIPPED;
    try {
      put('.agents/skills/open-artifacts/vendor/runtime.json', JSON.stringify({ version: '1.0.0' }));
      assert.equal(hasOpenArtifacts('codex', ctx), true, 'the skill alone will do');
      assert.equal(hasOpenArtifacts('claude-code', ctx), false, 'not from a folder the app does not read');
      put('.claude/skills/open-artifacts/vendor/runtime.json', JSON.stringify({ version: '1.0.0' }));
      assert.equal(hasOpenArtifacts('claude-code', ctx), true);
    } finally {
      if (had === undefined) delete process.env.OPEN_ARTIFACTS_HARNESS_PROFILES;
      else process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = had;
    }
  });

  test('none when they are turned off, and nothing is opened then', async () => {
    const off = new AppLinks({ ...two, env: { OPEN_ARTIFACTS_APP_LINKS: 'off' }, handled: async (s) => new Set(s), open: async () => assert.fail('opened') });
    assert.deepEqual(await off.starters(), []);
    assert.equal(await off.open(LINK, 'x'), false);
  });
});

// ---- the daemon ----

const profiles = tempDir('open-artifacts-link-profiles-');
writeFileSync(join(profiles, 'fakeapp.json'), JSON.stringify({ name: 'fakeapp', title: 'Fake App', agentName: 'Fake', link: [{ id: 'desktop', title: 'Fake Desktop', url: 'fakeapp://new?q=${text}', maxChars: 2_000 }] }));
const userTypes = process.env.OPEN_ARTIFACTS_USER_TYPES!;
const work = tempDir('open-artifacts-link-ws-');

let daemon: Daemon;
let state: DaemonState;
let opened: string[] = [];
let opens = true;
let n = 0;

const auth = (): Record<string, string> => ({ Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' });
const url = (route: string): string => `http://127.0.0.1:${state.port}/api/open-artifacts.${route}`;
async function call(route: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(url(route), { method: body === undefined ? 'GET' : 'POST', headers: { ...auth(), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
}
/** A call as a browser that reached the daemon by another address sends it (`fetch` does not let one set `Host`). */
const callAs = (host: string, route: string, body?: unknown): Promise<{ status: number; body: any }> =>
  new Promise((done, fail) => {
    const req = request(url(route), { method: body === undefined ? 'GET' : 'POST', headers: { ...auth(), Host: host } }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk)).on('end', () => done({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on('error', fail).end(body === undefined ? undefined : JSON.stringify(body));
  });
const starters = async (): Promise<HarnessesResponse['starters']> => ((await call('harnesses')).body as HarnessesResponse).starters;
const session = (id: string) => ({ harness: 'fakeapp', session: id, workspace: work });
const adopt = (id: string, by: string) => daemon.tools.call('Artifact', { action: 'adopt', url: `open-artifacts://artifact/${id}` }, session(by));
async function made(start = true): Promise<ArtifactView> {
  const res = await call('artifacts.create', { type: 'brief-kit', title: `Brief ${++n}`, folder: join(work, `brief-${n}`), ...(start ? { start: { values: { subject: 'Tides' } } } : {}) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const message = (at = -1): string => new URL(opened.at(at)!).searchParams.get('q')!;

before(async () => {
  process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;
  const dir = join(userTypes, 'brief-kit');
  mkdirSync(join(dir, 'starter'), { recursive: true });
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ slug: 'brief-kit', uid: randomUUID(), name: 'Brief kit', title: 'Brief kit', description: 'A one-page brief.', version: '1.0.0', skill: 'SKILL.md', base: 'page', intents: ['brief'], inputs: [{ id: 'subject', label: 'Subject', type: 'text', required: true }], templates: [{ id: 'short', name: 'Short', prompt: 'A short brief on {{subject}}.' }] }));
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: brief-kit\ndescription: A one-page brief.\n---\n\n# Brief kit\n');
  writeFileSync(join(dir, 'starter', 'index.html'), '<!doctype html><title>Brief</title><p>brief</p>\n');
  const appLinks = new AppLinks({ env: {}, handled: async (schemes) => new Set(schemes), harnesses: () => ['fakeapp'], open: async (link) => { opened.push(link); return opens; } });
  daemon = await startDaemon({ port: 0, quiet: true, appLinks });
  state = (await readDaemon())!;
});
after(async () => {
  await daemon?.close();
  delete process.env.OPEN_ARTIFACTS_HARNESS_PROFILES;
});

test('the app opens with a short message, and the request waits until a session adopts the artifact', async () => {
  opened = [];
  assert.deepEqual(await starters(), [{ id: 'link:fakeapp:desktop', harness: 'fakeapp', title: 'Fake Desktop', models: false, mode: 'link', agentName: 'Fake' }]);
  assert.equal((await call('harnesses')).body.platform, process.platform, 'a page in a browser on another system leaves it out');
  const view = await made();
  const res = await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const answer = res.body as StartSessionResult;
  assert.equal(answer.started, false);
  assert.equal(answer.opened, true);
  assert.equal(answer.artifact.owner, null);
  assert.equal(answer.artifact.handedTo?.id, 'link:fakeapp:desktop');
  assert.equal(answer.artifact.handedTo?.title, 'Fake Desktop');
  assert.equal(answer.artifact.updatedAt, view.updatedAt, 'opening an app is no change of the artifact');

  assert.equal(opened.length, 1);
  const text = message();
  assert.match(text, new RegExp(`^Open Artifacts · Brief kit · ${view.title}\\n\\nTake over artifact ${view.url} `));
  assert.ok(text.includes('action: "adopt"'));
  assert.ok(!text.includes('Tides'), 'the request is not in the link: adopting hands it over');

  // It still waits, on the page too, and a daemon that starts again still knows which app was opened.
  assert.match(waitingStartRequest(daemon.inbox, view.id)!.text, /Tides/);
  const boot = (await call(`artifacts.boot?id=${view.id}`)).body as ShellBoot;
  assert.match(boot.startRequest!, /Tides/);
  assert.equal(daemon.store.require(view.id).handedTo?.title, 'Fake Desktop');

  // The person sent it: the session adopts, gets the request once, and nobody is waited for any more.
  const adopted = await adopt(view.id, 'one');
  assert.equal(adopted.error, undefined);
  assert.equal(waitingStartRequest(daemon.inbox, view.id), null);
  const inbox = daemon.inbox.peek('fakeapp:one').filter((m: InboxMessage) => m.artifactId === view.id);
  assert.equal(inbox.filter((m: InboxMessage) => m.text.includes('Tides')).length + (JSON.stringify(adopted).includes('Tides') ? 1 : 0), 1, 'handed over once');
  assert.equal(daemon.store.require(view.id).handedTo, undefined);
});

test('opened twice, or in vain, the request is still there for whoever takes it', async () => {
  opened = [];
  const view = await made();
  for (let i = 0; i < 2; i += 1) assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop' })).body.opened, true);
  assert.equal(opened.length, 2);
  opens = false;
  try {
    const failed = await call('artifacts.start', { id: (await made()).id, adapter: 'link:fakeapp:desktop' });
    assert.equal(failed.status, 502);
    assert.equal(failed.body.code, 'unavailable');
    assert.match(failed.body.fix, /Copy the prompt/);
  } finally {
    opens = true;
  }
  assert.ok(waitingStartRequest(daemon.inbox, view.id));
});

test('what the person typed goes along; more than the app takes is refused before it opens', async () => {
  const view = await made(false);
  opened = [];
  const typed = await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', text: '/open-artifacts 做一页潮汐简介' });
  assert.equal(typed.body.opened, true, JSON.stringify(typed.body));
  assert.match(message(), /^Open Artifacts · .*\n\n\/open-artifacts 做一页潮汐简介\n\n/);
  assert.ok(message().includes(view.url));
  opened = [];
  const long = await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', text: '长'.repeat(2_000) });
  assert.equal(long.status, 413);
  assert.equal(long.body.code, 'too_large');
  assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', model: 'fast' })).status, 400);
  assert.deepEqual(opened, []);
});

test('an artifact a session has moves only when the person says so, and stays with it until the new one adopts', async () => {
  const view = await made(false);
  await adopt(view.id, 'keeper');
  opened = [];
  assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop' })).body.code, 'conflict');
  assert.deepEqual(opened, []);
  const moved = await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', move: true });
  assert.equal(moved.body.opened, true, JSON.stringify(moved.body));
  assert.equal(moved.body.artifact.owner.session, 'keeper');
  assert.equal(moved.body.artifact.handedTo, undefined);
});

/** What waits for the artifact, and with whom: the request's words by inbox key. */
const waiting = (id: string, key: string): string[] => daemon.inbox.peek(key).filter((m: InboxMessage) => m.artifactId === id).map((m: InboxMessage) => m.text);
const write = (id: string, by: string, words: string) => daemon.tools.call('Artifact', { action: 'publish', url: `open-artifacts://artifact/${id}`, files: { 'index.html': `<p>${words}</p>` } }, session(by));

test('picked in a comment (release): the artifact leaves its session once the app is open, and its next write does not take it back', async () => {
  const view = await made(false);
  await adopt(view.id, 'leaver');
  assert.equal((await call('artifacts.ask', { id: view.id, text: 'Not read yet' })).body.via, 'inbox');
  assert.equal(waiting(view.id, 'fakeapp:leaver').length, 1);
  opened = [];
  const moved = (await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', move: true, release: true })).body as StartSessionResult;
  assert.equal(moved.opened, true, JSON.stringify(moved));
  assert.equal(moved.artifact.owner, null);
  assert.deepEqual([moved.artifact.handedTo?.title, moved.artifact.handedTo?.from], ['Fake Desktop', 'fakeapp:leaver']);
  assert.match(message(), /sending you a comment from its page/);
  assert.equal(waiting(view.id, 'fakeapp:leaver').length, 0, 'what it had not read goes with the artifact');

  // The comment is sent now, while the session the artifact left is still at work: it writes, and does not get it.
  assert.equal((await call('artifacts.ask', { id: view.id, text: 'The new comment' })).status, 200);
  const wrote = await write(view.id, 'leaver', 'still at it');
  assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
  assert.equal(daemon.store.require(view.id).owner, null);
  assert.match(JSON.stringify(wrote.notes), /handed .* to Fake Desktop/);
  assert.equal(wrote.messages, undefined);
  assert.equal((await write(view.id, 'leaver', 'and again')).notes, undefined, 'said once');

  // Opened once more: it still knows whom it left.
  assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop' })).body.artifact.handedTo.from, 'fakeapp:leaver');

  // The session the person sent it to adopts: both, once each.
  const adopted = await adopt(view.id, 'taker');
  assert.equal(adopted.error, undefined);
  const all = [...(Array.isArray(adopted.messages) ? (adopted.messages as string[]) : []), ...waiting(view.id, 'fakeapp:taker')];
  for (const words of ['Not read yet', 'The new comment']) assert.equal(all.filter((text) => text.includes(words)).length, 1, words);
  assert.equal(daemon.store.require(view.id).owner?.session, 'taker');
  assert.equal(daemon.store.require(view.id).handedTo, undefined);
});

test('released: the session it left may still adopt it, and any other session that writes it takes it', async () => {
  for (const [by, how] of [['back', 'adopt'], ['other', 'write']] as const) {
    const view = await made(false);
    await adopt(view.id, 'back');
    assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', move: true, release: true })).body.artifact.owner, null);
    if (how === 'adopt') await adopt(view.id, by);
    else await write(view.id, by, 'mine now');
    assert.equal(daemon.store.require(view.id).owner?.session, by);
  }
});

test('released in vain: an app that does not open leaves the artifact, and what waits, with its session', async () => {
  const view = await made(false);
  await adopt(view.id, 'stays');
  await call('artifacts.ask', { id: view.id, text: 'Still yours' });
  opens = false;
  try {
    assert.equal((await call('artifacts.start', { id: view.id, adapter: 'link:fakeapp:desktop', move: true, release: true })).status, 502);
  } finally {
    opens = true;
  }
  assert.equal(daemon.store.require(view.id).owner?.session, 'stays');
  assert.equal(daemon.store.require(view.id).handedTo, undefined);
  assert.equal(waiting(view.id, 'fakeapp:stays').length, 1);
});

test('only the person, on this computer: not another origin, an agent, or a browser elsewhere', async () => {
  const view = await made();
  opened = [];
  const start = { id: view.id, adapter: 'link:fakeapp:desktop' };
  assert.equal((await call('artifacts.start', start, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('artifacts.start', start, { 'X-Open-Artifacts-Agent': 'fakeapp:one' })).status, 403);
  // Behind a forward that gives the daemon another port: neither listed nor opened.
  const elsewhere = `127.0.0.1:${state.port + 1}`;
  const listed = (await callAs(elsewhere, 'harnesses')).body;
  assert.deepEqual([listed.starters, listed.platform], [undefined, undefined]);
  assert.equal((await callAs(elsewhere, 'artifacts.start', start)).body.code, 'not_found');
  assert.equal((await call('artifacts.start', { ...start, adapter: 'link:fakeapp:terminal' })).body.code, 'not_found');
  assert.deepEqual(opened, []);
  assert.equal(daemon.store.require(view.id).handedTo, undefined);
});

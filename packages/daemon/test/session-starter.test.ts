/**
 * New sessions of an app with no adapter to ask (`session-starter.ts`): the daemon runs the command the app's profile
 * names (`start`). The shipped Antigravity start runs `agentapi new-conversation`; arguments are filled in as an
 * argument list; a start is read only from a shipped profile or the person's own; and `GET harnesses`,
 * `harnesses.models` and `artifacts.start` offer and run it for the person.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ArtifactView, DaemonState, HarnessStart, HarnessesResponse, SessionModelsResult, StartSessionResult } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { addUserProfile, sanitizeAdapterProfile, shippedProfilesDir, startOf, validStart } from '../src/harness-profiles.ts';
import { appHome, nudgeReady } from '../src/nudge.ts';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  modelsFromAnswer,
  pathValues,
  profileSessionModels,
  profileStarterHarness,
  profileStarters,
  startArgs,
  startProfileSession,
  startedSession,
  type StartRun,
} from '../src/session-starter.ts';

// The profiles that ship, read before the daemon below is pointed at this test's own.
const SHIPPED = shippedProfilesDir();
const shippedStart = (): HarnessStart => {
  process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = SHIPPED;
  try {
    return startOf('antigravity')!;
  } finally {
    process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;
  }
};

// ---- a fake app: a profile whose start is a script that records its arguments and prints a session id ----

const profiles = tempDir('open-artifacts-start-profiles-');
const scripts = tempDir('open-artifacts-start-scripts-');
const record = join(scripts, 'ran.json');
const script = join(scripts, 'fake-app.mjs');
writeFileSync(
  script,
  `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, token: process.env.FAKE_APP_TOKEN ?? null }));
if (args.at(-1).includes('fail on purpose')) { console.error('the app refused'); process.exit(3); }
console.log(JSON.stringify({ response: { newConversation: { conversationId: args.at(-1).includes('no id') ? '' : 'conv-' + args.length } } }));
`,
);
const fakeStart = {
  command: [[process.execPath, script]],
  args: ['new-conversation', ['--model=${model}'], ['--title=${title}'], '--', '${text}'],
  session: 'response.newConversation.conversationId',
  models: [
    { id: 'fast', label: 'Fast' },
    { id: 'deep', label: 'Deep' },
  ],
};
writeFileSync(join(profiles, 'fakeapp.json'), JSON.stringify({ name: 'fakeapp', title: 'Fake App', agentName: 'Fake', start: fakeStart }));
// An app that is not running: its start needs a live file that is not there.
writeFileSync(
  join(profiles, 'sleeping.json'),
  JSON.stringify({ name: 'sleeping', title: 'Sleeping', start: { ...fakeStart, envFile: { dir: join(scripts, 'no-hub'), pattern: '^hub\\.json$', pid: 'pid' }, env: { FAKE_APP_TOKEN: '${file.token}' } } }),
);
process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;

const ran = (): { args: string[]; token: string | null } => JSON.parse(readFileSync(record, 'utf8'));

// ---- the profile's shape ----

test('validStart: one ${text} argument by itself, ${model} and ${title} only in groups, models with plain ids', () => {
  assert.deepEqual(validStart(fakeStart), fakeStart);
  const without = (patch: Record<string, unknown>): unknown => ({ ...fakeStart, ...patch });
  // The message is always there, once, as an argument of its own and outside every group.
  assert.equal(validStart(without({ args: ['new', ['--model=${model}']] })), null);
  assert.equal(validStart(without({ args: ['--prompt=${text}', ['--model=${model}']] })), null);
  assert.equal(validStart(without({ args: [['${text}'], ['--model=${model}']] })), null);
  assert.equal(validStart(without({ args: ['${text}', '${text}', ['--model=${model}']] })), null);
  // A model or a title outside a group, or a placeholder it does not know.
  assert.equal(validStart(without({ args: ['--model=${model}', '${text}'] })), null);
  assert.equal(validStart(without({ args: ['${text}', ['--model=${model}'], '${title}'] })), null);
  assert.equal(validStart(without({ args: ['${text}', ['--model=${model}'], ['${session}']] })), null);
  // ${model} and the list of models go together; an id is a plain word, never one that reads as an option.
  assert.equal(validStart(without({ models: undefined })), null);
  assert.equal(validStart(without({ args: ['${text}'] })), null);
  assert.equal(validStart(without({ models: [{ id: '--danger', label: 'x' }] })), null);
  assert.equal(validStart(without({ models: [{ id: 'a', label: 'A' }, { id: 'a', label: 'Again' }] })), null);
  assert.equal(validStart(without({ session: 'response[0].id' })), null);
  assert.equal(validStart(without({ command: [] })), null);
  // A start with no models and no session to read is fine.
  assert.deepEqual(validStart({ command: 'app', args: ['run', '${text}'] }), { command: 'app', args: ['run', '${text}'] });
});

test('the shipped Antigravity start runs agentapi new-conversation against the running app', () => {
  const start = shippedStart();
  assert.deepEqual(start.args, ['new-conversation', ['--model=${model}'], ['--title=${title}'], '--', '${text}']);
  assert.equal(start.session, 'response.newConversation.conversationId');
  // The models the app's own picker shows, asked of its language server; its tiers when it does not answer.
  assert.deepEqual(start.modelsFrom, {
    url: 'http://127.0.0.1:${file.httpPort}/exa.language_server_pb.LanguageServerService/GetAvailableModels',
    headers: { 'Connect-Protocol-Version': '1', 'x-codeium-csrf-token': '${file.csrfToken}' },
    ids: 'response.agentModelSorts.*.groups.*.modelIds.*',
    label: 'response.models.${id}.displayName',
  });
  assert.deepEqual(start.models?.map((m) => m.id), ['flash_lite', 'flash', 'pro']);
  assert.deepEqual(start.envFile, { dir: '~/.gemini/antigravity/daemon', pattern: '^hub_\\d+\\.json$', pid: 'pid' });
  assert.deepEqual(Object.keys(start.env ?? {}).sort(), ['ANTIGRAVITY_CSRF_TOKEN', 'ANTIGRAVITY_LS_ADDRESS']);
});

test('startArgs: the message is the last argument by itself; a group goes when its value is missing or reads as an option', () => {
  const start = validStart(fakeStart)!;
  assert.deepEqual(startArgs(start, { text: '- a list\n--help', model: 'deep', title: 'Launch poster' }), ['new-conversation', '--model=deep', '--title=Launch poster', '--', '- a list\n--help']);
  assert.deepEqual(startArgs(start, { text: 'Go' }), ['new-conversation', '--', 'Go']);
  // What is filled in is never read again, and a title is one line.
  assert.deepEqual(startArgs(start, { text: '${model}', title: 'Two\nlines ${text}' }), ['new-conversation', '--title=Two lines ${text}', '--', '${model}']);
  const apart = validStart({ command: 'app', args: [['--title', '${title}'], '${text}'] })!;
  assert.deepEqual(startArgs(apart, { text: 'Go', title: 'Poster' }), ['--title', 'Poster', 'Go']);
  assert.deepEqual(startArgs(apart, { text: 'Go', title: '--rm -rf' }), ['Go']);
});

test('startedSession: the id at the path in the JSON printed, or none', () => {
  const path = 'response.newConversation.conversationId';
  assert.equal(startedSession('{"response":{"newConversation":{"conversationId":"c-1"}}}', path), 'c-1');
  assert.equal(startedSession('{"response":{"newConversation":{}}}', path), null);
  assert.equal(startedSession('{"response":{"newConversation":{"conversationId":"--flag"}}}', path), null);
  assert.equal(startedSession('{"response":{"newConversation":{"conversationId":7}}}', path), null);
  assert.equal(startedSession('not json', path), null);
  assert.equal(startedSession('{"__proto__":{"x":"y"}}', 'constructor.name'), null);
  assert.equal(startedSession('{"id":"c-1"}', undefined), null);
});

test('profileStarters: an app is offered while its program is found and its app runs', () => {
  assert.deepEqual(profileStarters(), [{ id: 'profile:fakeapp', harness: 'fakeapp', title: 'Fake App', models: true }]);
  assert.deepEqual(profileStarters(new Set(['fakeapp'])), []);
  // The app starts: its live file is there.
  mkdirSync(join(scripts, 'no-hub'), { recursive: true });
  writeFileSync(join(scripts, 'no-hub', 'hub.json'), JSON.stringify({ pid: process.pid, token: 'hub-token' }));
  try {
    assert.deepEqual(profileStarters().map((s) => s.id), ['profile:fakeapp', 'profile:sleeping']);
    assert.deepEqual(profileStarters(new Set(), { alive: () => false }).map((s) => s.id), ['profile:fakeapp']);
  } finally {
    writeFileSync(join(scripts, 'no-hub', 'hub.json'), '{}');
  }
  assert.equal(profileStarterHarness('profile:fakeapp'), 'fakeapp');
  assert.equal(profileStarterHarness('profile:'), null);
  assert.equal(profileStarterHarness('c12'), null);
});

test('OPEN_ARTIFACTS_APP_HOME: an Antigravity running in the person\'s home is neither offered nor woken while the variable names a folder without it', () => {
  // The person's home, where Antigravity runs: its command line, and the hub file of a live process.
  const person = tempDir('open-artifacts-person-home-');
  const antigravity = join(person, '.gemini', 'antigravity');
  mkdirSync(join(antigravity, 'bin'), { recursive: true });
  writeFileSync(join(antigravity, 'bin', 'agentapi'), '');
  mkdirSync(join(antigravity, 'daemon'), { recursive: true });
  writeFileSync(join(antigravity, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: 1, csrfToken: 'tok' }));
  // What the tests point the variable at: a folder with no app in it.
  const empty = tempDir('open-artifacts-app-home-');
  const names = ['HOME', 'USERPROFILE', 'OPEN_ARTIFACTS_APP_HOME', 'OPEN_ARTIFACTS_ANTIGRAVITY_AGENTAPI', 'OPEN_ARTIFACTS_HARNESS_PROFILES'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const offered = (): string[] => profileStarters(new Set(), { harnesses: () => ['antigravity'] }).map((s) => s.id);
  try {
    // os.homedir() reads HOME (USERPROFILE on Windows): this is the person's home now. The shipped profile.
    process.env.HOME = process.env.USERPROFILE = person;
    process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = SHIPPED;
    delete process.env.OPEN_ARTIFACTS_ANTIGRAVITY_AGENTAPI;
    // Not set: `~/` is the person's home, so the running app is offered and its sessions can be woken.
    delete process.env.OPEN_ARTIFACTS_APP_HOME;
    assert.equal(appHome(), person);
    assert.deepEqual(offered(), ['profile:antigravity']);
    assert.equal(nudgeReady('antigravity'), true);
    // Set: `~/` is that folder, and nothing of the person's home is looked at, wherever else the app is installed.
    process.env.OPEN_ARTIFACTS_APP_HOME = empty;
    assert.equal(appHome(), empty);
    assert.deepEqual(offered(), []);
    assert.equal(nudgeReady('antigravity'), false);
    // A test that needs the app gives it a home of its own.
    process.env.OPEN_ARTIFACTS_APP_HOME = person;
    process.env.HOME = process.env.USERPROFILE = empty;
    assert.deepEqual(offered(), ['profile:antigravity']);
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('profileSessionModels: a profile without modelsFrom offers its own models', async () => {
  assert.deepEqual(await profileSessionModels('fakeapp'), { models: [{ id: 'fast', label: 'Fast' }, { id: 'deep', label: 'Deep' }] });
  assert.deepEqual(await profileSessionModels('nobody'), { models: [] });
});

test('startProfileSession: runs the command with the filled arguments and reads the session it names', async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: StartRun = async (command, args) => {
    calls.push({ command, args });
    return { stdout: '{"response":{"newConversation":{"conversationId":"c-9"}}}' };
  };
  assert.deepEqual(await startProfileSession('fakeapp', { text: 'Make it', model: 'deep', title: 'Poster' }, { run }), { started: true, session: 'c-9' });
  assert.deepEqual(calls, [{ command: process.execPath, args: [script, 'new-conversation', '--model=deep', '--title=Poster', '--', 'Make it'] }]);
  // A model the profile does not list is never run; an app that is not running neither.
  assert.deepEqual((await startProfileSession('fakeapp', { text: 'x', model: 'other' }, { run })).started, false);
  const asleep = await startProfileSession('sleeping', { text: 'x' }, { run });
  assert.deepEqual([asleep.started, 'reason' in asleep && asleep.reason], [false, 'unavailable']);
  const none = await startProfileSession('nobody', { text: 'x' }, { run });
  assert.deepEqual([none.started, 'reason' in none && none.reason], [false, 'unavailable']);
  assert.equal(calls.length, 1);
  const failed = await startProfileSession('fakeapp', { text: 'x' }, { run: async () => ({ error: new Error('exit 3\nmore') }) });
  assert.deepEqual(failed, { started: false, reason: 'failed', message: 'exit 3' });
});

// ---- models the running app lists (modelsFrom) ----

const listing = {
  url: 'http://127.0.0.1:${file.httpPort}/models',
  headers: { 'x-token': '${file.token}' },
  ids: 'response.sorts.*.ids.*',
  label: 'response.models.${id}.name',
};
const listingStart = (envFile: { dir: string; pattern: string; pid?: string }): HarnessStart =>
  validStart({ command: [[process.execPath, script]], args: ['new', ['--model=${model}'], '${text}'], envFile, modelsFrom: listing, models: [{ id: 'tier', label: 'Tier' }] })!;
const answer = {
  response: {
    sorts: [{ ids: ['neon-high', 'carbon-low', '--evil', 'neon-high', 7] }, { ids: ['bare'] }],
    models: { 'neon-high': { name: 'Neon (High)' }, 'carbon-low': { name: 'Carbon\n(Low)' }, bare: { name: '' } },
  },
};

test('validStart: modelsFrom calls this computer, with only the envFile\'s fields filled in', () => {
  const envFile = { dir: '/hubs', pattern: '^hub\\.json$' };
  const base = { command: 'app', args: ['new', ['--model=${model}'], '${text}'], envFile };
  assert.deepEqual(validStart({ ...base, modelsFrom: listing })?.modelsFrom, listing);
  // modelsFrom alone is enough for a ${model} group.
  assert.equal(validStart({ ...base, modelsFrom: listing })?.models, undefined);
  const bad = (patch: Record<string, unknown>, withEnvFile = true): void =>
    assert.equal(validStart({ ...base, ...(withEnvFile ? {} : { envFile: undefined }), modelsFrom: { ...listing, ...patch } }), null, JSON.stringify(patch));
  bad({ url: 'http://example.com/models' });
  bad({ url: 'http://${file.host}/models' });
  bad({ url: 'file:///etc/passwd' });
  bad({ url: 'http://user:pw@127.0.0.1/models' });
  bad({ url: 'http://127.0.0.1:${env:PORT}/models' });
  bad({}, false);
  bad({ headers: { 'x-token': '${env:SECRET}' } });
  bad({ headers: { 'bad name': 'x' } });
  bad({ headers: { 'x-token': 'a\r\nb' } });
  bad({ ids: 'response.${id}' });
  bad({ ids: 'response..ids' });
  bad({ label: 'response[0]' });
  bad({ body: ['not', 'an', 'object'] });
  assert.deepEqual(validStart({ ...base, modelsFrom: { url: 'https://localhost:9/m', ids: '*', body: { a: 1 } } })?.modelsFrom, { url: 'https://localhost:9/m', ids: '*', body: { a: 1 } });
});

test('pathValues and modelsFromAnswer: ids in order, each once, plain words; labels one line, else the id', () => {
  assert.deepEqual(pathValues(answer, 'response.sorts.*.ids.*'), ['neon-high', 'carbon-low', '--evil', 'neon-high', 7, 'bare']);
  assert.deepEqual(pathValues({ a: { x: 1, y: 2 } }, 'a.*'), [1, 2]);
  assert.deepEqual(pathValues({ a: [1] }, 'a.length'), []);
  assert.deepEqual(pathValues({}, 'constructor.name'), []);
  assert.deepEqual(modelsFromAnswer(answer, listing), [
    { id: 'neon-high', label: 'Neon (High)' },
    { id: 'carbon-low', label: 'Carbon (Low)' },
    { id: 'bare', label: 'bare' },
  ]);
  assert.deepEqual(modelsFromAnswer(answer, { ids: listing.ids }).map((m) => m.label), ['neon-high', 'carbon-low', 'bare']);
  assert.equal(modelsFromAnswer({ ids: Array.from({ length: 150 }, (_, i) => `m${i}`) }, { ids: 'ids.*' }).length, 100);
});

test('profileSessionModels and startProfileSession: the running app\'s models, asked once a minute; the profile\'s when it does not answer', async () => {
  const hubs = tempDir('open-artifacts-start-hubs-');
  let calls: Array<{ method: string; url: string; token: string | null; body: string }> = [];
  let status = 200;
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, token: (req.headers['x-token'] as string) ?? null, body });
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const port = (server.address() as AddressInfo).port;
    writeFileSync(join(hubs, 'hub.json'), JSON.stringify({ pid: process.pid, httpPort: port, token: 'secret' }));
    const start = listingStart({ dir: hubs, pattern: '^hub\\.json$', pid: 'pid' });
    let clock = 1_000_000;
    const options = { startOf: () => start, now: () => clock };
    const listed = [{ id: 'neon-high', label: 'Neon (High)' }, { id: 'carbon-low', label: 'Carbon (Low)' }, { id: 'bare', label: 'bare' }];
    assert.deepEqual(await profileSessionModels('lister', options), { models: listed });
    assert.deepEqual(calls, [{ method: 'POST', url: '/models', token: 'secret', body: '{}' }]);
    // Kept for a minute: starting on one of them does not ask again.
    const runs: string[][] = [];
    const run: StartRun = async (_command, args) => (runs.push(args), { stdout: '{}' });
    assert.deepEqual(await startProfileSession('lister', { text: 'Go', model: 'carbon-low' }, { ...options, run }), { started: true, session: null });
    assert.deepEqual(runs[0]?.slice(-2), ['--model=carbon-low', 'Go']);
    assert.equal(calls.length, 1);
    // The profile's own models stay good; one neither lists is refused, and nothing runs.
    assert.equal((await startProfileSession('lister', { text: 'Go', model: 'tier' }, { ...options, run })).started, true);
    const refused = await startProfileSession('lister', { text: 'Go', model: 'other' }, { ...options, run });
    assert.deepEqual([refused.started, 'reason' in refused && refused.reason], [false, 'invalid_model']);
    assert.equal(runs.length, 2);
    // A minute on, the app is asked again; when it fails, the profile's models are offered.
    clock += 61_000;
    status = 500;
    const lines: string[] = [];
    assert.deepEqual(await profileSessionModels('lister', { ...options, log: (line) => lines.push(line) }), { models: [{ id: 'tier', label: 'Tier' }] });
    assert.equal(calls.length, 2);
    assert.match(lines.join('\n'), /did not list its models \(HTTP 500\)/);
    // What the app's file puts in the URL never takes it to another computer.
    calls = [];
    writeFileSync(join(hubs, 'hub.json'), JSON.stringify({ pid: process.pid, httpPort: `${port}@example.com`, token: 'secret' }));
    let fetched = false;
    const elsewhere = await profileSessionModels('lister', { ...options, fetch: (async () => ((fetched = true), new Response('{}'))) as typeof fetch });
    assert.deepEqual([elsewhere, fetched], [{ models: [{ id: 'tier', label: 'Tier' }] }, false]);
    // The app is not running: the profile's models.
    writeFileSync(join(hubs, 'hub.json'), '{}');
    assert.deepEqual(await profileSessionModels('lister', options), { models: [{ id: 'tier', label: 'Tier' }] });
    assert.deepEqual(calls, []);

    // A stale hub file with a recycled PID (older mtime, dead port) does not shadow a newer live hub file, and a
    // newer unreachable hub falls through to an older live one.
    const multiHubs = tempDir('open-artifacts-start-multi-hubs-');
    writeFileSync(join(multiHubs, 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: 1, token: 'stale' }));
    writeFileSync(join(multiHubs, 'hub_2.json'), JSON.stringify({ pid: process.pid, httpPort: port, token: 'secret' }));
    utimesSync(join(multiHubs, 'hub_1.json'), 1_750_000_000, 1_750_000_000);
    utimesSync(join(multiHubs, 'hub_2.json'), 1_700_000_000, 1_700_000_000);
    status = 200;
    const multiStart = { ...listingStart({ dir: multiHubs, pattern: '^hub_\\d+\\.json$', pid: 'pid' }), env: { FAKE_APP_TOKEN: '${file.token}' } };
    assert.deepEqual(await profileSessionModels('lister-multi', { startOf: () => multiStart, now: () => clock }), { models: listed });
    const triedTokens: string[] = [];
    const fallbackRun: StartRun = async (_command, _args, env) => {
      triedTokens.push(String(env.FAKE_APP_TOKEN));
      return env.FAKE_APP_TOKEN === 'stale' ? { error: new Error('connection refused') } : { stdout: '{}' };
    };
    assert.equal((await startProfileSession('lister-multi', { text: 'Go' }, { startOf: () => multiStart, run: fallbackRun })).started, true);
    assert.deepEqual(triedTokens, ['stale', 'secret']);
  } finally {
    server.close();
  }
});

test('a start is the person\'s or shipped, never an adapter\'s', () => {
  assert.deepEqual(sanitizeAdapterProfile({ title: 'X', start: fakeStart }), { profile: { title: 'X' }, dropped: ['start'] });
  assert.throws(() => addUserProfile({ name: 'bad', start: { command: 'app', args: ['no text'] } }), /"start" is/);
});

// ---- the person's routes ----

let daemon: Daemon;
let state: DaemonState;
const home = tempDir('open-artifacts-start-profile-ws-');
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});
after(() => daemon.close());

async function post<T>(name: string, body: unknown, headers: Record<string, string> = { origin: state.url }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as T };
}
async function get<T>(name: string, query = ''): Promise<T> {
  return (await (await fetch(`${state.url}/api/open-artifacts.${name}${query}`)).json()) as T;
}
async function made(title: string): Promise<ArtifactView> {
  const out = await post<ArtifactView>('artifacts.create', { type: 'design', title, folder: join(home, `a-${++n}`) });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  return out.body;
}

test('GET harnesses lists the app, harnesses.models its models, and artifacts.start runs its command: the session it names owns the artifact', async () => {
  const info = await get<HarnessesResponse>('harnesses');
  assert.deepEqual(info.starters, [{ id: 'profile:fakeapp', harness: 'fakeapp', title: 'Fake App', models: true, agentName: 'Fake' }]);
  assert.deepEqual(await get<SessionModelsResult>('harnesses.models', '?adapter=profile:fakeapp'), { models: [{ id: 'fast', label: 'Fast' }, { id: 'deep', label: 'Deep' }] });

  const artifact = await made('Launch poster');
  const out = await post<StartSessionResult>('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp', text: '- a poster for the launch', model: 'deep' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  // The command got the model, the title and, after `--`, the person's words and the take-over prompt as one argument.
  const { args } = ran();
  assert.deepEqual(args.slice(0, 4), ['new-conversation', '--model=deep', '--title=Launch poster', '--']);
  assert.equal(args.length, 5);
  assert.match(args[4]!, /^- a poster for the launch\n\nTake over artifact open-artifacts:\/\/artifact\//);
  assert.deepEqual([out.body.started, out.body.session], [true, 'conv-5']);
  assert.deepEqual(daemon.store.require(artifact.id).owner, { harness: 'fakeapp', session: 'conv-5', workspace: null });
});

test('artifacts.start for a profile: no id printed leaves the artifact for the session to take; refusals and failures are said', async () => {
  const artifact = await made('No id');
  const out = await post<StartSessionResult>('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp', text: 'no id please' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual([out.body.started, out.body.session], [true, undefined]);
  assert.equal(daemon.store.require(artifact.id).owner, null);
  assert.deepEqual(ran().args.slice(0, 3), ['new-conversation', '--title=No id', '--']);

  const refuse = async (body: Record<string, unknown>): Promise<{ status: number; body: { code?: string; message?: string } }> =>
    post('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp', ...body });
  assert.deepEqual([(await refuse({ model: 'other' })).status, (await refuse({ model: 'deep', effort: 'high' })).status], [400, 400]);
  const failed = await refuse({ text: 'fail on purpose' });
  assert.deepEqual([failed.status, failed.body.code], [502, 'unavailable']);
  // An app that is not running, and one with no start, cannot be picked.
  assert.equal((await post('artifacts.start', { id: artifact.id, adapter: 'profile:sleeping' })).status, 502);
  assert.equal((await post('artifacts.start', { id: artifact.id, adapter: 'profile:nobody' })).status, 404);
  // The person's only, as for a connected app.
  assert.equal((await post('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp' }, { origin: state.url, 'x-open-artifacts-agent': '1' })).status, 403);
  assert.equal(daemon.store.require(artifact.id).owner, null);
});

test('artifacts.start for an artifact that has an owner: refused unless the person moves it (move), then the new session owns it', async () => {
  const artifact = await made('Second opinion');
  const first = await post<StartSessionResult>('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp', model: 'fast' });
  assert.deepEqual([first.status, first.body.session], [200, 'conv-5']);
  const refused = await post<{ code: string; fix?: string }>('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp' });
  assert.deepEqual([refused.status, refused.body.code], [409, 'conflict']);
  assert.match(refused.body.fix ?? '', /move: true/);
  const moved = await post<StartSessionResult>('artifacts.start', { id: artifact.id, adapter: 'profile:fakeapp', text: 'Try another take', move: true });
  assert.deepEqual([moved.status, moved.body.started, moved.body.session], [200, true, 'conv-4'], JSON.stringify(moved.body));
  assert.deepEqual(daemon.store.require(artifact.id).owner, { harness: 'fakeapp', session: 'conv-4', workspace: null });
  assert.match(ran().args.at(-1)!, /^Try another take\n\nTake over artifact open-artifacts:\/\/artifact\//);
});

test('artifacts.start on a hook-driven app marks it working at once, and a session-less shared MCP adopt preserves owner.session', async () => {
  // Profile like Antigravity: hookDialect + start + sessionInfo.
  writeFileSync(
    join(profiles, 'hookapp.json'),
    JSON.stringify({
      name: 'hookapp',
      title: 'Hook App',
      agentName: 'HookApp',
      hookDialect: 'antigravity',
      sessionInfo: 'antigravity',
      start: fakeStart,
    }),
  );
  const artifact = await made('Podcast Digest');
  const started = await post<StartSessionResult>('artifacts.start', { id: artifact.id, adapter: 'profile:hookapp', text: 'Make a podcast doc', model: 'deep' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.session, 'conv-5');
  assert.equal(started.body.artifact.owner?.live, true);
  assert.equal(started.body.artifact.owner?.status, 'running');
  assert.equal(started.body.artifact.owner?.working, true);
  // Seeded title and picked model show immediately on the empty artifact before the app's log has a step.
  assert.equal(started.body.artifact.owner?.sessionTitle, 'Podcast Digest');
  assert.equal(started.body.artifact.owner?.model, 'Deep');

  // Shared MCP call (session: null, e.g. concurrent Antigravity conversations) calling adopt must NOT wipe owner.session.
  const adoptRes = await daemon.tools.call(
    'Artifact',
    { action: 'adopt', url: artifact.url },
    { harness: 'hookapp', session: null, workspace: null },
  );
  assert.equal(adoptRes.error, undefined, JSON.stringify(adoptRes));
  assert.equal(adoptRes.owner, 'hookapp:conv-5');
  assert.deepEqual(daemon.store.require(artifact.id).owner, { harness: 'hookapp', session: 'conv-5', workspace: null });

  const afterAdopt = await get<ArtifactView>('artifact', `?id=${artifact.id}`);
  assert.equal(afterAdopt.owner?.session, 'conv-5');
  assert.equal(afterAdopt.owner?.working, true);
  assert.equal(afterAdopt.owner?.live, true);
  assert.equal(afterAdopt.owner?.status, 'running');

  // PreInvocation (UserPromptSubmit) keeps the artifact touched; Stop with an empty inbox ends the turn cleanly.
  const auth = { authorization: `Bearer ${state.token}` };
  await post('hook', { harness: 'hookapp', session: 'conv-5', workspace: '', pids: [], event: 'UserPromptSubmit' }, auth);
  const midTurn = await get<ArtifactView>('artifact', `?id=${artifact.id}`);
  assert.equal(midTurn.owner?.working, true);

  await post('hook', { harness: 'hookapp', session: 'conv-5', workspace: '', pids: [], event: 'Stop' }, auth);
  const afterStop = await get<ArtifactView>('artifact', `?id=${artifact.id}`);
  assert.equal(afterStop.owner?.working, false);
  assert.equal(afterStop.owner?.session, 'conv-5');
});

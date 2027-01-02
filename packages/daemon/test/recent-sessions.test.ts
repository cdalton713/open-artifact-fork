/**
 * Sessions that are not attached but that the daemon can wake (`recent` of `GET harnesses`): those seen lately of an
 * app whose profile has a nudge that can run now. The person hands an artifact no session owns to one of them with
 * `artifacts.assign`: its turn is started first, with how to take the artifact over, and only then is it the owner.
 *
 * The apps here are profiles whose nudge is a script that records its arguments.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { RECENT_SESSIONS_MAX, RECENT_SESSION_WINDOW_MS, type ArtifactView, type AssignArtifactResult, type DaemonState, type HarnessesResponse } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { handOverPrompt, startDaemon, takeOverPrompt, type Daemon } from '../src/daemon.ts';
import { nudgeReady, nudgeSession } from '../src/nudge.ts';

const profiles = tempDir('open-artifacts-recent-profiles-');
const scripts = tempDir('open-artifacts-recent-scripts-');
const record = join(scripts, 'ran.json');
const script = join(scripts, 'fake-app.mjs');
writeFileSync(
  script,
  `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[1].startsWith('gone')) { console.error('no such conversation'); process.exit(4); }
writeFileSync(${JSON.stringify(record)}, JSON.stringify(args));
`,
);
const nudge = { command: [[process.execPath, script]], args: ['send-message', '${session}', '${text}'] };
writeFileSync(join(profiles, 'nudgy.json'), JSON.stringify({ name: 'nudgy', title: 'Nudgy App', agentName: 'Nudgy', nudge }));
// An app that is not running: its nudge needs a live file that is not there.
writeFileSync(
  join(profiles, 'sleeping.json'),
  JSON.stringify({ name: 'sleeping', title: 'Sleeping', nudge: { ...nudge, envFile: { dir: join(scripts, 'no-hub'), pattern: '^hub\\.json$', pid: 'pid' }, env: { FAKE_APP_TOKEN: '${file.token}' } } }),
);
// An app with no nudge at all.
writeFileSync(join(profiles, 'quiet.json'), JSON.stringify({ name: 'quiet', title: 'Quiet' }));
process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;

const ran = (): string[] => JSON.parse(readFileSync(record, 'utf8'));

let daemon: Daemon;
let state: DaemonState;
const home = tempDir('open-artifacts-recent-ws-');
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});
after(() => daemon.close());

async function post<T>(name: string, body: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: state.url }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as T };
}
async function made(title: string): Promise<ArtifactView> {
  const out = await post<ArtifactView>('artifacts.create', { type: 'design', title, folder: join(home, `a-${++n}`) });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  return out.body;
}
const recent = async (): Promise<NonNullable<HarnessesResponse['recent']>> =>
  ((await (await fetch(`${state.url}/api/open-artifacts.harnesses`)).json()) as HarnessesResponse).recent ?? [];

test('nudgeReady: an app with a nudge whose program is found and whose app runs', () => {
  assert.equal(nudgeReady('nudgy'), true);
  assert.equal(nudgeReady('sleeping'), false);
  assert.equal(nudgeReady('quiet'), false);
  assert.equal(nudgeReady('nobody-knows-it'), false);
});

test('nudgeSession passes the text it is given, else its own', async () => {
  const calls: string[][] = [];
  const run = async (_command: string, args: string[]): Promise<null> => (calls.push(args), null);
  assert.equal(await nudgeSession({ harness: 'nudgy', session: 's1', workspace: null }, 'open-artifacts://artifact/art_x', { run, text: 'Read this first' }), true);
  assert.equal(await nudgeSession({ harness: 'nudgy', session: 's1', workspace: null }, 'open-artifacts://artifact/art_x', { run }), true);
  assert.deepEqual(calls[0]!.slice(-3), ['send-message', 's1', 'Read this first']);
  assert.match(calls[1]!.at(-1)!, /^Open Artifacts: the person sent comments or requests from open-artifacts:\/\/artifact\/art_x/);
});

test('handOverPrompt: an empty artifact is to be built, a written one adopted and read first', () => {
  const artifact = { id: 'art_x', title: 'Deck', root: '/tmp/deck' };
  assert.equal(handOverPrompt(artifact, 'Slides', true), takeOverPrompt(artifact, 'Slides'));
  const written = handOverPrompt(artifact, 'Slides', false);
  assert.match(written, /^Take over artifact open-artifacts:\/\/artifact\/art_x \(Slides "Deck", folder \/tmp\/deck\): call Artifact \{action: "adopt", url: "open-artifacts:\/\/artifact\/art_x"\}/);
  assert.match(written, /the messages sent from its page, then read it before you change it\./);
  assert.doesNotMatch(written, /build it as they say/);
});

test('GET harnesses lists as recent the sessions seen lately of an app it can nudge now, the latest first', async () => {
  assert.deepEqual(await recent(), [], 'nothing was seen yet');
  // Seen: sessions of the app it can nudge, of one that is not running, of one without a nudge, and one known by
  // its folder only.
  for (let i = 1; i <= RECENT_SESSIONS_MAX + 2; i += 1) {
    daemon.harnesses.remember({ harness: 'nudgy', session: `conv-${i}`, workspace: i % 2 ? join(home, 'site') : null });
    await new Promise((done) => setTimeout(done, 3));
  }
  daemon.harnesses.remember({ harness: 'sleeping', session: 'asleep', workspace: null });
  daemon.harnesses.remember({ harness: 'quiet', session: 'hush', workspace: null });
  daemon.harnesses.remember({ harness: 'nudgy', session: null, workspace: join(home, 'site') });
  const listed = await recent();
  assert.deepEqual(
    listed.map((s) => s.key),
    Array.from({ length: RECENT_SESSIONS_MAX }, (_, i) => `nudgy:conv-${RECENT_SESSIONS_MAX + 2 - i}`),
  );
  const first = listed[0]!;
  assert.deepEqual({ ...first, seenAt: '' }, { key: 'nudgy:conv-7', harness: 'nudgy', harnessTitle: 'Nudgy App', agentName: 'Nudgy', session: 'conv-7', workspace: join(home, 'site'), seenAt: '' });
  assert.ok(Date.parse(first.seenAt) > Date.now() - 60_000);
  assert.equal(listed[1]!.workspace, null);
  // Not one seen longer ago than the window; not one that is attached now (it is among the sessions online).
  assert.deepEqual(daemon.harnesses.recentSessions(() => true, Date.now() + RECENT_SESSION_WINDOW_MS + 1000), []);
  const { key } = daemon.harnesses.pollAttach({ harness: 'nudgy', session: 'conv-7', workspace: join(home, 'site') });
  assert.equal((await recent()).some((s) => s.key === key), false);
  daemon.harnesses.pollDetach({ harness: 'nudgy', session: 'conv-7', workspace: join(home, 'site') });
});

test('artifacts.assign to a recent session: its turn is started with how to take the artifact over, then it owns it and has what waited', async () => {
  daemon.harnesses.remember({ harness: 'nudgy', session: 'conv-pick', workspace: join(home, 'site') });
  const artifact = await made('Recent poster');
  await post('artifacts.ask', { id: artifact.id, text: 'Make the headline bigger' });
  const out = await post<AssignArtifactResult>('artifacts.assign', { id: artifact.id, session: 'nudgy:conv-pick' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  // The app's command got the session and one message: the artifact is theirs, and how to take it over.
  const args = ran();
  assert.deepEqual(args.slice(0, 2), ['send-message', 'conv-pick']);
  assert.equal(args.length, 3);
  assert.match(args[2]!, /^Open Artifacts: the person handed you an artifact from its page\. Take over artifact open-artifacts:\/\/artifact\//);
  assert.match(args[2]!, /call Artifact \{action: "adopt"/);
  assert.deepEqual(daemon.store.require(artifact.id).owner, { harness: 'nudgy', session: 'conv-pick', workspace: join(home, 'site') });
  assert.deepEqual(out.body.delivered, [{ via: 'inbox' }]);
  assert.equal(out.body.artifact.owner?.session, 'conv-pick');
  // What waited is in its inbox, for the turn that was started; nothing waits for nobody.
  const waiting = daemon.inbox.peek('nudgy:conv-pick').filter((m) => m.artifactId === artifact.id);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0]!.text, /Make the headline bigger/);
  assert.equal(daemon.inbox.peek('unowned').filter((m) => m.artifactId === artifact.id).length, 0);
});

test('artifacts.assign to a recent session whose app refuses: nothing changes, and it is said', async () => {
  daemon.harnesses.remember({ harness: 'nudgy', session: 'gone-away', workspace: null });
  const artifact = await made('Left alone');
  await post('artifacts.ask', { id: artifact.id, text: 'Still waiting' });
  const out = await post<{ code: string; message: string; fix?: string }>('artifacts.assign', { id: artifact.id, session: 'nudgy:gone-away' });
  assert.equal(out.status, 502, JSON.stringify(out.body));
  assert.equal(out.body.code, 'unavailable');
  assert.match(out.body.message, /Nudgy App did not take the message for that session, so the artifact was not handed over\./);
  assert.equal(daemon.store.require(artifact.id).owner, null);
  assert.equal(daemon.inbox.peek('unowned').filter((m) => m.artifactId === artifact.id).length, 1);
  // A session the daemon does not list: not one of an app it cannot nudge, not one it never saw.
  daemon.harnesses.remember({ harness: 'sleeping', session: 'asleep-2', workspace: null });
  for (const session of ['sleeping:asleep-2', 'nudgy:never-seen', '']) {
    const refused = await post<{ code: string }>('artifacts.assign', { id: artifact.id, session });
    assert.deepEqual([refused.status, refused.body.code], [404, 'not_found'], session);
  }
  assert.equal(daemon.store.require(artifact.id).owner, null);
});

test('artifacts.assign moves an artifact that has an owner only when the person says so (move), and what waited follows it', async () => {
  const first = { harness: 'nudgy', session: 'conv-first', workspace: join(home, 'site') };
  const second = { harness: 'e2e-poll', session: 'second', workspace: join(home, 'site') };
  daemon.harnesses.remember(first);
  const artifact = await made('Moved poster');
  assert.equal((await post('artifacts.assign', { id: artifact.id, session: 'nudgy:conv-first' })).status, 200);
  // A request for the first session, which never takes it.
  await post('artifacts.ask', { id: artifact.id, text: 'Waiting with the first' });
  assert.equal(daemon.inbox.peek('nudgy:conv-first').filter((m) => m.artifactId === artifact.id).length, 1);
  // It has an owner: not assigned again unless the person moves it.
  const { key } = daemon.harnesses.pollAttach(second);
  const refused = await post<{ code: string; fix?: string }>('artifacts.assign', { id: artifact.id, session: key });
  assert.deepEqual([refused.status, refused.body.code], [409, 'conflict']);
  assert.match(refused.body.fix ?? '', /move: true/);
  assert.equal(daemon.store.require(artifact.id).owner?.session, 'conv-first');
  // The session that has it, picked again: nothing moves.
  const same = await post<AssignArtifactResult>('artifacts.assign', { id: artifact.id, session: 'nudgy:conv-first', move: true });
  assert.deepEqual([same.status, same.body.delivered, same.body.artifact.owner?.session], [200, [], 'conv-first']);
  // Moved to a session online: it owns it, and gets what still waited with the first.
  const moved = await post<AssignArtifactResult>('artifacts.assign', { id: artifact.id, session: key, move: true });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.deepEqual(daemon.store.require(artifact.id).owner, second);
  assert.equal(daemon.inbox.peek('nudgy:conv-first').filter((m) => m.artifactId === artifact.id).length, 0);
  const polled = await daemon.harnesses.pollWait({ ...second, timeoutMs: 5000 });
  assert.equal(polled.messages.length, 1, JSON.stringify(polled.messages));
  assert.match(polled.messages[0]!.text, /Waiting with the first/);
  // And back to a session the daemon wakes: its turn is started first, then it owns it.
  writeFileSync(record, '[]');
  const back = await post<AssignArtifactResult>('artifacts.assign', { id: artifact.id, session: 'nudgy:conv-first', move: true });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual(ran().slice(0, 2), ['send-message', 'conv-first']);
  assert.equal(daemon.store.require(artifact.id).owner?.session, 'conv-first');
  daemon.harnesses.pollDetach(second);
});

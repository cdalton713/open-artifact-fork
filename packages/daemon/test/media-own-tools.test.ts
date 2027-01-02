/**
 * An agent app's own media tools first (its profile's `agentMedia`), through a real daemon: the status section of a
 * type's instructions and `media`'s answer by the app a session runs in (every shipped profile that says its agent
 * makes pictures, read from the profiles; an app that says nothing; no app), for a type read, a new artifact and one
 * taken over; the person's preference that pins their source (refused from inside an agent's session, an audit line
 * from the person); and a file made with the app's own tool, kept as that app's, whatever the agent says. The source is
 * the media command fixture (`fixtures/media-source.mjs`, a local program: nothing here reaches a service).
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MEDIA_PROVENANCE_FILE, type DaemonState, type HarnessProfile, type MediaListResponse, type MediaOffers, type MediaProvenance, type SessionRef } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { addUserProfile, agentMediaOf, harnessProfile, sanitizeAdapterProfile, shippedProfilesDir, validAgentMedia } from '../src/harness-profiles.ts';
import { modelsFile, readModels, writeModels } from '../src/models/config.ts';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** A 1×1 PNG. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-media-own-ws-');
let n = 0;

/** The shipped profiles whose agent makes pictures itself: from the files, so a new one needs no change here. */
const pictureApps: HarnessProfile[] = readdirSync(shippedProfilesDir())
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(join(shippedProfilesDir(), file), 'utf8')) as HarnessProfile)
  .filter((profile) => profile.agentMedia?.includes('image'));

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  writeModels(
    { providers: {}, media: { sources: { fix: { command: ['node', FIXTURE], kinds: ['speech', 'transcript', 'image'], label: 'Fixture' } }, default: { speech: 'fix', transcript: 'fix', image: 'fix' } } },
    modelsFile(),
  );
});

after(async () => {
  await daemon.close();
});

const as = (harness: string): SessionRef => ({ harness, session: `${harness}-own-${++n}`, workspace });
const call = (caller: SessionRef, args: Record<string, unknown>) => daemon.tools.call('Artifact', args, caller) as Promise<Record<string, unknown>>;

/** The lines of the status section's kinds (`- <kind>: …`), and the sentence before them, if any. */
function section(answer: Record<string, unknown>): { own: string | null; lines: string[] } {
  const text = String(answer.instructions ?? '');
  const at = text.search(/^# What (you can generate into this artifact|an artifact of this type can generate)$/m);
  assert.ok(at >= 0, `the section is there:\n${text.slice(0, 400)}`);
  const all = text.slice(at).split('\n').slice(2);
  const own = all[0] && !all[0].startsWith('- ') ? all[0] : null;
  const lines = all.slice(own ? 1 : 0);
  const end = lines.findIndex((line) => !line.startsWith('- '));
  return { own, lines: end < 0 ? lines : lines.slice(0, end) };
}

const ownLine = (title: string): RegExp =>
  new RegExp(`^- image: your own image tool first \\(${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} has it built in: no extra cost to the person\\), then upload the file\\. Call media only for what it cannot do \\(reference pictures, a transparent background\\), when it fails or its quota is spent: Fixture\\.`);

test('the apps whose agents make pictures themselves: the profiles that say so, and the one line of the profile spec that lists them', () => {
  assert.ok(pictureApps.length > 0);
  for (const profile of pictureApps) assert.deepEqual(profile.agentMedia, ['image'], profile.name);
  // docs/spec/profile.md and its Chinese twin name them in one line each, by title: kept in step with the files.
  for (const doc of ['profile.md', 'profile.zh-CN.md']) {
    const text = readFileSync(join(REPO, 'docs', 'spec', doc), 'utf8');
    const line = text.split('\n').find((l) => l.includes('<!-- agent-media-apps -->'));
    assert.ok(line, `${doc} lists the apps`);
    const named = pictureApps.map((p) => p.title).filter((title) => line.includes(title));
    assert.deepEqual(named, pictureApps.map((p) => p.title), `${doc}: ${line}`);
  }
});

test("agentMedia: some media kinds, each once; an adapter may say it, a malformed one is dropped, a person's file refused", () => {
  assert.deepEqual(validAgentMedia(['image']), ['image']);
  assert.deepEqual(validAgentMedia([]), []);
  assert.deepEqual(validAgentMedia(['speech', 'image']), ['speech', 'image']);
  for (const bad of [['hologram'], ['image', 'image'], 'image', [1], null, ['speech', 'transcript', 'image', 'image']]) assert.equal(validAgentMedia(bad), null, JSON.stringify(bad));
  // In the kinds' order, whatever the profile's; nothing for a profile without one or with a malformed one.
  assert.deepEqual(agentMediaOf({ agentMedia: ['image', 'speech'] }), ['speech', 'image']);
  assert.deepEqual(agentMediaOf({}), []);
  assert.deepEqual(agentMediaOf({ agentMedia: ['hologram'] as never }), []);
  // Every shipped profile's field, where there is one, is well formed, and harnessProfile reads it as written.
  for (const file of readdirSync(shippedProfilesDir()).filter((f) => f.endsWith('.json'))) {
    const raw = JSON.parse(readFileSync(join(shippedProfilesDir(), file), 'utf8')) as HarnessProfile;
    if (raw.agentMedia === undefined) continue;
    assert.ok(validAgentMedia(raw.agentMedia), file);
    assert.deepEqual(harnessProfile(raw.name).agentMedia, raw.agentMedia, file);
  }
  assert.deepEqual(sanitizeAdapterProfile({ agentMedia: ['image'] }).profile, { agentMedia: ['image'] });
  assert.deepEqual(sanitizeAdapterProfile({ agentMedia: ['image', 'hologram'] }), { profile: {}, dropped: ['agentMedia'] });
  assert.throws(() => addUserProfile({ name: 'own-media-app', agentMedia: ['pictures'] }), /"agentMedia" is a list of the media kinds/);
});

test('an app that makes pictures itself: a type read, a new artifact and one taken over say to use its own tool first', async () => {
  for (const profile of pictureApps) {
    const caller = as(profile.name);
    // A type read before any artifact.
    const read = await call(caller, { action: 'read', type_url: 'open-artifacts://type/page' });
    assert.equal(read.error, undefined, JSON.stringify(read.error));
    let found = section(read);
    assert.match(found.lines.find((l) => l.startsWith('- image:'))!, ownLine(profile.title), profile.name);
    assert.match(found.own!, /^If your app has its own tool for speech, transcript, music, sfx or video \(built into the app, not an API billed per call\), use it first/);
    let media = read.media as MediaOffers;
    assert.deepEqual([media.first?.image, media.app?.name, media.app?.title], ['app', profile.name, profile.title]);

    // A new artifact.
    const made = await call(caller, { action: 'publish', type_url: 'open-artifacts://type/page', title: `${profile.title} page`, folder: join(workspace, `made-${n}`), open: 'never' });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    found = section(made);
    assert.match(found.lines.find((l) => l.startsWith('- image:'))!, ownLine(profile.title), profile.name);
    media = made.media as MediaOffers;
    assert.equal(media.first?.image, 'app');
    assert.equal(media.image?.name, 'fix', 'the source is listed still, as the fallback');
    // `media` without kind says the same.
    const offers = (await call(caller, { action: 'call', url: made.url, name: 'media' })).media as MediaOffers;
    assert.deepEqual([offers.first?.image, offers.app?.name], ['app', profile.name]);

    // One another session made, taken over.
    const root = join(workspace, `taken-${++n}`);
    mkdirSync(root, { recursive: true });
    const id = daemon.store.create({ root, type: 'page', owner: as('somebody'), title: 'Taken' }).id;
    const adopted = await call(caller, { action: 'adopt', url: `open-artifacts://artifact/${id}` });
    assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
    assert.match(section(adopted).lines.find((l) => l.startsWith('- image:'))!, ownLine(profile.title), profile.name);
  }
});

test('an app that says nothing, or none known: the general advice for every kind, the sources\' lines', async () => {
  for (const harness of ['claude-code', 'cli']) {
    const read = await call(as(harness), { action: 'read', type_url: 'open-artifacts://type/page' });
    const found = section(read);
    assert.match(found.own!, /^If your app has its own tool for image, speech, transcript, music, sfx or video \(built into the app, not an API billed per call\), use it first and store the file with upload, adding provenance: \{kind, app: true, request: \{prompt\} or \{text\}\}; else call media\.$/);
    assert.match(found.lines.find((l) => l.startsWith('- image:'))!, /^- image: Fixture\. /);
    const media = read.media as MediaOffers;
    assert.deepEqual(media.first, { speech: 'either', transcript: 'either', image: 'either', music: 'either', sfx: 'either', video: 'either' });
    assert.equal(media.app, undefined);
  }
});

test('the person pins pictures to their source: refused from an agent\'s session, audited, and every app uses the source', async () => {
  const set = (body: unknown, extra: Record<string, string> = {}) =>
    fetch(`${state.url}/api/open-artifacts.media.set`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}`, ...extra }, body: JSON.stringify(body) });
  const agent = await set({ prefer: { image: 'source' } }, { 'x-open-artifacts-agent': 'codex session codex-1' });
  assert.equal(agent.status, 403);
  assert.match(((await agent.json()) as { message: string }).message, /for the person to decide/);
  assert.equal(readModels(modelsFile()).media?.prefer, undefined, 'nothing changed');
  // Full agent access, the person's own choice, still leaves media sources and their tools to the person.
  const access = (value: string | null) =>
    fetch(`${state.url}/api/open-artifacts.config.set`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` }, body: JSON.stringify({ key: 'agentAccess', value }) });
  const full = await access('full');
  assert.equal(full.status, 200, await full.clone().text());
  try {
    for (const [route, body] of [['media.set', { prefer: { image: 'source' } }], ['media.remove', { name: 'fix' }], ['media.tools', {}], ['media.test', { name: 'fix', kind: 'image' }]] as const) {
      const refused = await fetch(`${state.url}/api/open-artifacts.${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}`, 'x-open-artifacts-agent': 'codex session codex-1' },
        body: JSON.stringify(body),
      });
      assert.equal(refused.status, 403, `${route} with full access`);
    }
  } finally {
    assert.equal((await access(null)).status, 200);
  }
  assert.equal(readModels(modelsFile()).media?.prefer, undefined, 'nothing changed with full access either');

  const person = await set({ prefer: { image: 'source' } });
  assert.equal(person.status, 200, await person.clone().text());
  assert.deepEqual(((await person.json()) as MediaListResponse).prefer, { speech: 'app', transcript: 'app', image: 'source', music: 'app', sfx: 'app', video: 'app' });
  assert.match(readFileSync(join(TEST_HOME, 'logs', 'daemon.log'), 'utf8'), /audit: made image always come from the person's source, asked by /);
  try {
    for (const harness of [...pictureApps.map((p) => p.name), 'claude-code']) {
      const read = await call(as(harness), { action: 'read', type_url: 'open-artifacts://type/page' });
      const found = section(read);
      assert.equal(found.lines.find((l) => l.startsWith('- image:')), '- image: always Fixture (the person wants every picture from it, not from your own tool). Up to 2 a call; 1:1, 16:9; takes reference pictures.', harness);
      assert.equal((read.media as MediaOffers).first?.image, 'source');
      assert.doesNotMatch(found.own ?? '', /\bimage\b/, 'the general advice leaves the pinned kind out');
    }
  } finally {
    assert.equal((await set({ prefer: { image: 'app' } })).status, 200);
  }
  assert.equal(readModels(modelsFile()).media?.prefer, undefined, 'back to the default: no entry');
});

test('a file made with the app\'s own tool is kept as that app\'s (maker: app), whatever the agent says', async () => {
  const caller = as('codex');
  const root = join(workspace, `deck-${++n}`);
  mkdirSync(root, { recursive: true });
  const id = daemon.store.create({ root, type: 'slides', owner: caller, title: 'Deck' }).id;
  const url = `open-artifacts://artifact/${id}`;
  const upload = async (provenance: unknown, name: string): Promise<MediaProvenance | null> => {
    const file = join(workspace, `${name}-${n}.png`);
    // Each file its own bytes, so each is its own upload.
    writeFileSync(file, Buffer.concat([PNG, Buffer.from(name)]));
    const made = (await call(caller, { action: 'call', url, name: 'upload', args: { file, provenance } })) as { upload?: { url?: string }; error?: unknown };
    assert.ok(made.upload?.url, JSON.stringify(made));
    const kept = JSON.parse(readFileSync(join(root, MEDIA_PROVENANCE_FILE), 'utf8')) as { files: Record<string, MediaProvenance> };
    return kept.files[made.upload!.url!] ?? null;
  };
  const own = await upload({ kind: 'image', app: true, request: { prompt: 'A kite over the sea' } }, 'own');
  assert.deepEqual([own?.maker, own?.app, own?.source, own?.name, own?.by, own?.request.prompt], ['app', 'codex', 'Codex', 'Codex', 'agent', 'A kite over the sea']);
  // The agent cannot name another app (nor say a source made it): the session's is kept.
  const claimed = await upload({ kind: 'image', app: 'grok', maker: 'source', source: 'Image tool', request: { prompt: 'x' } }, 'claimed');
  assert.deepEqual([claimed?.maker, claimed?.app, claimed?.source], ['app', 'codex', 'Image tool']);
  // Another tool of the agent's: made by its app as well (so made again by asking the agent), named as the agent said.
  const other = await upload({ kind: 'image', source: 'A drawing script', request: { prompt: 'y' } }, 'other');
  assert.deepEqual([other?.maker, other?.app, other?.source], ['app', 'codex', 'A drawing script']);
  // Without app: true, a source is still asked for.
  const nameless = (await call(caller, { action: 'call', url, name: 'upload', args: { file: join(workspace, `own-${n}.png`), provenance: { kind: 'image' } } })) as { error?: { code?: string } };
  assert.equal(nameless.error?.code, 'invalid_argument');
});

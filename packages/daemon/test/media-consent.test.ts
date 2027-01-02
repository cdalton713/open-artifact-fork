/**
 * A page's and an editor's media calls through the daemon's Type API (`type.media`, `type.media.limits`,
 * `type.media.provenance`), against the media command fixture (`fixtures/media-source.mjs`, a local program: nothing
 * here reaches a service): the limits read without asking; the first call of a kind asks the person (`grant/ask` with
 * `cap: 'media'`), an allowance is kept by kind and source and asked again when the source changes; "Don't allow"
 * refuses with `not_granted`; the agent's own call never asks; `media.artifact` is the person's; and every stored file
 * gets a provenance record (by the page, the editor and the agent, and by an upload that says how it was made) that
 * never carries a key.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MEDIA_PROVENANCE_FILE, type DaemonState, type GrantAskEvent, type ImageResult, type MediaProvenance, type MediaStreamEvent, type SampleLibraryEvent, type SpeechResult } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { modelsFile, writeModels } from '../src/models/config.ts';
import { readProvenance, recordProvenance } from '../src/media/provenance.ts';
import { mediaProvenanceOf } from '@openartifactsai/protocol';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');
const KEY = 'sk-media-consent-SECRET-0123456789';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-media-consent-ws-');
const owner = { harness: 'away-app', session: 'chat-media-consent', workspace };
const events: SampleLibraryEvent[] = [];
const stop = new AbortController();
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  // Two sources of every kind: `fix` the default, `alt` the one an artifact may choose. `fix` has a key, which no
  // provenance record may carry.
  writeModels(
    {
      providers: {},
      media: {
        sources: {
          fix: { command: ['node', FIXTURE], kinds: ['speech', 'transcript', 'image'], apiKey: KEY, label: 'Fixture' },
          alt: { command: ['node', FIXTURE], kinds: ['speech', 'image'], label: 'Other fixture' },
        },
        default: { speech: 'fix', transcript: 'fix', image: 'fix' },
      },
    },
    modelsFile(),
  );
  const response = await fetch(`${state.url}/api/open-artifacts.events`, { headers: { authorization: `Bearer ${state.token}` }, signal: stop.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const data = buffer.slice(0, end).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
          buffer = buffer.slice(end + 2);
          if (data) events.push(JSON.parse(data));
        }
      }
    } catch {
      /* stopped */
    }
  })();
});

after(async () => {
  stop.abort();
  await daemon.close();
});

/** A page artifact of this test's own. */
function artifact(title: string): { id: string; root: string } {
  const root = join(workspace, `page-${++n}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Media</title><p>Media</p>');
  const id = daemon.store.create({ root, type: 'page', owner, title }).id;
  return { id, root };
}

const typeHeaders = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken('page')}` });
const personHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${state.token}`, ...extra });

/** One media call of a page (or an editor), its stream's lines. */
async function mediaCall(id: string, request: unknown, runtime: 'page' | 'editor' = 'page'): Promise<MediaStreamEvent[]> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.media`, { method: 'POST', headers: typeHeaders(), body: JSON.stringify({ id, view: `view-${runtime}`, runtime, request }) });
  assert.equal(response.status, 200);
  return (await response.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as MediaStreamEvent);
}

const asksOf = (id: string): GrantAskEvent[] => events.filter((e): e is GrantAskEvent => e.type === 'grant/ask' && (e as GrantAskEvent).artifactId === id);

async function answer(ask: string, allow: boolean): Promise<void> {
  const response = await fetch(`${state.url}/api/open-artifacts.grants.answer`, { method: 'POST', headers: personHeaders(), body: JSON.stringify({ ask, allow, ...(allow ? { provider: 'fix' } : {}) }) });
  assert.equal(response.status, 200, await response.clone().text());
}

async function provenance(id: string, ref: string): Promise<MediaProvenance | null> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.media.provenance?id=${id}&ref=${encodeURIComponent(ref)}`, { headers: typeHeaders() });
  assert.equal(response.status, 200);
  return ((await response.json()) as { provenance: MediaProvenance | null }).provenance;
}

test('limits are read without asking anybody', async () => {
  const { id } = artifact('Limits');
  const response = await fetch(`${state.url}/api/open-artifacts.type.media.limits?id=${id}`, { headers: typeHeaders() });
  assert.equal(response.status, 200);
  const offers = (await response.json()) as { image?: { name: string } | null; speech?: { name: string } | null };
  assert.equal(offers.image?.name, 'fix');
  assert.equal(offers.speech?.name, 'fix');
  assert.equal(asksOf(id).length, 0);
});

test('a page’s first picture asks; allowed, it is made, stored and recorded; the second asks nobody', async () => {
  const { id, root } = artifact('Pictures');
  const call = mediaCall(id, { kind: 'image', prompt: 'A lighthouse at dusk', aspect: '1:1' });
  const asked = await until(() => asksOf(id)[0]);
  assert.equal(asked.cap, 'media');
  assert.deepEqual(asked.media, { kind: 'image', source: 'fix', label: 'Fixture', remote: false });
  assert.deepEqual(asked.choices, [], 'an older Shell, which shows model asks only, finds nothing to pick');
  // The open question is listed for a Shell that loads now.
  const listed = (await (await fetch(`${state.url}/api/open-artifacts.grants.list?id=${id}`, { headers: personHeaders() })).json()) as { pending?: GrantAskEvent[] };
  assert.ok(listed.pending?.some((p) => p.ask === asked.ask));
  await answer(asked.ask, true);
  const lines = await call;
  const done = lines.at(-1) as Extract<MediaStreamEvent, { t: 'done' }>;
  assert.equal(done.t, 'done', JSON.stringify(lines));
  const image = done.result as ImageResult;
  assert.equal(image.images.length, 1);
  const ref = image.images[0]!.ref;
  assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/, 'kept as one of the page’s uploads');
  const record = await provenance(id, ref);
  assert.equal(record?.kind, 'image');
  assert.equal(record?.by, 'page');
  assert.equal(record?.maker, 'source', 'made through a media source');
  assert.equal(record?.app, undefined);
  assert.equal(record?.source, 'Fixture');
  assert.equal(record?.name, 'fix');
  assert.equal(record?.request?.prompt, 'A lighthouse at dusk');
  // The record file goes with the folder, and has no key in it.
  const file = join(root, MEDIA_PROVENANCE_FILE);
  assert.ok(existsSync(file));
  assert.equal(readFileSync(file, 'utf8').includes(KEY), false, 'no key in the provenance file');
  // Allowed for pictures with `fix`: the next picture asks nobody.
  const again = await mediaCall(id, { kind: 'image', prompt: 'The same, at night' });
  assert.equal(again.at(-1)!.t, 'done', JSON.stringify(again));
  assert.equal(asksOf(id).length, 1);
  // Kept by kind: speech asks on its own.
  const speech = mediaCall(id, { kind: 'speech', lines: [{ text: 'Hello there.' }] });
  const second = await until(() => asksOf(id)[1]);
  assert.equal(second.media?.kind, 'speech');
  await answer(second.ask, true);
  const spoken = (await speech).at(-1) as Extract<MediaStreamEvent, { t: 'done' }>;
  assert.equal(spoken.t, 'done');
  const clip = (spoken.result as SpeechResult).clips[0]!;
  const said = await provenance(id, clip.ref);
  assert.equal(said?.kind, 'speech');
  assert.equal(said?.request?.text, 'Hello there.');
  assert.equal(readFileSync(file, 'utf8').includes(KEY), false);
});

test('an editor’s call is asked about the same way and recorded as the editor’s', async () => {
  const { id } = artifact('Editor');
  const call = mediaCall(id, { kind: 'image', prompt: 'A chart icon' }, 'editor');
  const asked = await until(() => asksOf(id)[0]);
  await answer(asked.ask, true);
  const done = (await call).at(-1) as Extract<MediaStreamEvent, { t: 'done' }>;
  assert.equal(done.t, 'done');
  assert.equal((await provenance(id, (done.result as ImageResult).images[0]!.ref))?.by, 'editor');
});

test('"Don’t allow": not_granted, then and later, without asking again', async () => {
  const { id } = artifact('Refused');
  const call = mediaCall(id, { kind: 'image', prompt: 'Anything' });
  const asked = await until(() => asksOf(id)[0]);
  await answer(asked.ask, false);
  const refused = (await call).at(-1) as Extract<MediaStreamEvent, { t: 'error' }>;
  assert.equal(refused.t, 'error');
  assert.equal(refused.code, 'not_granted');
  const later = (await mediaCall(id, { kind: 'speech', lines: [{ text: 'Hi.' }] })).at(-1) as Extract<MediaStreamEvent, { t: 'error' }>;
  assert.equal(later.code, 'not_granted');
  assert.equal(asksOf(id).length, 1);
});

test('another source for the artifact asks again; the route is the person’s, not an agent’s', async () => {
  const { id } = artifact('Switch');
  const first = mediaCall(id, { kind: 'image', prompt: 'One' });
  await answer((await until(() => asksOf(id)[0])).ask, true);
  assert.equal((await first).at(-1)!.t, 'done');
  // From inside an agent's session: refused.
  const agent = await fetch(`${state.url}/api/open-artifacts.media.artifact`, {
    method: 'POST',
    headers: personHeaders({ 'x-open-artifacts-agent': 'away-app' }),
    body: JSON.stringify({ artifactId: id, kind: 'image', source: 'alt' }),
  });
  assert.equal(agent.status, 403);
  // The person: pictures of this artifact come from `alt` now.
  const person = await fetch(`${state.url}/api/open-artifacts.media.artifact`, { method: 'POST', headers: personHeaders(), body: JSON.stringify({ artifactId: id, kind: 'image', source: 'alt' }) });
  assert.equal(person.status, 200, await person.clone().text());
  const bad = await fetch(`${state.url}/api/open-artifacts.media.artifact`, { method: 'POST', headers: personHeaders(), body: JSON.stringify({ artifactId: id, kind: 'transcript', source: 'alt' }) });
  assert.equal(bad.status, 400, 'alt makes no transcripts');
  const second = mediaCall(id, { kind: 'image', prompt: 'Two' });
  const asked = await until(() => asksOf(id)[1]);
  assert.equal(asked.media?.source, 'alt', 'allowed with fix, asked again for alt');
  await answer(asked.ask, true);
  assert.equal((await second).at(-1)!.t, 'done');
  // Forgetting asks again with the same source.
  const forget = await fetch(`${state.url}/api/open-artifacts.media.artifact`, { method: 'POST', headers: personHeaders(), body: JSON.stringify({ artifactId: id, forget: true }) });
  assert.equal(forget.status, 200);
  const third = mediaCall(id, { kind: 'image', prompt: 'Three' });
  const asked3 = await until(() => asksOf(id)[2]);
  await answer(asked3.ask, false);
  assert.equal(((await third).at(-1) as { code?: string }).code, 'not_granted');
});

test('a page names its files by upload only', async () => {
  const { id } = artifact('Paths');
  const lines = await mediaCall(id, { kind: 'transcript', audio: '/etc/hosts' });
  assert.equal((lines.at(-1) as { code?: string }).code, 'invalid_request');
  assert.equal(asksOf(id).length, 0);
});

test('the agent’s own call never asks, and its files are recorded as the agent’s', async () => {
  const { id } = artifact('Agent');
  const result = (await daemon.tools.call('Artifact', { action: 'call', url: `open-artifacts://artifact/${id}`, name: 'media', args: { kind: 'image', prompt: 'An agent picture' } }, owner)) as unknown as ImageResult;
  assert.ok(result.images?.length, JSON.stringify(result));
  assert.equal(asksOf(id).length, 0, 'the agent is never asked about');
  const record = await provenance(id, result.images[0]!.ref);
  assert.equal(record?.by, 'agent');
  assert.equal(record?.maker, 'source', 'the agent’s media call is made by the source, not by its app');
});

test('an upload that says how it was made: checked, stripped before the type sees it, recorded without a key', async () => {
  const root = join(workspace, `deck-${++n}`);
  mkdirSync(root, { recursive: true });
  const id = daemon.store.create({ root, type: 'slides', owner, title: 'Deck' }).id;
  const url = `open-artifacts://artifact/${id}`;
  const png = join(workspace, `made-${n}.png`);
  // A 1×1 PNG.
  writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));
  const wrong = (await daemon.tools.call('Artifact', { action: 'call', url, name: 'upload', args: { file: png, provenance: { kind: 'hologram', source: 'mine' } } }, owner)) as { error?: { code?: string } };
  assert.equal(wrong.error?.code, 'invalid_argument', JSON.stringify(wrong));
  const made = (await daemon.tools.call(
    'Artifact',
    { action: 'call', url, name: 'upload', args: { file: png, provenance: { kind: 'image', source: 'my-tool', model: 'img-2', request: { prompt: `a dot, key ${KEY}` }, apiKey: KEY, maker: 'source', app: 'not-me' } } },
    owner,
  )) as { upload?: { url?: string }; error?: unknown };
  assert.ok(made.upload?.url, JSON.stringify(made));
  const record = await fetch(`${state.url}/api/open-artifacts.type.media.provenance?id=${id}&ref=${encodeURIComponent(made.upload!.url!)}`, { headers: { authorization: `Bearer ${daemon.typeToken('slides')}` } });
  const kept = ((await record.json()) as { provenance: MediaProvenance | null }).provenance;
  assert.equal(kept?.by, 'agent');
  assert.equal(kept?.source, 'my-tool');
  assert.equal(kept?.model, 'img-2');
  // Who made it is the daemon's to say: the agent's app (its harness), whatever the agent wrote.
  assert.equal(kept?.maker, 'app');
  assert.equal(kept?.app, owner.harness);
  assert.equal(readFileSync(join(root, MEDIA_PROVENANCE_FILE), 'utf8').includes(KEY), false, 'no key in the provenance file');
});

test('provenance: checked, bounded, keys dropped, and kept per stored file', () => {
  const at = new Date().toISOString();
  const bad = mediaProvenanceOf({ kind: 'hologram', source: 'x' }, 'agent', at);
  assert.ok('problem' in bad);
  const keyed = mediaProvenanceOf({ kind: 'image', source: 'mine', model: 'm1', request: { prompt: `use ${KEY}` }, apiKey: KEY, extra: 1 }, 'agent', at);
  assert.ok(!('problem' in keyed));
  assert.equal(JSON.stringify(keyed).includes(KEY), false, 'a key-looking string is not kept');
  assert.equal((keyed as unknown as Record<string, unknown>).extra, undefined, 'unknown keys are dropped');
  const root = tempDir('open-artifacts-provenance-');
  recordProvenance(root, '/_blob/0123456789abcdef0123456789abcdef', keyed as MediaProvenance);
  assert.equal(readProvenance(root).files['/_blob/0123456789abcdef0123456789abcdef']?.source, 'mine');
});

test('provenance: who made it, given by the daemon, kept, and read back for records without it', () => {
  const at = new Date().toISOString();
  const given = { kind: 'image', source: 'mine', request: { prompt: 'a dot' }, maker: 'source', app: 'liar' };
  const upload = mediaProvenanceOf(given, 'agent', at, { maker: 'app', app: 'codex' }) as MediaProvenance;
  assert.deepEqual([upload.maker, upload.app], ['app', 'codex'], 'the daemon’s word, not the agent’s');
  const call = mediaProvenanceOf(given, 'editor', at, { maker: 'source' }) as MediaProvenance;
  assert.deepEqual([call.maker, call.app], ['source', undefined], 'a source keeps no app');
  // Read back from the file: the record's own maker.
  assert.deepEqual([(mediaProvenanceOf({ ...upload }, 'agent', at) as MediaProvenance).maker, (mediaProvenanceOf({ ...upload }, 'agent', at) as MediaProvenance).app], ['app', 'codex']);
  assert.equal((mediaProvenanceOf({ ...call, by: 'agent' }, 'agent', at) as MediaProvenance).maker, 'source');
  // A record kept before `maker`: the agent's is the app's (ask the agent again), a page's or an editor's the source's.
  const old = { kind: 'image', source: 'mine', request: {} };
  assert.equal((mediaProvenanceOf(old, 'agent', at) as MediaProvenance).maker, 'app');
  assert.equal((mediaProvenanceOf(old, 'page', at) as MediaProvenance).maker, 'source');
  assert.equal((mediaProvenanceOf(old, 'editor', at) as MediaProvenance).maker, 'source');
  const root = tempDir('open-artifacts-provenance-maker-');
  recordProvenance(root, '/_blob/00000000000000000000000000000001', upload);
  writeFileSync(join(root, MEDIA_PROVENANCE_FILE), JSON.stringify({ v: 1, files: { ...readProvenance(root).files, '/_blob/00000000000000000000000000000002': { ...old, by: 'page', at } } }));
  const files = readProvenance(root).files;
  assert.deepEqual([files['/_blob/00000000000000000000000000000001']?.maker, files['/_blob/00000000000000000000000000000001']?.app], ['app', 'codex']);
  assert.equal(files['/_blob/00000000000000000000000000000002']?.maker, 'source');
});

/**
 * A snapshot whose link ends by itself (`web-share.ts`), against a fake share service: the time goes with a first share
 * and is kept as the service answers it; it is changed and taken away; an update never moves it; a service that does not
 * end links is never asked, and one that says it does and then does not is held to it (nothing goes live); once the time
 * is over the share is read again by itself and is `expired`, its folders told; what is changed then says so; shared
 * again it gets a new link; and a time that passed only by this computer's clock ends nothing.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_SETTINGS, type ArtifactWebShare, type OpenArtifactsSettings } from '@openartifactsai/protocol';
import { ArtifactStore } from '../src/store.ts';
import { WebShareHub, readExpiresIn, type WebShareHubOptions } from '../src/web-share.ts';
import { startFakeShareServer, type FakeShareOptions, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
const store = new ArtifactStore();
const servers: FakeShareServer[] = [];
const hubs: WebShareHub[] = [];

after(async () => {
  for (const hub of hubs) hub.close();
  for (const server of servers) await server.close();
});

interface Rig {
  fake: FakeShareServer;
  hub: WebShareHub;
  logs: string[];
  ended: Array<{ id: string; how: string }>;
}

async function rig(fakeOptions: FakeShareOptions = { expiry: true }, hubOptions: Partial<WebShareHubOptions> = {}): Promise<Rig> {
  const fake = await startFakeShareServer(fakeOptions);
  servers.push(fake);
  const logs: string[] = [];
  const ended: Rig['ended'] = [];
  const settings = (): OpenArtifactsSettings => ({ ...DEFAULT_SETTINGS, share: { endpoint: fake.origin } });
  const hub = new WebShareHub({
    store,
    settings,
    version: '0.30.0',
    browse: null,
    log: (line) => logs.push(line),
    watch: false,
    retryMs: 5,
    autoDelayMs: 60,
    autoMinIntervalMs: 0,
    expiry: async () => ({}),
    shareEnded: (id, _share, how) => void ended.push({ id, how }),
    ...hubOptions,
  });
  hubs.push(hub);
  await hub.signIn({ browse: false });
  fake.approve();
  await hub.signInResult(undefined, 5000);
  return { fake, hub, logs, ended };
}

function artifact(): { id: string; root: string } {
  const root = tempDir('open-artifacts-expiry-');
  writeFileSync(join(root, 'a.json'), '1');
  return { id: store.create({ root, type: 'slides', title: 'Quarterly plan', typeRelease: '1.2.0' }).id, root };
}

/** Moves the kept time to `ms` from now, as if the share had been made earlier. */
function keptUntil(id: string, ms: number): void {
  const record = store.require(id);
  store.update(id, { share: { ...record.share!, expires_at: new Date(Date.now() + ms).toISOString() } as ArtifactWebShare, updatedAt: record.updatedAt });
}

const about = (iso: string | null | undefined, seconds: number): void => {
  const off = Math.abs(Date.parse(iso ?? '') - (Date.now() + seconds * 1000));
  assert.ok(off < 60_000, `${iso} is not about ${seconds} s from now`);
};

const calls = (r: Rig, method: string): number => r.fake.requests.filter((q) => q.method === method && q.path.startsWith('/api/v1/shares')).length;

test('expires_in as a request may say it: null, whole seconds in the limits, or a refusal', () => {
  assert.equal(readExpiresIn(undefined), undefined);
  assert.equal(readExpiresIn(null), null);
  assert.equal(readExpiresIn(HOUR), HOUR);
  for (const value of ['7d', 0, 59, HOUR + 0.5, 3651 * DAY, true, Number.NaN]) assert.throws(() => readExpiresIn(value), { code: 'invalid_argument' }, String(value));
});

test('a first share with a time keeps the end the service answers; an update never moves it', async () => {
  const r = await rig();
  const { id, root } = artifact();
  const view = await r.hub.share(id, { expires_in: 7 * DAY });
  about(view.share?.expires_at, 7 * DAY);
  assert.equal(r.fake.shares.get(view.share!.id)?.expires_at, view.share?.expires_at);
  writeFileSync(join(root, 'a.json'), '2');
  const updated = await r.hub.update(id);
  assert.notEqual(updated.share?.content_id, view.share?.content_id);
  assert.equal(updated.share?.expires_at, view.share?.expires_at);
  // Without one, there is none.
  const other = artifact();
  assert.equal((await r.hub.share(other.id)).share?.expires_at, undefined);
});

test('the time is changed, counted from now, and taken away; nothing else of the share moves', async () => {
  const r = await rig();
  const { id } = artifact();
  const first = await r.hub.share(id, { allow_copy: false });
  let view = await r.hub.settings(id, { expires_in: 5 * HOUR });
  about(view.share?.expires_at, 5 * HOUR);
  assert.equal(view.share?.allow_copy, false);
  assert.equal(view.share?.digest, first.share?.digest);
  view = await r.hub.settings(id, { expires_in: 30 * DAY });
  about(view.share?.expires_at, 30 * DAY);
  view = await r.hub.settings(id, { expires_in: null });
  assert.equal(view.share?.expires_at, undefined);
  assert.equal(r.fake.shares.get(first.share!.id)?.expires_at, null);
  assert.equal(view.behind, false);
});

test('a time set or moved from another computer is learnt when the share is read again', async () => {
  const r = await rig();
  const { id } = artifact();
  const { share } = await r.hub.share(id);
  const end = new Date(Date.now() + 2 * DAY * 1000).toISOString();
  r.fake.shares.get(share!.id)!.expires_at = end;
  assert.equal((await r.hub.refresh(id)).share?.expires_at, end);
  r.fake.shares.get(share!.id)!.expires_at = null;
  assert.equal((await r.hub.refresh(id)).share?.expires_at, undefined);
});

test('a service that ends no link: a time is refused before anything is sent; never is already so', async () => {
  const r = await rig({}, { expiry: async () => null });
  const { id } = artifact();
  await assert.rejects(r.hub.share(id, { expires_in: DAY }), { code: 'unsupported' });
  assert.equal(calls(r, 'POST'), 0);
  assert.equal(store.require(id).share ?? null, null);
  await r.hub.share(id, { expires_in: null });
  await assert.rejects(r.hub.settings(id, { expires_in: DAY }), { code: 'unsupported' });
  await r.hub.settings(id, { expires_in: null });
  assert.equal(calls(r, 'PATCH'), 0);
});

test('a time set before is taken away also where the site no longer offers any; a new one is refused', async () => {
  let offered: { max?: number } | null = {};
  const r = await rig({ expiry: true }, { expiry: async () => offered });
  const { id } = artifact();
  const share = (await r.hub.share(id, { expires_in: DAY })).share!;
  offered = null;
  await assert.rejects(r.hub.settings(id, { expires_in: 2 * DAY }), { code: 'unsupported' });
  about(r.fake.shares.get(share.id)?.expires_at, DAY);
  assert.equal((await r.hub.settings(id, { expires_in: null })).share?.expires_at, undefined);
  assert.equal(r.fake.shares.get(share.id)?.expires_at ?? null, null);
});

test('a service that takes the time and does not say when the link ends is held to it: nothing goes live', async () => {
  // It says it ends links (`expiry` of the hub), and ignores the field, as a service from before it does.
  const r = await rig({});
  const { id } = artifact();
  await assert.rejects(r.hub.share(id, { expires_in: DAY }), { code: 'unsupported' });
  assert.equal(store.require(id).share ?? null, null);
  assert.ok([...r.fake.shares.values()].every((s) => s.status === 'revoked'), 'the unfinished share is deleted there');
  assert.equal(r.fake.uploads.length, 0, 'no file went up');
  await r.hub.share(id);
  await assert.rejects(r.hub.settings(id, { expires_in: DAY }), { code: 'unsupported' });
  assert.equal(store.require(id).share?.expires_at, undefined);
});

test('more than the service takes is refused here, with its limit', async () => {
  const r = await rig({ expiry: { max: 7 * DAY } }, { expiry: async () => ({ max: 7 * DAY }) });
  const { id } = artifact();
  await assert.rejects(r.hub.share(id, { expires_in: 8 * DAY }), { code: 'invalid_argument', message: /after 7 days at most/ });
  about((await r.hub.share(id, { expires_in: 7 * DAY })).share?.expires_at, 7 * DAY);
});

test('once the time is over the share is read again by itself: expired, its folders told, and shared again at a new link', async () => {
  const r = await rig();
  const { id } = artifact();
  const { share } = await r.hub.share(id, { expires_in: HOUR });
  r.fake.runOut(share!.id);
  // As a computer that was off meanwhile finds it: the time is long over when the daemon starts.
  keptUntil(id, -60_000);
  r.hub.start();
  await until(() => !store.require(id).share);
  const view = r.hub.status(id);
  assert.equal(view.ended?.status, 'expired');
  assert.equal(view.ended?.url, share!.url);
  assert.deepEqual(r.ended, [{ id, how: 'expired' }]);
  const again = await r.hub.share(id);
  assert.notEqual(again.share?.url, share!.url);
  assert.equal(again.share?.expires_at, undefined, 'the time went with the old link');
  assert.equal(again.ended, null);
});

test('a time over only by this computer’s clock ends nothing: the service still has it', async () => {
  const r = await rig();
  const { id } = artifact();
  const { share } = await r.hub.share(id, { expires_in: DAY });
  keptUntil(id, -60_000);
  r.hub.start();
  // Read again: the service's own end is kept, and the link stays shared.
  await until(() => store.require(id).share?.expires_at === share!.expires_at);
  assert.equal(r.hub.status(id).ended, null);
  assert.deepEqual(r.ended, []);
});

test('the service cannot be asked when the time is over: the share stays until it can', async () => {
  const r = await rig();
  const { id } = artifact();
  const { share } = await r.hub.share(id, { expires_in: HOUR });
  r.fake.runOut(share!.id);
  keptUntil(id, -60_000);
  r.fake.failNext('GET', /\/shares\/[^/]+$/, { status: 503, code: 'server_failed', times: 20 });
  r.hub.start();
  await until(() => r.logs.some((line) => line.includes(`could not ask about ${id}`)));
  assert.equal(store.require(id).share?.id, share!.id);
});

test('changing or updating a share whose time ran out unseen says so, and what to do', async () => {
  const r = await rig();
  const one = artifact();
  const two = artifact();
  const first = await r.hub.share(one.id, { expires_in: HOUR });
  const second = await r.hub.share(two.id, { expires_in: HOUR });
  r.fake.runOut(first.share!.id);
  r.fake.runOut(second.share!.id);
  writeFileSync(join(one.root, 'a.json'), '2');
  await assert.rejects(r.hub.update(one.id), { code: 'conflict', message: /has expired/ });
  assert.equal(r.hub.status(one.id).ended?.status, 'expired');
  await assert.rejects(r.hub.settings(two.id, { expires_in: DAY }), { code: 'conflict', message: /has expired/ });
  assert.equal(r.hub.status(two.id).ended?.status, 'expired');
});

test('taken down, restored and shared again: the time asked for now holds, not the one it had', async () => {
  const r = await rig();
  const { id } = artifact();
  const { share } = await r.hub.share(id, { expires_in: DAY });
  // Its files gone (pending): the upload sends them again, and the time goes with it.
  r.fake.takeDown(share!.id);
  await r.hub.refresh(id);
  r.fake.restore(share!.id);
  const again = await r.hub.share(id, { expires_in: 3 * DAY });
  assert.equal(again.share?.id, share!.id);
  about(again.share?.expires_at, 3 * DAY);
  // Its files kept (live): shared again without a time, it has none.
  r.fake.takeDown(share!.id);
  await r.hub.refresh(id);
  r.fake.restore(share!.id, { kept: true });
  const forGood = await r.hub.share(id);
  assert.equal(forGood.share?.id, share!.id);
  assert.equal(forGood.share?.expires_at, undefined);
  assert.equal(r.fake.shares.get(share!.id)?.expires_at, null);
});

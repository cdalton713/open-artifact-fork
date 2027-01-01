import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeName, fullName, validateManifest, type DesktopManifest } from '../src/desktop-manifest.ts';
import { NOTICE_INTERVAL_MS, planUpdate, shouldNotify, shownVersion, type Installed, type RuntimeOffer } from '../src/update-plan.ts';

const SHELL = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const app = (version: string, more: Partial<DesktopManifest> = {}): DesktopManifest => ({
  schema: 1, version, shell: SHELL, codeId: 'c'.repeat(64), minRuntime: version, importantSince: null,
  full: { name: fullName(version), size: 166_000_000, sha256: 'd'.repeat(64) },
  code: { name: codeName(version), size: 1_000_000, sha256: 'e'.repeat(64) }, ...more,
});
const here = (more: Partial<Installed> = {}): Installed => ({ code: '1.0.0', shell: SHELL, runtime: '1.0.0', badCode: [], ...more });
const npm = (version: string | null, more: Partial<NonNullable<RuntimeOffer['available']>> = {}): RuntimeOffer => ({
  allowed: true, available: version ? { version, size: 900_000, important: false, minDesktop: null, ...more } : null,
});
const off: RuntimeOffer = { allowed: false, available: { version: '1.1.0', size: 1, important: false, minDesktop: null } };
const parts = (...args: Parameters<typeof planUpdate>) => planUpdate(...args).plan?.parts ?? null;

test('nothing new is no update', () => {
  assert.deepEqual(planUpdate(here(), null, npm(null)), { plan: null, waiting: null });
  assert.deepEqual(planUpdate(here(), app('1.0.0'), npm(null)), { plan: null, waiting: null });
});

test('only the service changed: only it is downloaded, and the app stays open', () => {
  assert.deepEqual(planUpdate(here(), app('1.0.0'), npm('1.2.0')).plan, { parts: ['runtime'], version: '1.2.0', size: 900_000, important: false, restart: 'service' });
});

test('the app changed and the app around it did not: its code, after the runtime it needs', () => {
  assert.deepEqual(planUpdate(here(), app('1.1.0'), npm('1.1.0')).plan, { parts: ['runtime', 'code'], version: '1.1.0', size: 1_900_000, important: false, restart: 'app' });
  // Another app brought that runtime already: nothing but the code, and never the whole app by itself.
  assert.deepEqual(parts(here({ runtime: '1.1.0' }), app('1.1.0'), npm(null)), ['code']);
  // A later runtime than the app's own release.
  assert.deepEqual(planUpdate(here(), app('1.1.0'), npm('1.3.0')).plan?.version, '1.3.0');
  // Code that works with an older runtime.
  assert.deepEqual(parts(here(), app('1.1.0', { minRuntime: '1.0.0' }), off), ['code']);
});

test('the whole app: another shell, no pack, a pack that did not start, or a build that takes none', () => {
  for (const [installed, manifest] of [
    [here(), app('1.1.0', { shell: OTHER })],
    [here(), app('1.1.0', { code: null })],
    [here({ badCode: ['1.1.0'] }), app('1.1.0')],
    [here({ shell: null }), app('1.1.0')],
  ] as const) assert.deepEqual(planUpdate(installed, manifest, npm('1.1.0')).plan, { parts: ['full'], version: '1.1.0', size: 166_000_000, important: false, restart: 'app' });
  // It carries its own runtime; a newer one still comes with it.
  assert.deepEqual(parts(here(), app('1.1.0', { shell: OTHER }), npm('1.2.0')), ['runtime', 'full']);
});

test('npm is behind GitHub: the app waits, then takes the whole one', () => {
  assert.deepEqual(planUpdate(here(), app('1.1.0'), npm(null)), { plan: null, waiting: '1.1.0' });
  const behind = planUpdate(here(), app('1.2.0'), npm('1.1.0'));
  assert.deepEqual([behind.plan?.parts, behind.plan?.version, behind.waiting], [['runtime'], '1.1.0', '1.2.0']);
  assert.deepEqual(planUpdate(here(), app('1.1.0'), npm(null), { waited: true }).plan?.parts, ['full']);
});

test('runtime updates off, bundled or pinned: never offered, and the app does not wait for one', () => {
  assert.deepEqual(planUpdate(here(), app('1.0.0'), off), { plan: null, waiting: null });
  assert.deepEqual(planUpdate(here(), app('1.1.0'), off), { plan: { parts: ['full'], version: '1.1.0', size: 166_000_000, important: false, restart: 'app' }, waiting: null });
  assert.deepEqual(parts(here({ runtime: '1.1.0' }), app('1.1.0'), off), ['code']);
  assert.deepEqual(parts(here(), app('1.1.0'), { ...npm('1.0.5'), pinned: true }), ['full']);
  assert.deepEqual(parts(here(), app('1.0.0'), { ...npm('1.0.5'), pinned: true }), ['runtime']);
});

test('a runtime that needs a newer app is not offered before that app is', () => {
  assert.equal(planUpdate(here(), app('1.0.0'), npm('1.2.0', { minDesktop: '1.1.0' })).plan, null);
  assert.deepEqual(parts(here(), app('1.1.0'), npm('1.2.0', { minDesktop: '1.1.0' })), ['runtime', 'code']);
});

test('the runtime here is not known yet: the app is not offered a pack it may not run with', () => {
  assert.deepEqual(planUpdate(here({ runtime: null }), app('1.1.0'), npm(null)), { plan: null, waiting: '1.1.0' });
});

test('importance goes by the version installed, so a skipped release still counts', () => {
  assert.equal(planUpdate(here(), app('1.3.0', { importantSince: '1.1.0' }), npm('1.3.0')).plan?.important, true);
  assert.equal(planUpdate(here({ code: '1.1.0' }), app('1.3.0', { importantSince: '1.1.0' }), npm('1.3.0')).plan?.important, false);
  assert.equal(planUpdate(here(), null, npm('1.2.0', { important: true })).plan?.important, true);
});

test('one version is shown, and it never is the one an update is offered to', () => {
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.2.0' }), '1.2.0');
  assert.equal(shownVersion({ code: '1.1.0', runtime: '1.0.0' }), '1.1.0');
  assert.equal(shownVersion({ code: '1.0.0', runtime: null }), '1.0.0');
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.1.0' }, ['1.2.0']), '1.1.0', 'it does not go back when the code has an update');
  // The service moved first: the app is still the version it was.
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.1.0' }, ['1.1.0']), '1.0.0');
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.1.0' }, ['1.2.0', '1.1.0']), '1.0.0');
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.1.0' }, ['1.0.0']), '1.1.0', 'none is older');
});

test('a runtime older than the code is not an update, unless the person holds it there', () => {
  const behind = here({ code: '1.3.0' });
  const since = app('1.3.0', { minRuntime: '1.0.0' });
  assert.equal(parts(behind, since, npm('1.2.0')), null);
  assert.deepEqual(parts(behind, since, npm('1.3.0')), ['runtime']);
  assert.deepEqual(parts(behind, since, { ...npm('1.2.0'), pinned: true }), ['runtime']);
  // The same when that code is what the update brings.
  assert.deepEqual(parts(here(), since, npm('1.2.0')), ['code']);
});

test('a runtime that is a pre-release is compared, not refused', () => {
  assert.equal(shownVersion({ code: '1.0.0', runtime: '1.1.0-rc.1' }), '1.1.0-rc.1');
  assert.deepEqual(parts(here({ runtime: '1.1.0-rc.1' }), app('1.1.0'), npm('1.1.0')), ['runtime', 'code']);
});

test('told once a day at most, except what is important, asked for or on show', () => {
  const plan = planUpdate(here(), null, npm('1.2.0')).plan!;
  const now = 1_800_000_000_000;
  const quiet = { now, asked: false, onShow: false };
  const last = { at: now - 60_000, version: '1.1.0' };
  assert.equal(shouldNotify(plan, { at: 0, version: '' }, quiet), true);
  assert.equal(shouldNotify(plan, last, quiet), false);
  assert.equal(shouldNotify(plan, { ...last, at: now - NOTICE_INTERVAL_MS }, quiet), true);
  assert.equal(shouldNotify(plan, { ...last, version: '1.2.0' }, quiet), true, 'the same notice after a restart');
  assert.equal(shouldNotify(plan, { ...last, at: now + 60_000 }, quiet), true, 'a clock set back');
  assert.equal(shouldNotify(plan, last, { ...quiet, asked: true }), true);
  assert.equal(shouldNotify(plan, last, { ...quiet, onShow: true }), true);
  assert.equal(shouldNotify({ ...plan, important: true }, last, quiet), true);
});

test('a manifest is checked field by field', () => {
  const good = app('1.1.0', { importantSince: '1.0.5' });
  assert.deepEqual(validateManifest(JSON.parse(JSON.stringify(good)), '1.1.0'), good);
  for (const bad of [
    { version: '1.2.0' }, { schema: 2 }, { shell: 'x' }, { codeId: '' }, { minRuntime: '1.2.0' }, { minRuntime: undefined }, { importantSince: '2.0.0' },
    { full: { ...good.full, name: 'other.zip' } }, { full: { ...good.full, size: 0 } }, { code: { ...good.code!, sha256: 'x' } },
    { code: { ...good.code!, size: 64 * 1024 * 1024 } }, { code: { ...good.code!, name: '../x.zip' } },
  ]) assert.throws(() => validateManifest({ ...good, ...bad }, '1.1.0'), Error, JSON.stringify(bad));
});

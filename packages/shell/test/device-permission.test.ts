/** What the Shell decides about a page's devices, and where it keeps it. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeviceConsentUnit, DeviceStates } from '@openartifactsai/protocol';
import { browserDeviceConsent, daemonDeviceConsent, deviceConsentOf, memoryDeviceConsent } from '../src/lib/device-consent.ts';
import { COOLDOWN_MS, SETTLE_MS, createDevicePermissions, type DeviceAnswer, type DeviceRow, type DevicePermissionsOptions } from '../src/shell/device-permission.ts';

const ALL = ['camera', 'microphone', 'speech', 'geolocation', 'motion', 'screenshare', 'midi'];

interface Ui {
  /** The answers the person gives, in turn; `dismiss` once they run out. */
  answers: DeviceAnswer[];
  asked: DeviceConsentUnit[][];
  rows: DeviceRow[] | null;
  toggle(unit: DeviceConsentUnit, on: boolean): void;
  close(): void;
  hidden: boolean;
}

function setup(options: Partial<DevicePermissionsOptions> = {}) {
  const clock = { now: 1_000_000 };
  const ui: Ui = { answers: [], asked: [], rows: null, toggle: () => undefined, close: () => undefined, hidden: false };
  const consent = options.consent ?? memoryDeviceConsent();
  const permissions = createDevicePermissions({
    consent,
    visit: false,
    now: () => clock.now,
    ui: {
      ask: async (units) => {
        ui.asked.push([...units]);
        return ui.answers.shift() ?? 'dismiss';
      },
      panel(rows, toggle) {
        ui.rows = [...rows];
        let done!: () => void;
        const closed = new Promise<void>((resolve) => void (done = resolve));
        ui.toggle = toggle;
        ui.close = () => done();
        return { done: closed, close: () => done() };
      },
      hidden: () => ui.hidden,
    },
    ...options,
  });
  return { permissions, ui, clock, consent };
}

const turns = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe("a page's devices", () => {
  it('are undecided until asked, but screen capture has nothing to decide', async () => {
    const { permissions, ui } = setup();
    assert.deepEqual(await permissions.declare([...ALL, 'clipboard-read', 'camera']), {
      camera: 'prompt', microphone: 'prompt', speech: 'prompt', geolocation: 'prompt', motion: 'prompt', screenshare: 'granted', midi: 'prompt',
    });
    assert.deepEqual(ui.asked, []);
  });

  it('are granted or refused by the person, and speech goes with the microphone', async () => {
    const { permissions, ui, consent } = setup();
    await permissions.declare(ALL);
    ui.answers.push('allow');
    const states = await permissions.request(['speech'], false);
    assert.deepEqual(ui.asked, [['microphone']]);
    assert.equal(states.speech, 'granted');
    assert.equal(states.microphone, 'granted');
    ui.answers.push('deny');
    assert.equal((await permissions.request(['camera'], false)).camera, 'denied');
    assert.deepEqual(await consent.read(), { microphone: 'granted', camera: 'denied' });
    // Decided: no question.
    await permissions.request(['camera', 'microphone'], true);
    assert.equal(ui.asked.length, 2);
  });

  it('asks about everything undecided in one question, and only about what the page declares', async () => {
    const { permissions, ui } = setup();
    await permissions.declare(['camera', 'microphone', 'screenshare']);
    ui.answers.push('allow');
    await permissions.request(['camera', 'microphone', 'screenshare', 'geolocation', 'nothing'], false);
    assert.deepEqual(ui.asked, [['camera', 'microphone']]);
  });

  it('holds back after a question put away, until the cooldown ends or a click after it settles', async () => {
    const { permissions, ui, clock } = setup();
    await permissions.declare(['camera', 'geolocation']);
    await permissions.request(['camera'], false);
    assert.equal((await permissions.request(['geolocation'], false)).geolocation, 'prompt');
    assert.equal(ui.asked.length, 1, 'cooling down');
    await permissions.request(['geolocation'], true);
    assert.equal(ui.asked.length, 1, 'not even a click, just after');
    clock.now += SETTLE_MS + 1;
    await permissions.request(['geolocation'], true);
    assert.equal(ui.asked.length, 2, 'a click asks');
    clock.now += COOLDOWN_MS + 1;
    await permissions.request(['camera'], false);
    assert.equal(ui.asked.length, 2, 'two refusals: only clicks ask from here on');
    await permissions.request(['camera'], true);
    assert.equal(ui.asked.length, 3);
    clock.now += SETTLE_MS + 1;
    await permissions.request(['camera'], true);
    assert.equal(ui.asked.length, 3, 'a device put away twice is not asked for again');
  });

  it('asks nothing while the person is not looking', async () => {
    const { permissions, ui } = setup();
    await permissions.declare(['camera']);
    ui.hidden = true;
    assert.equal((await permissions.request(['camera'], true)).camera, 'prompt');
    assert.equal(await permissions.manage({ byPage: true }), null);
    assert.deepEqual(ui.asked, []);
  });

  it('neither asks about nor lists a device this window cannot hand to a frame', async () => {
    const { permissions, ui } = setup({ delegates: (name) => name !== 'midi' && name !== 'screenshare' });
    assert.deepEqual(await permissions.declare(['camera', 'midi', 'screenshare']), { camera: 'prompt', midi: 'unavailable', screenshare: 'unavailable' });
    await permissions.request(['midi'], true);
    assert.deepEqual(ui.asked, []);
    const open = permissions.manage({ byPage: false });
    await turns();
    assert.deepEqual(ui.rows, [{ unit: 'camera', on: false }]);
    ui.close();
    await open;
  });

  it('a visitor is offered fewer devices, and is asked at each visit', async () => {
    const { permissions, ui } = setup({ visit: true });
    const states = await permissions.declare(ALL);
    assert.equal(states.geolocation, 'unavailable');
    assert.equal(states.midi, 'unavailable');
    assert.equal(states.camera, 'prompt');
    await permissions.request(['geolocation', 'midi'], true);
    assert.deepEqual(ui.asked, []);
  });

  it('the panel lists what there is to decide, and writes what the person changes', async () => {
    const { permissions, ui, consent } = setup();
    await permissions.declare(['camera', 'microphone', 'speech', 'screenshare']);
    const closed = permissions.manage({ byPage: true });
    await turns();
    assert.deepEqual(ui.rows, [{ unit: 'camera', on: false }, { unit: 'microphone', on: false }]);
    ui.toggle('camera', true);
    ui.close();
    assert.equal((await closed)?.camera, 'granted');
    assert.deepEqual(await consent.read(), { camera: 'granted' });
  });

  it('closes the panel at once when a device the page has is taken back, and lists it as off after', async () => {
    const consent = memoryDeviceConsent();
    await consent.write(['camera'], 'granted');
    const { permissions, ui } = setup({ consent });
    await permissions.declare(['camera']);
    const closed = permissions.manage({ byPage: true });
    await turns();
    assert.deepEqual(ui.rows, [{ unit: 'camera', on: true }]);
    ui.toggle('camera', false);
    assert.equal((await closed)?.camera, 'denied');
  });

  it('opens the panel a few times for the page, and whenever the person asks', async () => {
    const { permissions, ui } = setup();
    await permissions.declare(['camera']);
    for (let i = 0; i < 4; i++) {
      const closed = permissions.manage({ byPage: true });
      await turns();
      ui.close();
      assert.ok(await closed);
    }
    assert.equal(await permissions.manage({ byPage: true }), null);
    const own = permissions.manage({ byPage: false });
    await turns();
    ui.close();
    assert.ok(await own);
  });

  it('tells the page of a change made in another tab', async () => {
    let heard: () => void = () => undefined;
    const consent = memoryDeviceConsent();
    const seen: DeviceStates[] = [];
    const { permissions } = setup({ consent: { ...consent, subscribe: (changed) => ((heard = changed), () => undefined) }, changed: (states) => seen.push(states) });
    await permissions.declare(['camera']);
    await consent.write(['camera'], 'denied');
    heard();
    await turns();
    assert.deepEqual(seen, [{ camera: 'denied' }]);
  });
});

describe('where the decisions are kept', () => {
  const storage = () => {
    const kept = new Map<string, string>();
    return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  };

  it('a browser keeps them by account and artifact', async () => {
    const at = storage();
    await browserDeviceConsent('ann', 'art_1', at).write(['camera'], 'granted');
    await browserDeviceConsent('ann', 'art_2', at).write(['midi'], 'denied');
    assert.deepEqual(await browserDeviceConsent('ann', 'art_1', at).read(), { camera: 'granted' });
    assert.deepEqual(await browserDeviceConsent('ben', 'art_1', at).read(), {});
    assert.deepEqual(await browserDeviceConsent('ann', 'art_1', at).write(['camera'], null), {});
  });

  it('a browser that refuses storage keeps them while the page is open', async () => {
    const consent = browserDeviceConsent('ann', 'art_1', { getItem: () => null, setItem: () => { throw new Error('full'); } });
    await consent.write(['camera'], 'granted');
    assert.deepEqual(await consent.read(), { camera: 'granted' });
  });

  it("the daemon's Shell reads and writes its routes", async () => {
    const sent: unknown[] = [];
    const consent = daemonDeviceConsent('art_1', {
      grantsList: async () => ({ grants: { artifacts: { art_1: { devices: { camera: 'granted' } } } } }),
      grantsDevices: async (request) => (sent.push(request), { devices: { camera: 'denied' } }),
    });
    assert.deepEqual(await consent.read(), { camera: 'granted' });
    assert.deepEqual(await consent.write(['camera'], 'denied'), { camera: 'denied' });
    assert.deepEqual(sent, [{ artifactId: 'art_1', units: ['camera'], state: 'denied' }]);
  });

  it("a visitor's decisions are kept nowhere", () => {
    const cloud = { user: null } as never;
    assert.equal(deviceConsentOf({ id: 'art_1', cloud }).visit, true);
    assert.equal(deviceConsentOf({ id: 'art_1', typeServer: { role: 'viewer' } }).visit, true);
    assert.equal(deviceConsentOf({ id: 'art_1', typeServer: { role: 'owner' } }).visit, false);
    assert.equal(deviceConsentOf({ id: 'art_1' }).visit, false);
  });
});

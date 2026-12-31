/**
 * The page side of devices, in a vm: the browser's own calls for a declared device the frame lacks ask the shell, then
 * answer the way each says no; the ones the frame has stay the browser's. And what `permissions` sends for devices.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const RUNTIME_SRC = clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'runtime.ts'));
const SHELL = 'http://127.0.0.1:1';
const ALL = ['camera', 'microphone', 'speech', 'geolocation', 'motion', 'screenshare', 'midi'];

interface Page {
  /** The `permissions` calls the page posted to its shell. */
  asked(): { method: string; id: string; args: Any[] }[];
  /** The shell answers the call `id`. */
  answer(id: string, result: unknown): void;
  run(code: string): Any;
  /** The browser's own calls that were reached. */
  native: string[];
  close(): void;
}

const pages: Page[] = [];
afterEach(() => {
  mock.timers.reset();
  for (const page of pages.splice(0)) page.close();
});

/** The frame runtime in a vm; `devices` as the shell's init names them (none: the page declares no device). */
function page(devices?: { declared: string[]; delegated: string[] }): Page {
  const sent: Any[] = [];
  const native: string[] = [];
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const parent = { postMessage: (message: unknown) => void sent.push(message) };
  const el = (): Record<string, Any> => ({ style: {}, setAttribute: () => undefined, remove: () => undefined, addEventListener: () => undefined, appendChild: () => undefined });
  class Recognition extends EventTarget {
    start(): void {
      native.push('speech');
    }
  }
  const win: Record<string, unknown> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL, id: 'art_x', grants: ['permissions'], stubs: [], contract: '0.2.92' },
    location: { pathname: '/_f/abc/' },
    document: { readyState: 'complete', addEventListener: () => undefined, removeEventListener: () => undefined, createElement: el, head: el(), documentElement: el(), body: el(), querySelectorAll: () => [] },
    addEventListener: (name: string, fn: (event: unknown) => void) => void (listeners.get(name) ?? listeners.set(name, []).get(name)!).push(fn),
    removeEventListener: () => undefined,
    navigator: {
      mediaDevices: { getUserMedia: async (wanted: unknown) => (native.push(`media ${JSON.stringify(wanted)}`), 'stream'), getDisplayMedia: async () => 'screen' },
      geolocation: { getCurrentPosition: () => void native.push('location'), watchPosition: () => (native.push('watch'), 9) },
      requestMIDIAccess: async () => (native.push('midi'), 'midi'),
    },
    webkitSpeechRecognition: Recognition,
    DeviceMotionEvent: Object.assign(function () {}, { requestPermission: async () => 'granted' }),
    crypto: globalThis.crypto,
    Event,
    DOMException,
    TextEncoder,
    TextDecoder,
    URL,
    queueMicrotask,
    AbortController,
    MessageChannel,
    structuredClone,
    // Unref'd: a question left open does not hold the test run. Looked up at each call, so mocked timers reach the page.
    setTimeout: (...args: Parameters<typeof setTimeout>) => {
      const timer = setTimeout(...args);
      (timer as { unref?: () => void } | undefined)?.unref?.();
      return timer;
    },
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    requestAnimationFrame: () => undefined,
  };
  win.window = win;
  win.self = win;
  win.parent = parent;
  const ctx = vm.createContext(win);
  vm.runInContext(RUNTIME_SRC, ctx);
  const say = (data: unknown): void => listeners.get('message')?.forEach((fn) => fn({ data, origin: SHELL, source: parent }));
  const made: Page = {
    asked: () => JSON.parse(JSON.stringify(sent.filter((m) => m?.__frame_cap === true && m.cap === 'permissions'))),
    answer: (id, result) => say({ __frame_cap_r: true, id, result }),
    run: (code) => vm.runInContext(code, ctx),
    native,
    close: () => listeners.get('pagehide')?.forEach((fn) => fn({ persisted: false })),
  };
  pages.push(made);
  say({ __frame_init: { capabilities: devices ? { permissions: { config: { devices } } } : {}, brokerGen: 1, client: 'c1' } });
  return made;
}

const turns = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
/** How a page's promise settled: its value, or the refusal's name. */
const settled = (promise: Promise<unknown>): Promise<Any> => promise.then((value) => value, (error: { name?: string }) => error.name);
const denied = (names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, 'denied']));
/** Answers the page's last question. */
async function refuse(p: Page): Promise<Any> {
  await turns();
  const last = p.asked().at(-1)!;
  assert.equal(last.method, 'request');
  p.answer(last.id, denied(last.args[0].devices));
  await turns();
  return last.args[0].devices;
}

describe('the page side of devices', () => {
  it('asks for what the frame lacks of a media call, and leaves what it has to the browser', async () => {
    const p = page({ declared: ['camera', 'microphone'], delegated: ['camera'] });
    assert.equal(await p.run('navigator.mediaDevices.getUserMedia({ video: true })'), 'stream');
    assert.equal(p.asked().length, 0);
    const both = settled(p.run('navigator.mediaDevices.getUserMedia({ video: true, audio: true })'));
    assert.deepEqual(await refuse(p), ['microphone']);
    await turns();
    assert.equal(await both, 'NotAllowedError');
    assert.deepEqual(p.native, ['media {"video":true}']);
  });

  it('answers each of the other calls the way it says no', async () => {
    const p = page({ declared: ALL, delegated: ['screenshare'] });
    const midi = settled(p.run('navigator.requestMIDIAccess()'));
    assert.deepEqual(await refuse(p), ['midi']);
    assert.equal(await midi, 'NotAllowedError');

    p.run('var codes = []; navigator.geolocation.getCurrentPosition(function () {}, function (e) { codes.push([e.code, e.PERMISSION_DENIED]) })');
    assert.deepEqual(await refuse(p), ['geolocation']);
    assert.deepEqual(JSON.parse(p.run('JSON.stringify(codes)')), [[1, 1]]);
    assert.equal(p.run('navigator.geolocation.watchPosition(function () {})'), 1);
    await refuse(p);

    p.run("var heard = []; var r = new webkitSpeechRecognition(); r.addEventListener('error', function (e) { heard.push(e.error) }); r.addEventListener('end', function () { heard.push('end') }); r.start()");
    assert.deepEqual(await refuse(p), ['speech']);
    assert.deepEqual(JSON.parse(p.run('JSON.stringify(heard)')), ['not-allowed', 'end']);

    const motion = p.run('DeviceMotionEvent.requestPermission()');
    assert.deepEqual(await refuse(p), ['motion']);
    assert.equal(await motion, 'denied');
    assert.deepEqual(p.native, []);
  });

  it('asks once when the page listens for motion', async () => {
    const p = page({ declared: ['motion'], delegated: [] });
    p.run("addEventListener('devicemotion', function () {}); addEventListener('deviceorientation', function () {}); addEventListener('resize', function () {})");
    await turns();
    assert.deepEqual(p.asked().map((call) => call.args[0]), [{ devices: ['motion'] }]);
  });

  it('after a yes, waits for the next frame before failing', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const p = page({ declared: ['midi'], delegated: [] });
    let outcome: unknown = 'waiting';
    void settled(p.run('navigator.requestMIDIAccess()')).then((value) => (outcome = value));
    await turns();
    p.answer(p.asked()[0]!.id, { midi: 'granted' });
    await turns();
    assert.equal(outcome, 'waiting');
    mock.timers.tick(10_000);
    await turns();
    assert.equal(outcome, 'NotAllowedError');
  });

  it('touches nothing when the page declares no device, and answers about one without asking', async () => {
    const p = page();
    assert.equal(await p.run('navigator.requestMIDIAccess()'), 'midi');
    assert.equal(await p.run("openArtifacts.permissions.state('camera')"), 'unavailable');
    assert.deepEqual(JSON.parse(await p.run("openArtifacts.permissions.request(['camera']).then(JSON.stringify)")), { camera: 'unavailable' });
    assert.equal(p.asked().length, 0);
  });

  it("permissions: a device's state, a request and the panel are asked of the shell", async () => {
    const p = page({ declared: ['camera', 'screenshare'], delegated: ['screenshare'] });
    const state = p.run("openArtifacts.permissions.state('camera')");
    await turns();
    assert.deepEqual(p.asked().at(-1)!.args, [{ device: 'camera' }]);
    p.answer(p.asked().at(-1)!.id, 'prompt');
    assert.equal(await state, 'prompt');

    const managed = p.run('openArtifacts.permissions.manage()');
    await turns();
    assert.equal(p.asked().at(-1)!.method, 'manage');
    p.answer(p.asked().at(-1)!.id, null);
    await managed;
  });
});

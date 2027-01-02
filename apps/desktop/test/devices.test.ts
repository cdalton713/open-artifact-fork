/**
 * A page's devices in the app: what the person allowed in the Shell's dialog, and nothing else.
 *
 * The first part checks the decision itself (`src/devices.ts`). The second opens a `page` artifact that declares a
 * camera and a microphone in the app, with Chromium's fake ones, and clicks through the Shell's dialog: no camera
 * before the answer, a working one after Allow, none once it is taken back, and none for a frame the decisions do not
 * cover. A test window asks the computer for nothing: macOS's own question takes the person.
 *
 * Throwaway profile, free port that is not 4800; the daemon is stopped by the pid its own daemon.json names.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { FRAME_DEVICE_CAPABILITIES, type DeviceGrants } from '@openartifactsai/protocol';
import { DeviceGate, frameArtifactId, NOT_LENT, unitsOf } from '../src/devices.ts';
import { launchApp, library } from './lib/app.ts';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import type { Page } from './lib/cdp.ts';
import { APP, cleanEnv, daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';
import type { TestProfile } from './lib/env.ts';

const T = { timeout: 120_000 };
const A = 'art_aaaaaaaaaa';
const B = 'art_bbbbbbbbbb';
const frame = (id: string) => `http://${id}.frame.localhost:4800/_f/1/`;
const shell = (id: string) => `http://127.0.0.1:4800/a/${id}`;

describe('which devices the app gives a page', () => {
  const gate = (grants: Record<string, DeviceGrants>, system?: (media: 'camera' | 'microphone') => Promise<boolean>) =>
    new DeviceGate({ decisions: async (id) => grants[id] ?? {}, ...(system ? { system } : {}), log: () => {} });

  it("reads an artifact's id from its own origin only", () => {
    assert.equal(frameArtifactId(frame(A)), A);
    for (const address of [shell(A), 'http://docs.type.localhost:4800/', 'https://art_aaaaaaaaaa.frame.localhost/', 'http://art_aaaaaaaaaa.frame.localhost.example.com/', 'about:srcdoc', '', undefined])
      assert.equal(frameArtifactId(address), null, String(address));
  });

  it('gives no device for screen sharing, sensors, MIDI or a request that names no camera or microphone', () => {
    assert.deepEqual(unitsOf('media', { mediaTypes: ['video', 'audio'] }), ['camera', 'microphone']);
    for (const [permission, ask] of [['display-capture', { mediaTypes: ['video'] }], ['sensors', {}], ['midi', {}], ['midiSysex', {}], ['media', {}], ['media', { mediaTypes: [] }], ['media', { mediaType: 'unknown' }], ['usb', {}]] as const)
      assert.equal(unitsOf(permission, ask), null, `${permission} ${JSON.stringify(ask)}`);
  });

  it("tells its Shell exactly what it does not lend", () => {
    const refused = NOT_LENT.split(', ').map((entry) => entry.replace('=()', ''));
    const { midi, motion, screenshare } = FRAME_DEVICE_CAPABILITIES;
    assert.deepEqual(refused.sort(), [...midi, ...motion, ...screenshare].sort());
  });

  it('lets a request through only for what the person allowed this artifact, in its own view', async () => {
    const devices = gate({ [A]: { camera: 'granted', microphone: 'denied', geolocation: 'granted' } });
    const video = { requestingUrl: frame(A), mediaTypes: ['video'] };
    assert.equal(await devices.request('media', video, shell(A)), true);
    assert.equal(await devices.request('geolocation', { requestingUrl: frame(A) }, shell(A)), true);
    assert.equal(await devices.request('media', { requestingUrl: frame(A), mediaTypes: ['audio'] }, shell(A)), false, 'declined');
    assert.equal(await devices.request('media', { requestingUrl: frame(A), mediaTypes: ['video', 'audio'] }, shell(A)), false, 'one of the two declined');
    assert.equal(await devices.request('midi', { requestingUrl: frame(A) }, shell(A)), false, 'never asked');
    assert.equal(await devices.request('media', video, shell(B)), false, "another artifact's view");
    assert.equal(await devices.request('media', { requestingUrl: frame(B), mediaTypes: ['video'] }, shell(B)), false, 'another artifact');
    assert.equal(await devices.request('media', { requestingUrl: shell(A), mediaTypes: ['video'] }, shell(A)), false, 'the Shell itself');
    assert.equal(await devices.request('display-capture', video, shell(A)), false);
  });

  it('answers a check from the decisions last read, and forgets them when they cannot be read', async () => {
    let decisions: DeviceGrants | null = { camera: 'granted' };
    const devices = new DeviceGate({
      decisions: async () => {
        if (!decisions) throw new Error('no daemon');
        return decisions;
      },
      log: () => {},
    });
    const ask = { requestingUrl: frame(A), mediaType: 'video' };
    assert.equal(devices.check('media', ask, shell(A)), false, 'nothing read yet');
    await devices.refresh(A);
    assert.equal(devices.check('media', ask, shell(A)), true);
    assert.equal(devices.check('media', { ...ask, mediaType: 'audio' }, shell(A)), false);
    decisions = null;
    assert.equal(await devices.request('media', { requestingUrl: frame(A), mediaTypes: ['video'] }, shell(A)), false);
    assert.equal(devices.check('media', ask, shell(A)), false);
  });

  it("asks the computer for the camera only once the person allowed it, and takes its no", async () => {
    const asked: string[] = [];
    const devices = gate({ [A]: { camera: 'granted' } }, async (media) => {
      asked.push(media);
      return false;
    });
    assert.equal(await devices.request('media', { requestingUrl: frame(A), mediaTypes: ['audio'] }, shell(A)), false);
    assert.deepEqual(asked, []);
    assert.equal(await devices.request('media', { requestingUrl: frame(A), mediaTypes: ['video'] }, shell(A)), false);
    assert.deepEqual(asked, ['camera']);
  });
});

const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Devices</title></head><body>' +
  '<button id="camera">Use the camera</button><button id="midi">Use MIDI</button><p id="out">Nothing yet</p>' +
  '<script>window.__out=[];function note(t){window.__out.push(t);document.getElementById("out").textContent=t}' +
  'document.getElementById("camera").onclick=function(){navigator.mediaDevices.getUserMedia({video:true}).then(' +
  // The track is held a moment: a permission taken as refused would end it.
  'function(s){var t=s.getTracks()[0];setTimeout(function(){note("camera: "+t.readyState);t.stop()},1500)},' +
  'function(e){note("camera: "+e.name)})};' +
  'document.getElementById("midi").onclick=function(){navigator.requestMIDIAccess().then(' +
  'function(){note("midi: access")},function(e){note("midi: "+e.name)})};</script></body></html>';

describe("a page's devices in the app", () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let view: Page;
  let id: string;

  const inPage = (url: string) => /\.frame\.localhost.*\/_f\//.test(url);
  const attached = new Map<string, Page>();
  /** The page's frame: a target of its own, two frames down the view (the page type's frame holds it). */
  const pageFrame = async () => {
    const all = await app.cdp.targets();
    const byId = new Map(all.map((target) => [target.targetId, target]));
    const inView = (parent: string | undefined) => {
      for (let up = parent; up; up = byId.get(up)?.parentId) if (up === view.targetId) return true;
      return false;
    };
    const found = all.find((target) => target.type === 'iframe' && inPage(target.url) && inView(target.parentId));
    if (!found) return undefined;
    const page = attached.get(found.targetId) ?? (await app.cdp.attach(found.targetId));
    attached.set(found.targetId, page);
    return page;
  };
  const inFrame = async <T>(expression: string, userGesture = false) => (await pageFrame())?.evaluate<T>(expression, undefined, userGesture);
  /** Until the page's frame answers `expression` with `expected`. */
  const becomes = async (expression: string, expected: unknown, what: string) => {
    let last: unknown;
    await until(async () => {
      last = await inFrame(expression).catch(() => undefined);
      return JSON.stringify(last) === JSON.stringify(expected);
    }, 20_000);
    assert.deepEqual(last, expected, what);
  };
  const ready = () => becomes("!!document.getElementById('camera') && !!window.openArtifacts", true, 'the page is shown');
  const hasCamera = "document.featurePolicy.allowsFeature('camera')";
  const press = () => inFrame("document.getElementById('camera').click(), true", true);
  const decisions = async () => (await library(daemonState(profile), `grants.list?id=${id}`)) as { grants: { artifacts?: Record<string, { devices?: DeviceGrants }> } };
  /** The app's own command line, on the test's home: publishes the page. */
  const artifact = (input: object) => {
    const file = join(profile.tmp, 'call.json');
    writeFileSync(file, JSON.stringify(input));
    const cli = join(APP, 'resources', 'runtime', 'scripts', 'open-artifacts.mjs');
    const out = execFileSync(process.execPath, [cli, 'artifact', '--file', file, '--workspace', profile.tmp], { env: cleanEnv(profile, port), encoding: 'utf8' });
    return JSON.parse(out) as { url: string; error?: unknown };
  };

  before(async () => {
    profile = makeProfile();
    port = await freePort();
    app = await launchApp(profile, port, { args: ['--use-fake-device-for-media-stream'] });
    await app.connect();
    const made = artifact({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Devices', capabilities: { camera: true, midi: true }, open: 'never' });
    artifact({ action: 'publish', url: made.url, files: { 'index.html': PAGE } });
    id = /art_[0-9a-z]+/.exec(made.url)![0];
    assert.ok((await app.open(id)).ok !== false);
    view = await app.view(id);
    await ready();
  });

  after(async () => {
    await app?.quit({ force: true });
    await stopDaemon(profile);
    assert.deepEqual(await leftovers(profile), []);
  });

  it("has no camera before the person answers, and a working one after they allow it", T, async () => {
    assert.equal(await inFrame(hasCamera), false);
    await press();
    assert.ok(await view.waitFor("!!document.querySelector('[data-device-allow]:not([disabled])')"), 'the person is asked');
    await view.clickOn("document.querySelector('[data-device-allow]')");
    await becomes(hasCamera, true, 'the new frame has the camera');
    await ready();
    assert.equal((await decisions()).grants.artifacts?.[id]?.devices?.camera, 'granted');
    await press();
    await becomes('window.__out', ['camera: live'], 'the camera works');
  });

  it('has none again once it is taken back', T, async () => {
    await library(daemonState(profile), 'grants.devices', { artifactId: id, units: ['camera'], state: 'denied' });
    // The frame still has its `allow`: it is the app that refuses now.
    assert.equal(await inFrame(hasCamera), true);
    await press();
    await becomes('window.__out.at(-1)', 'camera: NotAllowedError', 'the app refuses a camera the person took back');
  });

  it('asks for no MIDI, which the app does not lend', T, async () => {
    assert.equal(await view.evaluate("document.featurePolicy.allowsFeature('midi')"), false);
    await inFrame("document.getElementById('midi').click(), true", true);
    await until(async () => String(await inFrame('window.__out.at(-1)')).startsWith('midi: '), 20_000);
    assert.match(String(await inFrame('window.__out.at(-1)')), /^midi: (NotAllowedError|SecurityError)$/);
    // The answered question's dialog can still be in the page, closed (see `clickOn`): it asks nobody.
    assert.equal(await view.evaluate("[...document.querySelectorAll('[data-device-allow]')].some((button) => !button.closest('[data-closed]'))"), false, 'nobody is asked');
  });
});

// End-to-end test of a page's devices (camera, microphone, …), in Chrome: a real daemon (in this process, from source, in a
// temporary home) with one `page` artifact that declares devices. The page's frame is on its own origin, so its
// permissions policy is what the person decided in the Shell.
//
// - Before a decision the frame has no camera; a click on the page's button asks the person. Allow loads the page again
//   with the camera, and only the camera.
// - "Decline" is remembered, and the page is not asked about again.
// - The decisions outlast a reload of the tab. The Permissions panel takes the camera back at once, lifts a decline and
//   gives the other devices: every one reaches the page through both frames.
//
// Chrome runs with a fake camera and microphone and grants its own prompt, so only the Shell's question is left. Screen
// capture is only checked in the frame's policy: opening the browser's picker takes the person.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { byText, clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('stage')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Devices</title><style>' +
  'body{margin:40px;font:16px/24px sans-serif}button{margin:0 12px 12px 0;padding:8px 14px;font:inherit}</style></head><body>' +
  '<h1>Devices</h1><button id="camera">Use the camera</button><button id="mic">Use the microphone</button><p id="out">Nothing yet</p>' +
  '<script>window.__out=[];function use(kind,constraints){navigator.mediaDevices.getUserMedia(constraints).then(' +
  "function(s){note(kind+': '+s.getTracks().length+' track');s.getTracks().forEach(function(t){t.stop()})},function(e){note(kind+': '+e.name)})}" +
  "function note(text){window.__out.push(text);document.getElementById('out').textContent=text}" +
  "document.getElementById('camera').onclick=function(){use('camera',{video:true})};" +
  "document.getElementById('mic').onclick=function(){use('microphone',{audio:true})};</script></body></html>";

describe("a page's devices", { skip: skip() }, () => {
  const ctx = {};
  const shot = screenshots();
  const inPage = async expression => (await ctx.page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const until = async (expression, expected, what, ms = 20000) => {
    const end = Date.now() + ms;
    let last;
    do {
      last = await inPage(expression);
      if (JSON.stringify(last) === JSON.stringify(expected)) return;
      await new Promise(r => setTimeout(r, 150));
    } while (Date.now() < end);
    assert.deepEqual(last, expected, what);
  };
  /** Which of these the frame's permissions policy allows. */
  const allows = "['camera','microphone','display-capture','geolocation','accelerometer','gyroscope','magnetometer','midi'].filter(f => document.featurePolicy.allowsFeature(f))";
  const states = "window.openArtifacts.use('permissions').then(p => p.state())";
  const devices = async () => {
    const all = await inPage(states);
    return all && ['camera', 'microphone', 'geolocation', 'motion', 'midi', 'screenshare'].map(name => `${name}: ${all[name]}`);
  };
  const stand = (...states) => ['camera', 'microphone', 'geolocation', 'motion', 'midi', 'screenshare'].map((name, i) => `${name}: ${states[i]}`);

  /** Clicks with the real mouse what `selector` finds in the page, through the Shell's and the inner shell's frames. */
  const clickInPage = async selector => {
    const middle = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const stage = (await ctx.page.evaluateAll("document.getElementById('stage') && (() => { const r = document.querySelector('#stage iframe:last-of-type').getBoundingClientRect(); return [r.x, r.y]; })()")).find(Array.isArray);
    const outer = await ctx.page.evaluate("(() => { const r = [...document.querySelectorAll('iframe')].find(f => f.offsetWidth > 200).getBoundingClientRect(); return [r.x, r.y]; })()");
    await ctx.page.click(middle[0] + stage[0] + outer[0], middle[1] + stage[1] + outer[1]);
  };
  const ready = () => until("!!document.getElementById('camera') && !!window.openArtifacts", true, 'the page is shown');
  const openPermissions = async () => {
    await clickOn(ctx.page, `document.querySelector('header [aria-label="Artifact options"]')`, 'the title menu');
    await clickOn(ctx.page, byText('Permissions'), 'Permissions');
    assert.ok(await ctx.page.waitFor("!!document.querySelector('[data-device-panel]')", 10000), 'the panel opened');
    // The dialog has faded in.
    await new Promise(r => setTimeout(r, 400));
  };
  const toggle = unit => clickOn(ctx.page, `document.querySelector('[data-device-row="${unit}"] [role=switch]')`, `the ${unit} switch`);

  before(async () => {
    const tmp = tmpDir('page-devices');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    const caller = { harness: 'dsh', session: 'e2e-page-devices', workspace };
    const tool = async args => {
      const out = await ctx.daemon.tools.call('Artifact', args, caller);
      assert.equal(out.error, undefined, JSON.stringify(out.error));
      return out;
    };
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Devices', capabilities: { camera: true, microphone: true, geolocation: true, motion: true, midi: true, screenshare: true }, open: 'never' });
    ctx.id = ctx.daemon.store.require(made.url).id;
    await tool({ action: 'publish', url: made.url, files: { 'index.html': PAGE } });
    ctx.browser = await launch({ width: 1100, height: 760, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `(${IN_PAGE}) && !!document.getElementById('camera')`, ignore: [/favicon\.ico/, /open-artifacts\.artifact\.share/, /Permissions policy violation/] });
    assert.deepEqual(ctx.page.problems, []);
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('has no camera until the person allows it, then loads the page again with the camera only', T, async () => {
    await ready();
    assert.deepEqual(await inPage(allows), ['display-capture']);
    assert.deepEqual(await devices(), stand('prompt', 'prompt', 'prompt', 'prompt', 'prompt', 'granted'));
    await clickInPage('#camera');
    assert.ok(await ctx.page.waitFor("!!document.querySelector('[data-device-ask=\"camera\"]')", 10000), 'the person is asked');
    assert.equal(await ctx.page.evaluate("document.activeElement === document.querySelector('[data-device-deny]')"), true, 'Decline has the focus');
    // "Allow" starts to work half a second after the question shows.
    assert.ok(await ctx.page.waitFor("!!document.querySelector('[data-device-allow]:not([disabled])')", 10000));
    await shot(ctx.page, 'devices-question.png');
    await clickOn(ctx.page, "document.querySelector('[data-device-allow]')", 'Allow');
    await until(allows, ['camera', 'display-capture'], 'the new frame has the camera');
    await ready();
    assert.deepEqual(await devices(), stand('granted', 'prompt', 'prompt', 'prompt', 'prompt', 'granted'));
    await clickInPage('#camera');
    await until('window.__out', ['camera: 1 track'], 'the camera works');
  });

  it('remembers a decline, and does not ask again', T, async () => {
    await clickInPage('#mic');
    assert.ok(await ctx.page.waitFor("!!document.querySelector('[data-device-ask=\"microphone\"]')", 10000), 'the person is asked');
    await clickOn(ctx.page, "document.querySelector('[data-device-deny]')", 'Decline');
    await until('window.__out.at(-1)', 'microphone: NotAllowedError', 'the call is refused');
    await until(states + '.then(s => s.microphone)', 'denied', 'and remembered');
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-device-ask]')", 5000), 'the question is still over the page');
    await clickInPage('#mic');
    await until('window.__out.length', 3, 'refused at once');
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-device-ask]')"), false);
  });

  it('keeps the decisions over a reload, and the Permissions panel changes them', T, async () => {
    await ctx.page.evaluate('(window.__before = true, setTimeout(() => location.reload(), 0), true)');
    assert.ok(await ctx.page.waitFor("!window.__before && !!document.querySelector('header')", 20000));
    await ready();
    await until(allows, ['camera', 'display-capture'], 'allowed as before');
    assert.deepEqual(await devices(), stand('granted', 'denied', 'prompt', 'prompt', 'prompt', 'granted'));

    await openPermissions();
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-device-row]')].map(r => [r.dataset.deviceRow, r.querySelector('[role=switch]').getAttribute('aria-checked')])"), [['camera', 'true'], ['microphone', 'false'], ['geolocation', 'false'], ['motion', 'false'], ['midi', 'false']]);
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-device-row=midi] [data-device-note]')?.textContent"), 'This artifact can control and reprogram your MIDI devices.');
    assert.equal(await ctx.page.evaluate("document.querySelectorAll('[data-device-note]').length"), 1, 'only MIDI says more');
    await shot(ctx.page, 'devices-panel.png');
    // Taking the camera back closes the panel and loads the page without it.
    await toggle('camera');
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-device-panel]')", 10000), 'the panel closed');
    await until(allows, ['display-capture'], 'the camera is gone');
    await ready();
    await clickInPage('#camera');
    await until('window.__out.at(-1)', 'camera: NotAllowedError', 'refused');
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-device-ask]')"), false, 'a device taken back is not asked for');

    await openPermissions();
    for (const unit of ['microphone', 'geolocation', 'motion', 'midi']) await toggle(unit);
    await clickOn(ctx.page, "document.querySelector('[data-device-done]')", 'Done');
    await until(allows, ['microphone', 'display-capture', 'geolocation', 'accelerometer', 'gyroscope', 'magnetometer', 'midi'], 'the others are given');
    await ready();
    assert.deepEqual(await devices(), stand('denied', 'granted', 'granted', 'granted', 'granted', 'granted'));
  });
});

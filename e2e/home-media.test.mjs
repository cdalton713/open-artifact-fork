// End-to-end test of Settings → Models' media part on the daemon's home page, in Chrome: a real daemon
// (`open-artifacts daemon run`, from source, in a temporary home) with the built-in types, and a fake command source
// (packages/daemon/test/fixtures/media-source.mjs: silent WAVs, a fixed transcript, grey PNGs) standing for a vendor.
// Nothing here reaches a service: the providers package is never run, the registry it would download from is a closed
// port, and the key variables a person may have are removed.
//
//  (a) Nothing set up: the Media group has a row per kind (speech, transcription, image generation, music, sound
//      effects, video generation), each "Not set up", and says which built-in types use each kind ("Used by Motion"
//      for speech, Motion among the types that use video).
//  (b) Speech's Add: the person's own program (`node <fixture>`), making speech and pictures, with a pasted key. In the
//      steps, Test speech plays a clip and Test images shows a picture, both at once; Save makes it the source of both
//      kinds; its saved row shows the key's last characters only; models.json keeps the key, 0600.
//  (c) Image's Add: a second program source; "Make it the source for images" is offered and left off, so Save keeps
//      the first; the image row's select then makes the second the source of pictures, and speech stays.
//  (d) The key never shows: not in the page's text or markup, nor in a field, nor in any answer the page was given,
//      nor in media.list, nor in the daemon's log.
//  (e) First: a kind with a source offers who makes it first, the agent app's own tool (the default); the image row's
//      "Always this source" writes `media.prefer.image: "source"` to models.json (logged as the person's change), and
//      the agent app's own tool again takes the entry out.
//  (f) Video's Add: the person's own program for music, sound effects and video. In the steps, Test music and Test
//      sound effects each play a clip, Test video only says what the source answers (no clip is made); Save makes it
//      the source of the three; the sound-effect row's own Test plays a clip.
//  (g) A connected app lends a tool. Choose a mapping, test it, save it, make speech into an artifact and close the app.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { api, createHarness, readDaemon } from '@openartifactsai/harness-kit';
import { silentWav } from '../packages/daemon/src/media/service.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, target, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const IGNORE = [/favicon\.ico/];
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const FIXTURE = path.join(repoRoot, 'packages', 'daemon', 'test', 'fixtures', 'media-source.mjs');
// The command line as the person types it: the path quoted, so a folder with a space in it stays one word.
const COMMAND = `node "${FIXTURE}"`;
const KEY = 'sk-e2e-ui-SECRET-999';
const MEDIA = "!!document.querySelector('[data-testid=media-settings] [data-media-kind=image]')";
/** Every answer the page's own requests to the daemon got, kept in the page (to look for the key in). */
const KEEP_ANSWERS = `(() => {
  const answers = (window.__answers = []);
  const fetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await fetch(...args);
    response.clone().text().then((text) => answers.push(text), () => {});
    return response;
  };
})();`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
  return false;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** The names of the built-in types whose manifest says they use `kind`. */
function typesUsing(kind) {
  const names = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const file = path.join(target, entry.name, 'artifact-type.json');
    if (!entry.isDirectory() || !fs.existsSync(file)) continue;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(manifest.media) && manifest.media.includes(kind)) names.push(manifest.name);
  }
  return names;
}

describe("Settings → Models' media part on the home page", { skip: skip() }, () => {
  const ctx = {};
  /** A real click in the middle of the element `selector`. */
  const clickOn = async (selector) => {
    assert.ok(await ctx.page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 10000), `nothing matches ${selector}`);
    const at = await ctx.page.evaluate(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
    );
    await ctx.page.click(...at);
  };
  /** Clicks the field `selector` and types `text` into it. */
  const typeInto = async (selector, text) => {
    await clickOn(selector);
    assert.ok(await ctx.page.waitFor(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`, 5000), `${selector} has the keyboard`);
    await ctx.page.type(text);
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(selector)}).value === ${JSON.stringify(text)}`, 5000), `${selector} holds what was typed`);
  };
  const row = (kind) => `[data-testid=media-settings] [data-media-kind=${kind}]`;
  const rowText = (kind) => ctx.page.evaluate(`document.querySelector(${JSON.stringify(row(kind))})?.textContent ?? ''`);
  /** The source that answers each kind, as its row says. */
  const answering = () => ctx.page.evaluate("Object.fromEntries([...document.querySelectorAll('[data-testid=media-settings] [data-media-kind]')].map(r => [r.dataset.mediaKind, r.dataset.source]))");
  const typesLine = (kind) => ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${row(kind)} [data-media-types]`)})?.textContent ?? ''`);
  /** The steps opened by `kind`'s Add, at the program choice, with `kinds` ticked. */
  const ownProgram = async (kind, kinds) => {
    await clickOn(`[data-media-add=${kind}]`);
    const form = `[data-media-adding=${kind}] [data-media-source-form]`;
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(form)})?.dataset.step === '1'`, 5000), 'the first step is open');
    await clickOn(`${form} [data-media-origin] [role=radio][data-value=command]`);
    await typeInto(`${form} input.oa-set-input`, COMMAND);
    for (const k of ['speech', 'transcript', 'image', 'music', 'sfx', 'video']) {
      const box = `${form} [data-media-kind-check=${k}]`;
      if ((await ctx.page.evaluate(`document.querySelector(${JSON.stringify(box)}).checked`)) !== kinds.includes(k)) await clickOn(box);
    }
    await clickOn(`${form} [data-media-next]`);
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(form)})?.dataset.step === '2'`, 5000), 'the second step is open');
    return form;
  };

  before(async () => {
    const root = tmpDir('home-media');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    fs.mkdirSync(ctx.workspace, { recursive: true });
    ctx.port = await freePort();
    ctx.env = {
      ...process.env,
      HOME: path.join(root, 'user-home'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_BUILTIN_TYPES: target,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      // A download of the providers package would fail at once: nothing listens there.
      OPEN_ARTIFACTS_REGISTRY: 'http://127.0.0.1:9/',
      npm_config_registry: 'http://127.0.0.1:9/',
      // Settings reads the official site: here a port nobody listens on, so nothing leaves this computer.
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: 'http://127.0.0.1:9',
    };
    for (const name of ['OPEN_ARTIFACTS_USER_TYPES', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY', 'OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS', 'OPEN_ARTIFACTS_CONNECTORS']) delete ctx.env[name];
    // Keys a person may have in their shell: offered by the page when set, so none here.
    for (const name of Object.keys(ctx.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_/.test(name)) delete ctx.env[name];
    fs.mkdirSync(ctx.env.HOME);
    ctx.log = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(ctx.port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', (chunk) => (ctx.log += chunk));
    ctx.daemon.stderr.on('data', (chunk) => (ctx.log += chunk));
    ctx.stop = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.stop);
    assert.ok(await until(async () => (ctx.state = await readDaemon(ctx.home)), 30000), `the daemon did not start:\n${ctx.log}`);
    ctx.origin = new URL(ctx.state.url).origin;
    ctx.browser = await launch({ width: 1200, height: 900 });
    ctx.page = await ctx.browser.load(`${ctx.origin}/#settings/models`, { ready: MEDIA, ignore: IGNORE, beforeLoad: KEEP_ANSWERS });
  });

  after(async () => {
    await ctx.page?.close();
    await ctx.browser?.close();
    if (ctx.daemon?.exitCode === null) {
      const exited = new Promise((resolve) => ctx.daemon.once('exit', resolve));
      ctx.daemon.kill('SIGTERM');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    ctx.stop?.();
    removeTmp();
  });

  it('(a) with nothing set up: a row per kind, each Not set up, and the types that use it', T, async () => {
    assert.deepEqual(ctx.page.problems, []);
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-testid=media-settings] [data-media-kind]')].map(r => r.dataset.mediaKind)"), ['speech', 'transcript', 'image', 'music', 'sfx', 'video']);
    for (const [kind, label] of [
      ['speech', 'Speech'],
      ['transcript', 'Transcription'],
      ['image', 'Image generation'],
      ['music', 'Music'],
      ['sfx', 'Sound effects'],
      ['video', 'Video generation'],
    ]) {
      const text = await rowText(kind);
      assert.ok(text.includes(label) && text.includes('Not set up'), `${kind}: ${text}`);
      // Nothing to choose or test yet.
      assert.equal(await ctx.page.evaluate(`document.querySelector('[data-media-default=${kind}]').disabled`), true);
      assert.equal(await ctx.page.evaluate(`!!document.querySelector('[data-media-test=${kind}]')`), false);
    }
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-testid=media-sources]')"), false, 'no saved sources yet');
    // Who makes a kind first is offered once it has a source.
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-media-prefer]')"), false, 'no First without a source');
    // The types that say they use a kind, by their names, and no other.
    const speech = await typesLine('speech');
    assert.match(speech, /^Used by .*Motion/);
    const image = await typesLine('image');
    const painters = typesUsing('image');
    assert.ok(painters.some((name) => image.includes(name)), `the image row names a type that makes pictures: ${image}`);
    const video = await typesLine('video');
    assert.match(video, /^Used by .*Motion/);
    for (const [kind, line] of [
      ['speech', speech],
      ['image', image],
      ['video', video],
    ]) {
      const names = line.replace(/^Used by /, '').split(', ');
      assert.deepEqual(names.filter((name) => !typesUsing(kind).includes(name)), [], `${kind} names only types that use it: ${line}`);
    }
  });

  it("(b) Speech's Add: the person's own program for speech and pictures, tested for each, saved as both kinds' source", T, async () => {
    const form = await ownProgram('speech', ['speech', 'image']);
    assert.match(await ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${form} [data-media-summary]`)}).textContent`), /Speech, Image generation/);
    // Its name follows the kind it was opened for.
    assert.equal(await ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${form} input.oa-set-input`)}).value`), 'my-speech');
    // A pasted key: a password field.
    await clickOn(`${form} [data-media-key-mode] [role=radio][data-value=paste]`);
    await typeInto(`${form} input[type=password]`, KEY);

    // A test for each kind it makes; both outcomes stay.
    await clickOn(`${form} [data-media-form-test=speech]`);
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(`${form} audio.oa-set-media-audio`)})?.src.startsWith('data:audio/')`, 20000), 'Test speech plays a clip');
    await clickOn(`${form} [data-media-form-test=image]`);
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(`${form} img.oa-set-media-thumb`)})?.src.startsWith('data:image/png')`, 20000), 'Test images shows a picture');
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(`${form} img.oa-set-media-thumb`)}).naturalWidth > 0`, 5000), 'the picture is drawn');
    assert.equal(await ctx.page.evaluate(`!!document.querySelector(${JSON.stringify(`${form} audio.oa-set-media-audio`)})`), true, 'the clip is still there');
    assert.equal((await api(ctx.state, 'media.list')).sources.length, 0, 'a test saves nothing');
    // A sample belongs to the model and voice actually tested. The other kind's preview still applies.
    await typeInto(`${form} .oa-set-field:has([data-media-load-voices]) input`, 'v2');
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-media-source-form] audio')"), false);
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-media-source-form] img')"), true);

    await clickOn(`${form} [data-media-save]`);
    assert.ok(await ctx.page.waitFor(`!document.querySelector('[data-media-source-form]') && !!document.querySelector('[data-testid=media-sources] [data-media-source=my-speech]')`, 10000), 'the steps close and the source is listed');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-kind=image]')?.dataset.source === 'my-speech'", 5000), 'it answers pictures too');
    assert.deepEqual(await answering(), { speech: 'my-speech', transcript: '', image: 'my-speech', music: '', sfx: '', video: '' });
    assert.ok((await rowText('speech')).includes('Runs on this computer'));
    // Its saved row says the key by its last characters only.
    const saved = await ctx.page.evaluate("document.querySelector('[data-testid=media-sources] [data-media-source=my-speech]').textContent");
    assert.ok(saved.includes(`…${KEY.slice(-4)}`), saved);

    const file = path.join(ctx.home, 'models.json');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).media.sources['my-speech'].apiKey, KEY);
    const listed = await api(ctx.state, 'media.list');
    assert.deepEqual(listed.default, { speech: 'my-speech', image: 'my-speech' });
    assert.deepEqual(listed.sources.find((s) => s.name === 'my-speech')?.kinds, ['speech', 'image']);
    // A row's own Test answers from the saved source.
    await clickOn('[data-media-test=image]');
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(`${row('image')} img.oa-set-media-thumb`)})?.src.startsWith('data:image/png')`, 20000), "the image row's Test shows a picture");
    assert.deepEqual(ctx.page.problems, []);
  });

  it("(c) Image's Add keeps the first source unless asked; the row's select moves pictures to the second", T, async () => {
    const form = await ownProgram('image', ['image']);
    assert.equal(await ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${form} input.oa-set-input`)}).value`), 'my-image');
    // Pictures already have a source: making this one theirs is offered, and off.
    assert.equal(await ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${form} [data-media-make-default]`)})?.checked`), false);
    await clickOn(`${form} [data-media-save]`);
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-media-source-form]') && !!document.querySelector('[data-testid=media-sources] [data-media-source=my-image]')", 10000), 'the second source is listed');
    assert.deepEqual(await answering(), { speech: 'my-speech', transcript: '', image: 'my-speech', music: '', sfx: '', video: '' });
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelector('[data-media-default=image]').options].map(o => o.value)"), ['', 'my-speech', 'my-image']);

    // The image row's select: the person picks the second (a native list Chrome draws outside the page, so chosen here).
    await ctx.page.evaluate("(() => { const select = document.querySelector('[data-media-default=image]'); select.value = 'my-image'; select.dispatchEvent(new Event('change', { bubbles: true })); })()");
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-kind=image]')?.dataset.source === 'my-image'", 10000), 'pictures moved to the second source');
    assert.deepEqual(await answering(), { speech: 'my-speech', transcript: '', image: 'my-image', music: '', sfx: '', video: '' });
    assert.deepEqual((await api(ctx.state, 'media.list')).default, { speech: 'my-speech', image: 'my-image' });
    assert.deepEqual(ctx.page.problems, []);
  });

  it('(d) the key never shows: not in the page, a field, an answer the page was given, media.list or the log', T, async () => {
    const page = await ctx.page.evaluate(
      "({ html: document.documentElement.outerHTML, text: document.body.innerText, fields: [...document.querySelectorAll('input, textarea')].map(e => e.value), answers: window.__answers })",
    );
    assert.ok(page.answers.length > 0, 'the page was given answers');
    assert.ok(page.answers.some((answer) => answer.includes('my-speech')), 'among them the media list');
    for (const [where, text] of [
      ['the markup', page.html],
      ['the text', page.text],
      ['a field', page.fields.join('\n')],
      ['an answer', page.answers.join('\n')],
      ['media.list', JSON.stringify(await api(ctx.state, 'media.list'))],
      ["the daemon's log", ctx.log],
    ]) {
      assert.ok(!text.includes(KEY) && !text.includes('SECRET'), `the key is in ${where}`);
    }
    // models.json still has it.
    assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.home, 'models.json'), 'utf8')).media.sources['my-speech'].apiKey, KEY);
  });

  it("(e) First: the agent app's own tool by default; Always this source pins pictures in models.json, and back", T, async () => {
    const models = () => JSON.parse(fs.readFileSync(path.join(ctx.home, 'models.json'), 'utf8')).media;
    const logged = () => ctx.log + (fs.existsSync(path.join(ctx.home, 'logs', 'daemon.log')) ? fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8') : '');
    // Speech and pictures have a source, so each offers the choice; transcripts have none.
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-media-prefer]')].map(e => [e.dataset.mediaPrefer, e.value])"), [
      ['speech', 'app'],
      ['image', 'app'],
    ]);
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelector('[data-media-prefer=image]').options].map(o => [o.value, o.textContent])"), [
      ['app', "The agent app's own tool"],
      ['source', 'Always this source'],
    ]);
    assert.equal(models().prefer, undefined);
    // A native list Chrome draws outside the page, so chosen here.
    const choose = (value) =>
      ctx.page.evaluate(`(() => { const select = document.querySelector('[data-media-prefer=image]'); select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);

    await choose('source');
    assert.ok(await until(async () => models().prefer?.image === 'source', 10000), JSON.stringify(models()));
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-prefer=image]')?.value === 'source'", 10000), 'the row says Always this source');
    assert.deepEqual((await api(ctx.state, 'media.list')).prefer, { speech: 'app', transcript: 'app', image: 'source', music: 'app', sfx: 'app', video: 'app' });
    assert.ok(await until(async () => /audit: made image always come from the person's source, asked by /.test(logged()), 10000), 'the change is logged');
    // The sources and defaults are as they were.
    assert.deepEqual(await answering(), { speech: 'my-speech', transcript: '', image: 'my-image', music: '', sfx: '', video: '' });

    await choose('app');
    assert.ok(await until(async () => models().prefer === undefined, 10000), JSON.stringify(models()));
    assert.deepEqual((await api(ctx.state, 'media.list')).prefer, { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' });
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-prefer=image]')?.value === 'app'", 10000));
    assert.deepEqual(ctx.page.problems, []);
  });
  it("(f) Video's Add: music, sound effects and video from the person's own program; a video test makes no clip", T, async () => {
    const form = await ownProgram('video', ['music', 'sfx', 'video']);
    assert.equal(await ctx.page.evaluate(`document.querySelector(${JSON.stringify(`${form} input.oa-set-input`)}).value`), 'my-video');
    // A test for each kind, the one it was opened for first.
    assert.deepEqual(await ctx.page.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${form} [data-media-form-test]`)})].map(b => b.dataset.mediaFormTest)`), ['video', 'music', 'sfx']);
    await clickOn(`${form} [data-media-form-test=music]`);
    assert.ok(await ctx.page.waitFor(`document.querySelectorAll(${JSON.stringify(`${form} audio.oa-set-media-audio`)}).length === 1`, 20000), 'Test music plays a clip');
    await clickOn(`${form} [data-media-form-test=sfx]`);
    assert.ok(await ctx.page.waitFor(`document.querySelectorAll(${JSON.stringify(`${form} audio.oa-set-media-audio`)}).length === 2`, 20000), 'Test sound effects plays one too');
    await clickOn(`${form} [data-media-form-test=video]`);
    assert.ok(await ctx.page.waitFor(`[...document.querySelectorAll(${JSON.stringify(`${form} [role=status]`)})].some(e => /No test clip is made/.test(e.textContent))`, 20000), 'Test video says no clip is made');
    assert.equal(await ctx.page.evaluate(`!!document.querySelector(${JSON.stringify(`${form} video`)})`), false, 'and shows none');

    await clickOn(`${form} [data-media-save]`);
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-media-source-form]') && !!document.querySelector('[data-testid=media-sources] [data-media-source=my-video]')", 10000), 'the source is listed');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-kind=sfx]')?.dataset.source === 'my-video'", 5000), 'it answers sound effects');
    assert.deepEqual(await answering(), { speech: 'my-speech', transcript: '', image: 'my-image', music: 'my-video', sfx: 'my-video', video: 'my-video' });
    const listed = await api(ctx.state, 'media.list');
    assert.deepEqual([listed.default.music, listed.default.sfx, listed.default.video], ['my-video', 'my-video', 'my-video']);
    assert.deepEqual(listed.kinds.filter((k) => ['music', 'sfx', 'video'].includes(k.kind)).map((k) => [k.kind, k.limit]), [['music', 10], ['sfx', 30], ['video', 4]]);
    await clickOn('[data-media-test=sfx]');
    assert.ok(await ctx.page.waitFor(`document.querySelector(${JSON.stringify(`${row('sfx')} audio.oa-set-media-audio`)})?.src.startsWith('data:audio/')`, 20000), "the sound-effect row's Test plays a clip");
    assert.deepEqual(ctx.page.problems, []);
  });

  it('(g) a tool lent by an app: choose a mapping, test and save it, then make speech into an artifact', T, async (t) => {
    const calls = [];
    const lender = await createHarness({
      harness: 'e2e-studio', home: ctx.home, autoStart: false,
      mcp: {
        listTools: () => ({ servers: [{ server: 'studio', tools: [{ name: 'text_to_speech' }, { name: 'say_block' }] }] }),
        callTool: async ({ server, tool, artifactId, arguments: args }) => {
          calls.push({ server, tool, artifactId, args });
          return { content: [{ type: 'audio', data: silentWav().toString('base64'), mimeType: 'audio/wav' }] };
        },
      },
    });
    t.after(() => lender.close());
    // Another app that lends a different server stays connected when the studio closes.
    const other = await createHarness({
      harness: 'e2e-other', home: ctx.home, autoStart: false,
      mcp: {
        listTools: () => ({ servers: [{ server: 'other', tools: [{ name: 'say_block' }] }] }),
        callTool: () => assert.fail('a different server must not take over the binding'),
      },
    });
    t.after(() => other.close());
    assert.ok(await until(() => lender.connected && other.connected, 10000));
    const choose = async (field, value) => {
      const selector = `[data-media-tool-${field}]`;
      assert.ok(await ctx.page.waitFor(`!!document.querySelector('${selector} option[value="${value}"]')`, 10000), value);
      await ctx.page.evaluate(`(() => {
        const select = document.querySelector('${selector}');
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    };
    await clickOn('[data-media-add=speech]');
    await clickOn('[data-media-origin] [role=radio][data-value=tool]');
    await choose('server', 'host:studio');
    assert.ok(await ctx.page.evaluate("!!document.querySelector('[data-media-tool-server] option[value=\"host:other\"]')"));
    await choose('name', 'text_to_speech');
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-media-tool-preset]').value"), 'elevenlabs-speech');
    await choose('name', 'say_block');
    // A person may have ticked more kinds before typing a mapping that only makes speech.
    await clickOn('[data-media-kind-check=image]');
    const map = { speech: { args: { text: '{text}' } } };
    await typeInto('[data-media-tool-map]', JSON.stringify(map));
    await clickOn('[data-media-next]');
    assert.ok(await ctx.page.waitFor("!!document.querySelector('[data-media-form-test=speech]')", 3000),
      await ctx.page.evaluate("document.querySelector('[data-media-source-form]').innerText"));
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-media-key-mode]')"), false);
    await clickOn('[data-media-form-test=speech]');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-source-form] audio')?.src.startsWith('data:audio/')", 10000));
    await clickOn('[data-media-make-default]');
    await clickOn('[data-media-save]');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-media-kind=speech]')?.dataset.source === 'say_block'", 10000));
    const saved = JSON.parse(fs.readFileSync(path.join(ctx.home, 'models.json'), 'utf8')).media.sources.say_block;
    assert.deepEqual(saved, { kinds: ['speech'], tool: { server: 'host:studio', name: 'say_block' }, map });
    const caller = { harness: 'e2e', session: 'media-ui', workspace: ctx.workspace };
    const artifact = args => api(ctx.state, 'tools.call', { name: 'Artifact', arguments: args, caller });
    const page = await artifact({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Studio', open: 'never' });
    const result = await artifact({ action: 'call', url: page.url, name: 'media', args: { kind: 'speech', lines: [{ text: 'Hello' }] } });
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.equal(result.clips[0].dur, 1);
    assert.match(result.clips[0].ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { server: 'studio', tool: 'say_block', artifactId: page.url.split('/').at(-1), args: { text: 'Hello' } });
    lender.close();
    assert.ok(await until(async () => (await api(ctx.state, 'media.list')).kinds.find((k) => k.kind === 'speech')?.available === false, 10000));
    assert.equal(other.connected, true);
    const offers = await artifact({ action: 'call', url: page.url, name: 'media', args: {} });
    assert.equal(offers.media.speech.available, false);
    assert.match(offers.media.speech.reason, /host:studio/);
    assert.deepEqual(ctx.page.problems, []);
  });
});

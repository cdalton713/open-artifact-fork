// The editors make a generated picture again, in Chrome: a real daemon (in this process, from source, in a temporary
// home) whose media source is the fake command source (packages/daemon/test/fixtures/media-source.mjs, run as
// `node <fixture>`: grey PNGs of the asked size and a fixed transcript, made locally), set up the way the Settings page
// does it (`media.set`). Nothing reaches a service: the npm registry is a closed port and key variables are removed.
//
// A Slides deck holds three pictures: one the agent made through `media` (its record says `maker: "source"`), one it
// made with a tool of its own and uploaded with `provenance` (`maker: "app"`), and a plain upload (no record).
//
//  (a) The plain upload's menu has no Regenerate image…; the other two have it, each naming its route.
//  (b) The source's picture: the dialog shows its prompt; Regenerate asks in the Shell first (the page's first picture),
//      then the new picture takes the old one's place in the slide file, and its own record says the editor made it.
//  (c) The app's picture: the dialog says the agent makes it; Send to … leaves the request for the agent, naming the
//      tool that made it, and the slide is unchanged.
//  (d) Motion (with the optional What's said tool on): a video scene's What's said has Caption from the sound while
//      the source gives timings. The film was just written by its agent, so the button waits (saying why) until the
//      page no longer counts the agent at work; then it asks in the Shell first (the page's first transcript, kind
//      transcript), the source answers, and the scene's captions hold the fixture's words on the seconds they were
//      heard. The clip is made with ffmpeg; without it this is skipped.
//  (e) Docs: the same three ways in a doc. The source's picture is made again in its place, the dialog naming the
//      source that makes it ("Fixture pictures makes it again"); with another image source chosen since, the dialog
//      says so ("your image source is now Other sources") and that source makes it, asking first (another source asks
//      again). The app's picture goes to the agent, naming the tool that made it, and the doc keeps it.
//  (f) Motion (with the optional Voiceover tool on): Record this line on a line the source recorded (voice v2) records
//      it again with the same source and voice, in its place (asset and narration code), asking once; with another
//      speech source chosen since, the line goes to the agent instead, and nothing is recorded.
//  (g) Motion: a transcript source that gives text alone (no timings) hides both Caption from the sound (a video
//      scene's What's said) and Caption from recording (a recorded take's captions), which a timed source shows.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { api, readDaemon } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { enableMotionTools } from './lib/motion.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const SOURCE = path.join(repoRoot, 'packages', 'daemon', 'test', 'fixtures', 'media-source.mjs');
const KEY = 'sk-e2e-editor-media-SECRET-27182818';
/** In the Slides editor's own frame. */
const IN_EDITOR = "!!document.querySelector('[data-open-artifacts-mode=\"edit\"]')";
const stageNode = at => `document.querySelector('[data-open-artifacts-mode="edit"] [data-open-artifacts-path="${at}"]')`;
const menuItem = "document.querySelector('[role=\"menuitem\"][data-regenerate]')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html'))) return 'the Shell is not built (npm run build)';
  return fs.existsSync(path.join(repoRoot, 'artifact-types', 'slides', 'scripts', 'cli.mjs')) ? false : 'Slides is not built (npm run build)';
}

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

/** A real PNG: `w`×`h` pixels of one colour. */
function png(w, h, [r, g, b]) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = buf => {
    let c = 0xffffffff;
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), ...Array.from({ length: w }, () => Buffer.from([r, g, b]))])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'a condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

describe('the editors make media again with the source that made it (Slides, Motion)', { skip: skip() }, () => {
  const ctx = { restore: {}, logs: [] };
  const call = async (tool, args, caller = ctx.caller) => {
    const out = await ctx.daemon.tools.call(tool, args, caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const inEditor = async expression => (await ctx.page.evaluateAll(`(${IN_EDITOR}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const waitEditor = (expression, ms = 20000) => until(() => inEditor(`(${expression}) || undefined`), ms, expression);
  /** Where an element of the editor is on the tab: its centre, moved by the frames it sits in. */
  async function pointOf(selector, page = ctx.page, inside = IN_EDITOR) {
    const rects = await page.evaluateAll(`(() => {
      if (${inside}) { const r = (${selector})?.getBoundingClientRect(); return r && { page: [r.x + r.width / 2, r.y + r.height / 2] }; }
      const f = document.querySelector('iframe'); if (!f) return undefined;
      const r = f.getBoundingClientRect(); return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
    })()`);
    const inner = rects.find(r => r?.page)?.page;
    assert.ok(inner, `no ${selector} in the editor`);
    return rects.filter(r => r?.frame).reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner);
  }
  const slideFile = () => fs.readFileSync(path.join(ctx.deck.root, 'project', 'slides', 's1.html'), 'utf8');
  const srcs = () => [...slideFile().matchAll(/<img[^>]*src="([^"]+)"/g)].map(m => m[1]);
  const provenanceIn = (root, ref) => {
    const file = path.join(root, '_blobs', 'media-provenance.json');
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).files?.[ref] ?? null) : null;
  };
  const provenanceOf = ref => provenanceIn(ctx.deck.root, ref);
  /** The refs an artifact's provenance file holds, newest last. */
  const provenanceRefs = root => {
    const file = path.join(root, '_blobs', 'media-provenance.json');
    return fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).files ?? {}) : [];
  };
  /** Answers the Shell's consent dialog for a media kind. */
  async function allowAsk(page, kind) {
    assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-media]')`, 20000), `the consent dialog opens (${kind})`);
    assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), kind);
    await page.evaluate("document.querySelector('[data-grant-allow]').click()");
    await page.waitFor(`window === window.top && !document.querySelector('[data-grant-media]')`, 10000);
  }
  /** Makes a media source answer a kind by default (the Settings page's "Use for"). */
  const useSource = (name, kind) => api(ctx.state, 'media.set', { name, makeDefault: [kind] });
  /** Sets a text field's value the way typing does, for React. */
  const typeInto = (field, text) =>
    `(() => { const t = ${field}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set; set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
  async function openMenuOn(at) {
    const point = await pointOf(stageNode(at));
    await ctx.page.click(...point);
    await sleep(300);
    await ctx.page.rightClick(...point);
    assert.ok(await waitEditor(`[...document.querySelectorAll('[role="menuitem"]')].length > 0`), 'the menu opens');
  }
  async function closeMenu() {
    await ctx.page.press('Escape');
    await waitEditor(`![...document.querySelectorAll('[role="menuitem"]')].length`, 5000).catch(() => {});
  }

  before(async () => {
    const tmp = tmpDir('editor-media');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const set = (name, value) => {
      if (!(name in ctx.restore)) ctx.restore[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS']) set(name, undefined);
    for (const name of Object.keys(process.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_/.test(name)) set(name, undefined);
    ctx.home = path.join(tmp, 'home');
    set('OPEN_ARTIFACTS_HOME', ctx.home);
    set('OPEN_ARTIFACTS_USER_TYPES', path.join(tmp, 'types'));
    set('OPEN_ARTIFACTS_TYPE_SERVER_HOME', path.join(tmp, 'servers'));
    set('OPEN_ARTIFACTS_REGISTRY', 'http://127.0.0.1:9/');
    set('npm_config_registry', 'http://127.0.0.1:9/');
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    ctx.asks = [];
    const libraryEvent = ctx.daemon.libraryEvent.bind(ctx.daemon);
    ctx.daemon.libraryEvent = event => {
      if (event.type === 'grant/ask') ctx.asks.push({ ask: event.ask, artifactId: event.artifactId, kind: event.media?.kind });
      return libraryEvent(event);
    };
    const log = ctx.daemon.log.bind(ctx.daemon);
    ctx.daemon.log = line => {
      ctx.logs.push(String(line));
      return log(line);
    };
    ctx.state = await readDaemon(ctx.home);
    await api(ctx.state, 'media.set', { name: 'fixture', source: { command: ['node', SOURCE], kinds: ['speech', 'transcript', 'image'], label: 'Fixture pictures', apiKey: KEY } });
    // Two more the person could choose instead (not chosen yet): another speech and image source, and a transcript
    // source that gives the text alone.
    await api(ctx.state, 'media.set', { name: 'other', source: { command: ['node', SOURCE], kinds: ['speech', 'image'], label: 'Other sources', apiKey: KEY } });
    await api(ctx.state, 'media.set', { name: 'plain-text', source: { command: ['node', SOURCE], kinds: ['transcript'], label: 'Plain transcripts', apiKey: KEY, options: { segments: false } } });
    const chosen = (await api(ctx.state, 'media.list')).default;
    assert.deepEqual([chosen?.speech, chosen?.transcript, chosen?.image], ['fixture', 'fixture', 'fixture'], 'the first source answers every kind');
    ctx.caller = { harness: 'e2e-app', session: 'editor-media', workspace };

    // The deck, written the way an agent writes it: the three pictures first, then the files.
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Harbour deck', open: 'never' });
    ctx.deck = { ...made, root: ctx.daemon.store.require(made.url).root, id: ctx.daemon.store.require(made.url).id };
    const fromSource = await call('Artifact', { action: 'call', url: made.url, name: 'media', args: { kind: 'image', prompt: 'A lighthouse at dusk', aspect: '16:9' } });
    ctx.sourceRef = fromSource.images[0].ref;
    const own = path.join(tmp, 'own.png');
    fs.writeFileSync(own, png(32, 18, [30, 90, 160]));
    const fromApp = await call('Artifact', { action: 'call', url: made.url, name: 'upload', args: { file: own, provenance: { kind: 'image', source: 'Harness pictures', request: { prompt: 'A harbour at noon' } } } });
    ctx.appRef = String(fromApp.upload?.url);
    const plain = path.join(tmp, 'plain.png');
    fs.writeFileSync(plain, png(16, 9, [200, 120, 40]));
    ctx.plainRef = String((await call('Artifact', { action: 'call', url: made.url, name: 'upload', args: { file: plain } })).upload?.url);
    for (const ref of [ctx.sourceRef, ctx.appRef, ctx.plainRef]) assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(provenanceOf(ctx.sourceRef)?.maker, 'source');
    assert.deepEqual([provenanceOf(ctx.appRef)?.maker, provenanceOf(ctx.appRef)?.app], ['app', 'e2e-app']);
    assert.equal(provenanceOf(ctx.plainRef), null);
    const img = (ref, left, alt) => `  <img src="${ref}" alt="${alt}" style="position:absolute;left:${left}px;top:300px;width:480px;height:270px">`;
    const slide = `<section id="s1" class="slide">\n${img(ctx.sourceRef, 60, 'Lighthouse')}\n${img(ctx.appRef, 720, 'Harbour')}\n${img(ctx.plainRef, 1380, 'Plain')}\n</section>\n`;
    const deck = { v: 5, lists: 'css', size: '16:9', title: 'Harbour deck', order: ['s1'], cover: 's1', sections: {}, faces: {}, designSystems: [] };
    await call('Artifact', { action: 'publish', url: made.url, files: { 'project/deck.json': JSON.stringify(deck, null, 2), 'project/slides/s1.html': slide } });

    ctx.browser = await launch({ width: 1440, height: 900 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.deck.id}`, { ready: 'true', ignore: [/favicon\.ico/] });
    await ctx.page.colorScheme('light');
    try {
      await waitEditor(`!!${stageNode(2)}`, 60000);
    } catch (error) {
      const seen = await ctx.page.evaluateAll(`location.href + ' :: ' + document.body?.innerText.slice(0, 300) + ' :: ' + [...document.querySelectorAll('[data-open-artifacts-mode]')].map(n => n.dataset.openArtifactsMode).join(',')`).catch(e => String(e));
      throw new Error(`the deck does not show its three pictures: ${JSON.stringify(seen)}`, { cause: error });
    }
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    for (const [name, value] of Object.entries(ctx.restore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    removeTmp();
  });

  it('(a) Regenerate image… is offered for generated pictures only, by the route that made them', T, async () => {
    await openMenuOn(2);
    assert.equal(await inEditor(`!!${menuItem}`), false, 'a plain upload has no Regenerate image…');
    await closeMenu();
    await openMenuOn(1);
    assert.equal(await waitEditor(`${menuItem}?.dataset.regenerate`), 'agent', 'the app’s picture goes back to the agent');
    await closeMenu();
    await openMenuOn(0);
    assert.equal(await waitEditor(`${menuItem}?.dataset.regenerate`), 'source', 'the source’s picture is made again by it');
    await closeMenu();
  });

  it('(b) the source makes it again after asking once, and the new picture takes its place', T, async () => {
    await openMenuOn(0);
    assert.equal(await waitEditor(`${menuItem}?.dataset.regenerate`), 'source');
    await inEditor(`${menuItem}.click()`);
    assert.equal(await waitEditor(`document.querySelector('[data-regenerate-prompt]')?.value`), 'A lighthouse at dusk');
    // It names the source that makes it this time: the one that made it.
    assert.match(await inEditor(`document.querySelector('[data-regenerate-prompt]').closest('[role="dialog"]').textContent`), /Fixture pictures makes it again, and the new picture takes this one’s place\./);
    await inEditor(`(() => { const t = document.querySelector('[data-regenerate-prompt]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, 'A lighthouse at night'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await inEditor(`document.querySelector('[data-regenerate-go="source"]').click()`);
    // The editor's first picture asks in the Shell.
    assert.ok(await ctx.page.waitFor(`window === window.top && document.querySelector('[data-grant-media]')`, 20000), 'the consent dialog opens');
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'image');
    await ctx.page.evaluate("document.querySelector('[data-grant-allow]').click()");
    const now = await until(() => (srcs()[0] !== ctx.sourceRef ? srcs()[0] : null), 30000, 'the slide to show the new picture').catch(async error => {
      const seen = await ctx.page.evaluateAll(`[...document.querySelectorAll('[data-toast], [role=dialog], [role=status], [aria-live]')].map(n => n.textContent.trim()).filter(Boolean).join(' | ')`).catch(e => String(e));
      const files = fs.readdirSync(path.join(ctx.deck.root, '_blobs'));
      throw new Error(`no new picture: ${JSON.stringify(seen)}; blobs ${files.join(', ')}; logs ${ctx.logs.slice(-8).join(' / ')}`, { cause: error });
    });
    assert.match(now, /^\/_blob\/[0-9a-f]{32}$/);
    assert.deepEqual(srcs().slice(1), [ctx.appRef, ctx.plainRef], 'the other pictures stay');
    assert.match(slideFile(), /alt="Lighthouse"/, 'its description stays');
    const record = provenanceOf(now);
    assert.equal(record?.by, 'editor');
    assert.equal(record?.maker, 'source');
    assert.equal(record?.request?.prompt, 'A lighthouse at night');
    await ctx.page.click(...(await pointOf(stageNode('0'))));
    await ctx.page.press('z', mod);
    await until(() => srcs()[0] === ctx.sourceRef, 10000, 'undo restores the slide’s original picture');
    await ctx.page.press('z', { ...mod, shift: true });
    await until(() => srcs()[0] === now, 10000, 'redo restores the generated picture');
    assert.equal(fs.readFileSync(path.join(ctx.deck.root, '_blobs', 'media-provenance.json'), 'utf8').includes(KEY), false);
    assert.equal(ctx.logs.some(line => line.includes(KEY)), false);
  });

  it('(c) the app’s picture goes to the agent, naming the tool that made it', T, async () => {
    const before = slideFile();
    await openMenuOn(1);
    assert.equal(await waitEditor(`${menuItem}?.dataset.regenerate`), 'agent');
    await inEditor(`${menuItem}.click()`);
    assert.equal(await waitEditor(`document.querySelector('[data-regenerate-prompt]')?.value`), 'A harbour at noon');
    await inEditor(`document.querySelector('[data-regenerate-go="agent"]').click()`);
    const sent = await until(() => ctx.daemon.inbox.all().find(m => /Make the selected picture again/.test(m.text ?? '')), 20000, 'the request for the agent');
    assert.match(sent.text, /Harness pictures \(in e2e-app\)/);
    assert.match(sent.text, /Prompt: A harbour at noon/);
    assert.equal(slideFile(), before, 'the slide is unchanged');
  });
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;
  const motionBuilt = fs.existsSync(path.join(repoRoot, 'artifact-types', 'motion', 'scripts', 'cli.mjs'));
  it('(d) Motion: Caption from the sound waits for the agent, asks once, and its captions land', { ...T, skip: !ffmpeg ? 'no ffmpeg' : !motionBuilt && 'Motion is not built' }, async () => {
    const tmp = tmpDir('editor-media-motion');
    const clip = path.join(tmp, 'talk.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330',
      '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', clip], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const filmer = { ...ctx.caller, session: 'editor-media-film' };
    const film = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Said film', open: 'never' }, filmer);
    const id = ctx.daemon.store.require(film.url).id;
    const ref = String((await call('Artifact', { action: 'call', url: film.url, name: 'upload', args: { file: clip } }, filmer)).upload?.url);
    assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/);
    ctx.saidFilm = { url: film.url, id, ref, filmer };
    const sceneCode = `const FROM = 0;
kit.scene('talk', {
  init(kit) {
    kit.stage.append(kit.video('talk.mp4', { sound: true, from: FROM, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain' }));
  },
  render() {},
});
`;
    const scenes = { v: 1, stage: 'final', width: 1280, height: 720, fps: 30, background: '#f5efe6', fonts: {}, palettes: [], scenes: [{ id: 'talk', name: 'Talk', dur: 4, desc: 'Someone talks.' }] };
    await call('ArtifactData', { action: 'batch', url: film.url, writes: [
      { op: 'set', path: 'assets/talk.mp4', data: { ref, mime: 'video/mp4', w: 320, h: 180, note: 'a test pattern with a tone, 0–4 s' } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/scene-talk.js', data: { kind: 'js', text: sceneCode } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ] }, filmer);

    const IN_FILM = "!!document.querySelector('[data-video-transport]')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: 'true', ignore: [/favicon\.ico/] });
    // What's said is one of the optional tools.
    await enableMotionTools(page, { addClips: true, trimClips: true, clipCaptions: true });
    try {
      const inFilm = async expression => (await page.evaluateAll(`(${IN_FILM}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
      const waitFilm = (expression, ms = 30000) => until(() => inFilm(`(${expression}) || undefined`), ms, expression);
      const OPTIONS = `document.querySelector('button[aria-label="Talk, scene 1, scene options"]')`;
      const ITEM = label => `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === '${label}')`;
      assert.ok(await waitFilm(`!!${OPTIONS}`, 60000), 'the scene is on the timeline');
      // The scene's menu, once the page has read the clip (a click before that opens nothing).
      for (let tries = 0; tries < 10 && !(await inFilm(`!!${ITEM('Add captions')}`)); tries++) {
        await page.press('Escape');
        await inFilm(`${OPTIONS}.click()`);
        await waitFilm(`!!${ITEM('Add captions')}`, 3000).catch(() => null);
      }
      await waitFilm(`!!${ITEM('Add captions')}`, 1000).catch(async error => {
        const seen = await inFilm(`[...document.querySelectorAll('[role="menuitem"]')].map(i => i.textContent.trim()).join(' | ')`);
        throw new Error(`no Add captions in the scene menu: ${seen}`, { cause: error });
      });
      await inFilm(`${ITEM('Add captions')}.click()`);
      assert.equal(await waitFilm(`document.querySelector('[data-said-transcribe]')?.textContent.trim()`), 'Caption from the sound');
      await inFilm(`(() => { window.__said = []; new MutationObserver(() => { for (const n of document.querySelectorAll('[data-toast], [role=status], [role=alert], [aria-live], li')) { const t = n.textContent.trim(); if (t && t.length < 300 && !window.__said.includes(t)) window.__said.push(t); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); return true; })()`);
      // The agent wrote the film a moment ago, so the page counts it at work for a few seconds (the type server's
      // BUSY_MS, then a short grace). Captions made then could not be kept, so the button waits, saying why; a person
      // presses it once the agent is done.
      const first = await inFilm(`(b => ({ disabled: b.disabled, title: b.title }))(document.querySelector('[data-said-transcribe]'))`);
      if (first.disabled) assert.equal(first.title, 'You can change captions once the agent has finished.');
      assert.ok(await waitFilm(`document.querySelector('[data-said-transcribe]')?.disabled === false`, 30000), 'the button is pressable once the agent is done');
      await inFilm(`document.querySelector('[data-said-transcribe]').click()`);
      assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-media]')`, 20000), 'the consent dialog opens');
      assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'transcript');
      await page.evaluate("document.querySelector('[data-grant-allow]').click()");
      // The source answers: the button is back, and nothing failed.
      assert.ok(await waitFilm(`window.__said.includes('Captioning…') && document.querySelector('[data-said-transcribe]')?.textContent.trim() === 'Caption from the sound'`), 'the transcript came back');
      const said = await inFilm('window.__said');
      assert.equal(said.some(t => /could not be made|Nothing said was heard|wasn.t saved/.test(t)), false, JSON.stringify(said));
      // The captions land in the scene's module: the fixture's one stretch, on the seconds it was heard (0–1 s).
      const moduleFile = path.join(ctx.daemon.store.require(film.url).root, 'db', 'modules', 'scene-talk.js.json');
      const captions = await until(() => {
        const text = JSON.parse(fs.readFileSync(moduleFile, 'utf8')).text;
        const m = /const SAID = (\[.*\]);/.exec(text);
        return m && /captions: SAID/.test(text) ? JSON.parse(m[1]) : null;
      }, 10000, 'the captions in the scene module');
      assert.equal(captions.length, 1, JSON.stringify(captions));
      assert.match(captions[0].text, /^A fixture transcript of \d+ bytes\.$/);
      assert.deepEqual([captions[0].at, captions[0].dur], [0, 1]);
      assert.ok(said.includes('Captions added'), JSON.stringify(said));
      assert.deepEqual(ctx.asks.filter(a => a.artifactId === id).map(a => a.kind), ['transcript'], 'asked once, for a transcript');
    } finally {
      await page.close();
    }
  });
  const docsBuilt = fs.existsSync(path.join(repoRoot, 'artifact-types', 'docs', 'scripts', 'cli.mjs'));
  it('(e) Docs: Regenerate image… makes the source’s picture again in place, naming the source; the app’s goes to the agent', { ...T, timeout: 240000, skip: !docsBuilt && 'Docs is not built' }, async () => {
    const writer = { ...ctx.caller, session: 'editor-media-doc' };
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/docs', title: 'Harbour notes', open: 'never' }, writer);
    const { root, id } = ctx.daemon.store.require(made.url);
    const sourceRef = (await call('Artifact', { action: 'call', url: made.url, name: 'media', args: { kind: 'image', prompt: 'A lighthouse at dusk', aspect: '16:9' } }, writer)).images[0].ref;
    const own = path.join(tmpDir('editor-media-doc'), 'own.png');
    fs.writeFileSync(own, png(32, 18, [30, 90, 160]));
    const appRef = String((await call('Artifact', { action: 'call', url: made.url, name: 'upload', args: { file: own, provenance: { kind: 'image', source: 'Harness pictures', request: { prompt: 'A harbour at noon' } } } }, writer)).upload?.url);
    const blobId = ref => /^\/_blob\/([0-9a-f]{32})$/.exec(ref)?.[1];
    assert.ok(blobId(sourceRef) && blobId(appRef));
    const markdown = `# Harbour notes\n\n![Lighthouse](blob/${blobId(sourceRef)})\n\n![Harbour](blob/${blobId(appRef)})\n\nBelow the pictures.`;
    const created = await call('Artifact', { action: 'call', url: made.url, name: 'create', args: { call: { name: 'Harbour notes', doc: { markdown } } } }, writer);
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 500));

    const IN_DOC = "!!document.querySelector('.doc-text')";
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: 'true', ignore: [/favicon\.ico/] });
    await page.colorScheme('light');
    const inDoc = async expression => (await page.evaluateAll(`(${IN_DOC}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
    const waitDoc = (expression, ms = 20000) => until(() => inDoc(`(${expression}) || undefined`), ms, expression);
    const clickDoc = async selector => page.click(...(await pointOf(selector, page, IN_DOC)));
    const PICTURE = n => `document.querySelectorAll('.doc-media')[${n}]`;
    const srcOf = n => inDoc(`document.querySelectorAll('.doc-media img')[${n}]?.getAttribute('src') ?? ''`);
    const REGENERATE = `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === 'Regenerate image…')`;
    const DIALOG = `document.querySelector('[data-regenerate-prompt]')?.closest('[role="dialog"]')`;
    // The dialog fades out over the page after it has made a picture: until it has gone, a click lands on its backdrop.
    const dialogGone = () => waitDoc(`!${DIALOG}`);
    /** Selects picture `n`, opens its More actions menu, and picks Regenerate image… once the page has read its record. */
    async function regenerateDialog(n) {
      await dialogGone();
      for (let tries = 0; tries < 8; tries++) {
        // On screen first: a click past the window's edge selects nothing, and the bar stays on the last picture.
        await inDoc(`(${PICTURE(n)}.scrollIntoView({ block: 'center' }), true)`);
        await sleep(200);
        await clickDoc(PICTURE(n));
        await waitDoc(`!!document.querySelector('[data-image-bar] button[aria-label="More actions"]')`, 5000).catch(() => null);
        await clickDoc(`document.querySelector('[data-image-bar] button[aria-label="More actions"]')`);
        if (await waitDoc(`!!${REGENERATE}`, 3000).catch(() => false)) break;
        await page.press('Escape');
      }
      await clickDoc(REGENERATE);
      return waitDoc(`${DIALOG}?.textContent`);
    }
    try {
      assert.ok(await waitDoc(`document.querySelectorAll('.doc-media img').length === 2`, 60000), 'the doc shows its two pictures');
      // The source's picture: made again by the source that made it, which the dialog names, in its place.
      let said = await regenerateDialog(0);
      assert.match(said, /Fixture pictures makes it again, and the new picture takes this one’s place\./);
      assert.equal(await inDoc(`document.querySelector('[data-regenerate-prompt]').value`), 'A lighthouse at dusk');
      await inDoc(typeInto(`document.querySelector('[data-regenerate-prompt]')`, 'A lighthouse at night'));
      await inDoc(`document.querySelector('[data-regenerate-go="source"]').click()`);
      await allowAsk(page, 'image');
      const remade = await until(() => provenanceRefs(root).find(ref => provenanceIn(root, ref)?.request?.prompt === 'A lighthouse at night'), 30000, 'the new picture’s record');
      assert.deepEqual([provenanceIn(root, remade).by, provenanceIn(root, remade).maker, provenanceIn(root, remade).name], ['editor', 'source', 'fixture']);
      assert.ok(await waitDoc(`(document.querySelectorAll('.doc-media img')[0]?.getAttribute('src') ?? '').includes('${blobId(remade)}')`), 'the new picture takes the old one’s place');
      assert.ok((await srcOf(1)).includes(blobId(appRef)), 'the other picture stays');
      assert.equal(await inDoc(`document.querySelectorAll('.doc-media img').length`), 2, 'still two pictures');
      await dialogGone();
      await clickDoc(PICTURE(0));
      await page.press('z', mod);
      await until(async () => (await srcOf(0)).includes(blobId(sourceRef)), 10000, 'undo restores the document’s original picture');
      await page.press('z', { ...mod, shift: true });
      await until(async () => (await srcOf(0)).includes(blobId(remade)), 10000, 'redo restores the generated picture');

      // Another image source chosen since: the dialog says which makes it now, and that one does, asking first.
      await useSource('other', 'image');
      await sleep(5500); // the page keeps what it read of the sources for 5 s
      said = await regenerateDialog(0);
      const madeWith = provenanceIn(root, remade).source;
      assert.ok(said.includes(`Made with ${madeWith}; your image source is now Other sources, which makes the new picture in this one’s place.`), said);
      await inDoc(`document.querySelector('[data-regenerate-go="source"]').click()`);
      await allowAsk(page, 'image');
      const byOther = await until(() => provenanceRefs(root).find(ref => provenanceIn(root, ref)?.name === 'other'), 30000, 'the picture the other source made');
      assert.deepEqual([provenanceIn(root, byOther).by, provenanceIn(root, byOther).request?.prompt], ['editor', 'A lighthouse at night']);
      assert.ok(await waitDoc(`(document.querySelectorAll('.doc-media img')[0]?.getAttribute('src') ?? '').includes('${blobId(byOther)}')`), 'it takes the picture’s place');
      await useSource('fixture', 'image');

      // The app's picture: the agent makes it again with its own tool; the doc is unchanged.
      said = await regenerateDialog(1);
      assert.match(said, /makes it again with the tool that made it \(Harness pictures\)\./);
      assert.equal(await inDoc(`document.querySelector('[data-regenerate-prompt]').value`), 'A harbour at noon');
      await inDoc(`document.querySelector('[data-regenerate-go="agent"]').click()`);
      // Docs asks in a comment on the picture, addressed to the agent.
      const thread = async () => JSON.stringify(await ctx.daemon.tools.call('ArtifactComments', { action: 'read', url: made.url }, writer));
      const sent = await until(async () => {
        const said = [JSON.stringify(ctx.daemon.inbox.all().filter(m => m.artifactId === id)), await thread()].find(text => text.includes('Make this picture again'));
        return said ?? null;
      }, 20000, 'the request for the agent').catch(async error => {
        throw new Error(`no request: inbox ${JSON.stringify(ctx.daemon.inbox.all().filter(m => m.artifactId === id)).slice(0, 600)}; comments ${(await thread()).slice(0, 600)}`, { cause: error });
      });
      assert.match(sent, /Harness pictures \(in e2e-app\)/);
      assert.match(sent, /Prompt: A harbour at noon/);
      assert.ok((await srcOf(1)).includes(blobId(appRef)), 'the app’s picture stays');
      assert.equal(ctx.asks.filter(a => a.artifactId === id).map(a => a.kind).join(), 'image,image', 'asked for each source, once');
    } finally {
      await useSource('fixture', 'image').catch(() => {});
      await page.close();
    }
  });

  const IN_FILM = "!!document.querySelector('[data-video-transport]')";
  /** The film's Properties panel (once Tweaks: the scene, What's said, the voiceover), open. */
  async function openProperties(page) {
    const inFilm = async expression => (await page.evaluateAll(`(${IN_FILM}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
    const TAB = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((button) => button.textContent.trim() === 'Properties')`;
    await until(
      () =>
        inFilm(`(() => {
          if (!document.querySelector('[data-video-panel]')) return void document.querySelector('button[aria-label="Properties"]')?.click();
          const tab = ${TAB};
          if (tab && tab.getAttribute('aria-selected') !== 'true') return void tab.click();
          return true;
        })()`),
      20000,
      'the Properties panel',
    ).catch(async error => {
      const seen = await inFilm(`[...document.querySelectorAll('button[aria-label], [role="tab"]')].map(b => b.getAttribute('aria-label') || b.textContent.trim()).join(' | ')`);
      throw new Error(`no Properties panel: ${seen}`, { cause: error });
    });
    return inFilm;
  }

  it('(f) Motion: Record this line records the source’s line with the same source and voice; with another source now, the agent does', { ...T, timeout: 240000, skip: !motionBuilt && 'Motion is not built' }, async () => {
    const filmer = { ...ctx.caller, session: 'editor-media-voice' };
    const film = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Narrated film', open: 'never' }, filmer);
    const { root, id } = ctx.daemon.store.require(film.url);
    const spoken = await call('Artifact', { action: 'call', url: film.url, name: 'media', args: { kind: 'speech', lines: [{ text: 'The furnace is lit before dawn.' }], voice: 'v2' } }, filmer);
    const first = spoken.clips?.[0];
    assert.match(String(first?.ref), /^\/_blob\/[0-9a-f]{32}$/, JSON.stringify(spoken).slice(0, 300));
    assert.deepEqual([provenanceIn(root, first.ref)?.maker, provenanceIn(root, first.ref)?.name, provenanceIn(root, first.ref)?.request?.voice], ['source', 'fixture', 'v2']);
    const scenes = { v: 1, stage: 'final', width: 1280, height: 720, fps: 30, background: '#f5efe6', fonts: {}, palettes: [], scenes: [{ id: 'yard', name: 'Yard', dur: 4, desc: 'The yard at dawn.' }] };
    const sceneCode = `kit.scene('yard', {
  init(kit) {
    const word = document.createElement('div');
    word.textContent = 'The yard';
    word.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;font:600 64px system-ui';
    kit.stage.append(word);
  },
  render() {},
});
`;
    const narration = `kit.narration((T) => ({ lines: [\n  { at: T.yard + 0.5, text: "The furnace is lit before dawn.", audio: 'vo-1', dur: ${first.dur} },\n] }));\n`;
    await call('ArtifactData', { action: 'batch', url: film.url, writes: [
      { op: 'set', path: 'assets/vo-1', data: { ref: first.ref, mime: first.mime, dur: first.dur } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/scene-yard.js', data: { kind: 'js', text: sceneCode } },
      { op: 'set', path: 'modules/narration.js', data: { kind: 'js', text: narration } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ] }, filmer);
    const narrationText = () => JSON.parse(fs.readFileSync(path.join(root, 'db', 'modules', 'narration.js.json'), 'utf8')).text;
    // A new recording gets its own name. Follow the line while its old clip is being removed.
    const audioName = () => /\baudio:\s*['"](vo-[a-f0-9]+)['"]/.exec(narrationText())?.[1];
    const assetPath = name => path.join(root, 'db', 'assets', name + '.json');
    const asset = () => {
      const name = audioName();
      if (!name) return null;
      try {
        return JSON.parse(fs.readFileSync(assetPath(name), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    };
    assert.equal(asset()?.ref, first.ref);

    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: 'true', ignore: [/favicon\.ico/] });
    await enableMotionTools(page, { voiceover: true });
    try {
      const inFilm = await openProperties(page);
      const waitFilm = (expression, ms = 30000) => until(() => inFilm(`(${expression}) || undefined`), ms, expression);
      const LINE = `document.querySelector('[data-voice-line="1"] textarea')`;
      const RERECORD = `document.querySelector('[data-voice-rerecord="1"]')`;
      await waitFilm(`!!document.querySelector('[data-fold="voice"]')`);
      if (!(await inFilm(`!!${LINE}`))) await inFilm(`document.querySelector('[data-fold="voice"] [data-ui-section-head] button')?.click()`);
      assert.equal(await waitFilm(`${LINE}?.value`), 'The furnace is lit before dawn.');

      // Its clip is the source's: the page records it again, in the same voice, in its place.
      await inFilm(typeInto(LINE, 'The furnace is lit at dawn.'));
      assert.ok(await waitFilm(`${RERECORD} && !${RERECORD}.disabled`, 30000), 'Record this line, once the agent is done');
      await inFilm(`${RERECORD}.click()`);
      await allowAsk(page, 'speech');
      const now = await until(() => {
        const ref = asset()?.ref;
        return ref && ref !== first.ref && !fs.existsSync(assetPath('vo-1')) ? ref : null;
      }, 30000, 'the line to link its new clip and release the old one').catch(async error => {
        const seen = await inFilm(`[...document.querySelectorAll('[data-toast], [role=status], [role=alert], [aria-live]')].map(n => n.textContent.trim()).filter(Boolean).join(' | ')`);
        const assets = fs.readdirSync(path.join(root, 'db', 'assets'));
        throw new Error(`no new clip: said ${JSON.stringify(seen)}; assets ${assets.join(', ')}; ${audioName()} ${JSON.stringify(asset())}; records ${provenanceRefs(root).length}; logs ${ctx.logs.slice(-6).join(' / ')}`, { cause: error });
      });
      assert.match(now, /^\/_blob\/[0-9a-f]{32}$/);
      assert.equal(audioName(), 'vo-' + now.slice(-8));
      const record = provenanceIn(root, now);
      assert.deepEqual([record?.by, record?.maker, record?.name, record?.request?.voice], ['editor', 'source', 'fixture', 'v2'], JSON.stringify(record));
      assert.ok(JSON.stringify(record.request).includes('The furnace is lit at dawn.'), JSON.stringify(record.request));
      assert.match(narrationText(), /text: "The furnace is lit at dawn\."/);
      assert.ok(await waitFilm(`${LINE}?.value === 'The furnace is lit at dawn.' && !${RERECORD}`), 'the line now says it');

      // Another speech source chosen since: the line's voice is not one it has, so the agent records it.
      await useSource('other', 'speech');
      await sleep(5500); // the page keeps what it read of the sources for 5 s
      await inFilm(typeInto(LINE, 'The furnace is lit by six.'));
      assert.ok(await waitFilm(`${RERECORD} && !${RERECORD}.disabled`), 'Record this line');
      await inFilm(`${RERECORD}.click()`);
      const sent = await until(() => ctx.daemon.inbox.all().find(m => m.artifactId === id && JSON.stringify(m).includes('The furnace is lit by six.')), 20000, 'the change for the agent').catch(async error => {
        const seen = await inFilm(`[...document.querySelectorAll('[data-toast], [role=status], [role=alert], [aria-live]')].map(n => n.textContent.trim()).filter(Boolean).join(' | ')`);
        throw new Error(`no request: said ${JSON.stringify(seen)}; the film's inbox ${JSON.stringify(ctx.daemon.inbox.all().filter(m => m.artifactId === id)).slice(0, 1500)}; ${audioName()} ${JSON.stringify(asset())}`, { cause: error });
      });
      assert.match(JSON.stringify(sent), /Change the voiceover/);
      await sleep(1500);
      assert.equal(asset()?.ref, now, 'nothing recorded');
      assert.equal(audioName(), 'vo-' + now.slice(-8));
      assert.equal(await page.evaluate(`!!document.querySelector('[data-grant-media]')`), false, 'nothing asked');
      assert.deepEqual(ctx.asks.filter(a => a.artifactId === id).map(a => a.kind), ['speech'], 'asked once, for the source that recorded it');
    } finally {
      await useSource('fixture', 'speech').catch(() => {});
      await page.close();
    }
  });

  it('(g) Motion: a transcript source with no timings hides Caption from the sound and Caption from recording', { ...T, timeout: 240000, skip: !ffmpeg ? 'no ffmpeg' : !motionBuilt && 'Motion is not built' }, async () => {
    assert.ok(ctx.saidFilm, 'the film (d) made');
    const { url, id, ref, filmer } = ctx.saidFilm;
    // A recorded take over the film's clip, so a take's captions show as well as the scene's. `modules/laid.json` is the
    // page's (what a person did by hand): no tool writes it, so it is put in the folder, as a person's recording leaves it.
    const take = 'voice-e2e001.mp4';
    await call('ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: `assets/${take}`, data: { ref, mime: 'video/mp4', w: 320, h: 180 } }] }, filmer);
    const laid = { v: 1, items: [{ id: 'take1', kind: 'sound', asset: take, scene: 'talk', at: 0, dur: 3 }], mutes: [] };
    fs.writeFileSync(path.join(ctx.daemon.store.require(url).root, 'db', 'modules', 'laid.json.json'), JSON.stringify({ kind: 'json', text: JSON.stringify(laid) }) + '\n');
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: 'true', ignore: [/favicon\.ico/] });
    const BUTTONS = `[!!document.querySelector('[data-said-transcribe]'), !!document.querySelector('[data-take-transcribe]')].join()`;
    try {
      await enableMotionTools(page, { addClips: true, trimClips: true, clipCaptions: true });
      let inFilm = await openProperties(page);
      // With the timed source, both are offered.
      assert.ok(await until(() => inFilm(`${BUTTONS} === 'true,true' || undefined`), 30000, 'both caption buttons').catch(async error => {
        throw new Error(`with a timed source: ${await inFilm(BUTTONS)}`, { cause: error });
      }));
      // The text alone gives no seconds to put a caption on: neither is offered, the agent's ways stay.
      await useSource('plain-text', 'transcript');
      await enableMotionTools(page, { addClips: true, trimClips: true, clipCaptions: true });
      inFilm = await openProperties(page);
      assert.ok(await until(() => inFilm(`(!!document.querySelector('[data-said] textarea') && !!document.querySelector('[data-take-ask]')) || undefined`), 30000, 'the captions sections'));
      await sleep(2000);
      assert.equal(await inFilm(BUTTONS), 'false,false');
    } finally {
      await useSource('fixture', 'transcript').catch(() => {});
      await page.close();
    }
  });
});

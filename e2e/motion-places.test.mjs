// Going to something in a film (a scene, a title, a caption, a comment, a moment's link) while the film is changing.
// Each press is made in the same turn as the undo or redo, so the film on show is still the one before.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { chromeSkip, hostPage } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { install, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { encodeAnimationAnchor } from '../packages/motion-core/src/anchors.ts';

const T = { timeout: 120_000 };
const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const REDO = { ...UNDO, shift: true };
const talk = path.join(repoRoot, 'test-artifacts/motion/captions');
const talkDoc = (doc) => JSON.parse(fs.readFileSync(path.join(talk, 'db', `${doc}.json`), 'utf8'));

// Gate 0-2, Pond 2-6, Talk 6-10 (a clip with captions): everything else there is to go to is in Pond.
const GATE = 2;
const LONG_GATE = 3.5;
const SCENES = [
  { id: 'gate', name: 'Gate', dur: GATE, desc: 'A gate.' },
  { id: 'pond', name: 'Pond', dur: 4, desc: 'Reeds by the water.', controls: [{ id: 'reeds', label: 'Reeds', min: 0, max: 10, value: 2, keys: [[0, 2], [3, 8]], ease: 'linear' }] },
  { id: 'talk', name: 'Talk', dur: 4, desc: 'A clip with captions.' },
];
const json = (value) => ({ kind: 'json', text: JSON.stringify(value) });
const SCENES_JSON = json({ v: 1, stage: 'final', prompt: '2', width: 640, height: 360, fps: 30, background: '#101418', fonts: {}, palettes: [], scenes: SCENES });
const CSS = `.note { position: absolute; left: 40px; top: 40px; margin: 0; color: #fff; font: 32px sans-serif; }
.reeds { position: absolute; left: 440px; bottom: 60px; width: 120px; margin: 0; background: #4f8a5b; }`;
const GATE_CODE = "kit.scene('gate', { init(kit) { kit.stage.append(kit.h('<p class=\"note\">The gate</p>')); }, render() {} });";
// The reeds are on the picture from the second to the third second of their scene only.
const POND_CODE = `kit.scene('pond', {
  init(kit) { this.reeds = kit.stage.appendChild(kit.h('<p class="reeds">Reeds</p>')); },
  render(t, kit) {
    this.reeds.style.opacity = t >= 2 && t < 3 ? 1 : 0;
    this.reeds.style.height = 40 + 4 * kit.control('reeds', 2) + 'px';
  },
});`;
const NARRATION = "kit.narration((T) => ({ lines: [{ at: T.pond + 0.5, text: 'By the water.', audio: 'line', dur: 0.8 }] }));";
const SCRIPT = 'window.CUT = kit.scenes();';
// The other version is the same film with its first scene stretched by hand.
const modules = {
  'scenes.json': SCENES_JSON,
  'base.css': { kind: 'css', text: CSS },
  'scene-gate.js': { kind: 'js', text: GATE_CODE },
  'scene-pond.js': { kind: 'js', text: POND_CODE },
  'scene-talk.js': talkDoc('modules/scene-talk.js'),
};
const VERSION_GATE = 5;

/** A silent WAV of 0.8 s. */
function silence() {
  const data = 0.8 * 16_000 * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data, 40);
  return wav;
}

describe('motion: going to something while the film is changing', { skip: skipFor('motion') || chromeSkip() }, () => {
  const W = 'window.film.contentWindow';
  const D = 'window.film.contentDocument';
  const q = (selector) => `${D}.querySelector(${JSON.stringify(selector)})`;
  const all = (selector) => `[...${D}.querySelectorAll(${JSON.stringify(selector)})]`;
  const named = (selector, name) => `${all(selector)}.find((el) => (el.getAttribute('aria-label') ?? el.textContent).trim().startsWith(${JSON.stringify(name)}))`;
  const click = (el) => `${el}.click();`;
  const keyDown = (key) => `(${D}.activeElement ?? ${D}.body).dispatchEvent(new ${W}.KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }));`;
  const middle = (el) => `(() => { const r = ${el}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`;
  const tab = (name) => click(named('[data-video-panel] [role="tab"]', name));
  /** The playhead, in seconds, from the timecode on show (mm:ss:ff at 30 fps). */
  const NOW = `(([m, s, f]) => m * 60 + s + f / 30)((${q('[data-time-display] > span')}?.textContent ?? '').split(':').map(Number))`;
  const at = (seconds) => `Math.abs(${NOW} - ${seconds}) < 0.06`;
  const LONG = `/${LONG_GATE} seconds/.test(${q('[data-scene-button="0"]')}?.getAttribute('aria-label'))`;
  const command = (cmd) => `${W}.postMessage(${JSON.stringify({ openArtifacts: 'chrome_cmd', ...cmd })}, location.origin);`;
  const moment = (seconds) => command({ cmd: 'goto_moment', hash: `#t${seconds}` });
  const shots = screenshots();
  let run, root, browser, page, url;
  let long = false;

  before(async () => {
    const { dir } = install(typePath('motion'));
    run = cli(dir, { HOME: tmpDir('places-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('places-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('places-film'), 'film');
    fs.cpSync(path.join(talk, '_blobs'), path.join(root, '_blobs'), { recursive: true });
    const sound = silence();
    const hash = createHash('md5').update(sound).digest('hex');
    fs.writeFileSync(path.join(root, '_blobs', `${hash}.wav`), sound);
    const docs = {
      'film/meta': { v: 1, title: 'Places', updatedAt: Date.now() },
      'film/script': { code: SCRIPT },
      ...Object.fromEntries(Object.entries(modules).map(([name, doc]) => [`modules/${name}`, doc])),
      'modules/narration.js': { kind: 'js', text: NARRATION },
      'modules/hand-titles.json': json({ v: 1, titles: [{ id: 'reedy', scene: 'pond', text: 'Reedy', x: 0.5, y: 0.2, size: 0.07, ink: '#ffffff', from: 1.5, to: 3 }] }),
      'modules/laid.json': json({ v: 1, items: [{ id: 'oval1', kind: 'shape', scene: 'pond', at: 2, dur: 1.5, box: { x: 0.4, y: 0.6, w: 0.2, h: 0.2 }, shape: 'oval', ink: '#ffffff', weight: 0.01 }], mutes: [] }),
      'assets/talk.mp4': talkDoc('assets/talk.mp4'),
      'assets/line': { ref: `/_blob/${hash}`, mime: 'audio/wav', dur: 0.8 },
      'versions/slow': { v: 1, name: 'Slow gate', n: 2 },
      'film/versions': { v: 1 },
      ...Object.fromEntries(Object.entries(modules).map(([name, doc]) => [`version-modules/slow.${name}`, doc])),
      'version-edits/slow.recut.json': json({ v: 1, scenes: [{ id: 'gate', dur: { was: GATE, v: VERSION_GATE } }] }),
    };
    for (const [doc, data] of Object.entries(docs)) {
      const file = path.join(root, 'db', `${doc}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data));
    }
    ({ url } = await run.json(['open', root, '--type', 'motion', '--json']));
    const { origin } = new URL(url);
    const comment = async (text, anchor) => {
      const answer = await fetch(new URL('_api/comments/create', url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ input: { anchor: encodeAnimationAnchor(anchor), label: 'Film', text } }),
      });
      assert.equal(answer.status, 200, await answer.text());
    };
    await comment('More reeds here', { kind: 'point', t: 4.5, x: 0.5, y: 0.5 });
    await comment('Slower still', { kind: 'point', t: 3, x: 0.5, y: 0.5, view: { version: 'slow', ratio: null } });
    const flags = Object.fromEntries(
      ['versions', 'ratios', 'layers', 'titles', 'shapes', 'trimScenes', 'splitScenes', 'timelineRows', 'captionRows', 'addClips', 'trimClips', 'clipCaptions', 'media', 'controls', 'script', 'recording', 'voiceover', 'storyboard'].map((flag) => [flag, true]),
    );
    const opened = await run.json(['open', root, '--shell', origin, '--json']);
    browser = await launch({ width: 1400, height: 1000, initialStorage: { 'open-artifacts.video.flags': JSON.stringify(flags), 'motion-timecode': 'on' } });
    page = await browser.load(hostPage(origin), { ready: 'document.readyState === "complete"', ignore: [/\/favicon\.ico$/] });
    await page.evaluate(`(() => {
      document.body.innerHTML = '';
      document.body.style.margin = '0';
      window.film = document.createElement('iframe');
      film.name = 'open-artifacts-shell';
      film.src = ${JSON.stringify(opened.url)};
      film.style.cssText = 'border:0;display:block;width:100vw;height:100vh';
      document.body.append(film);
    })()`);
    assert.ok(await page.waitFor(`${all('[data-scene-button]')}.length === 3 && !!${q('[data-voice-line] button, [data-voice-lane] button')}`, 60_000), 'the film did not get ready');
    await page.evaluate(`${W}.focus()`);
    // The first scene made longer by hand: from here on undo and redo change where everything after it is.
    await page.evaluate(click(q('button[aria-label="Properties"]')));
    const length = q('[data-video-panel] input[aria-label="Length"]');
    assert.ok(await page.waitFor(length, 10_000));
    await page.evaluate(`${length}.focus(); ${length}.select();`);
    await page.cdp('Input.insertText', { text: String(LONG_GATE) });
    await page.press('Enter');
    assert.ok(await page.waitFor(LONG, 15_000), 'the scene did not get longer');
    long = true;
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** Where second `t` of the film with the short first scene is now. */
  const placed = (t) => (t < GATE ? t : t + (long ? LONG_GATE - GATE : 0));
  const put = async (t) => {
    const to = placed(Math.min(t, 10));
    await page.evaluate(`${D}.activeElement?.blur?.()`);
    // Already there, the link would be followed at some later moment and move the playhead after the press.
    if (await page.evaluate(at(to))) return;
    await page.evaluate(moment(to));
    assert.ok(await page.waitFor(at(to), 5000), `the playhead is at ${await page.evaluate(NOW)}, not ${to}`);
  };
  /** Undoes or redoes the longer scene and does `press` (page code, or a point to click) before the changed film is up. */
  const change = async (press) => {
    if (typeof press === 'string') {
      await page.evaluate(`window.failed = null; ${W}.addEventListener('keydown', () => setTimeout(() => {
        window.early = ${LONG} === ${long};
        try { ${press} } catch (error) { window.failed = String(error); }
      }), { once: true, capture: true })`);
    }
    await page.press('z', long ? UNDO : REDO);
    if (typeof press !== 'string') await page.click(...press);
    long = !long;
    assert.ok(await page.waitFor(long ? LONG : `!${LONG}`, 15_000), 'the film did not change');
    if (typeof press === 'string') {
      assert.equal(await page.evaluate('window.failed'), null);
      assert.ok(await page.evaluate('window.early'), 'the press came after the changed film');
    }
  };

  /** Long enough for a playhead that would go on to have gone. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 600));

  const panel = (name) => named('[data-video-panel] button', name);
  const menu = (button, item) => `(async () => {
    ${click(button)}
    for (let n = 0; n < 40; n++) {
      const found = ${named('[role="menuitem"]', item)};
      if (found) return found.click();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    window.failed = 'no ' + ${JSON.stringify(item)};
  })();`;
  /** Finds words; the search itself goes to them, so the playhead is put where the press is made from. */
  const find = (words, from = 0) => async () => {
    await page.press('f', UNDO);
    const field = q('[data-film-find] input');
    assert.ok(await page.waitFor(`${field} && ${D}.activeElement === ${field}`, 5000), 'Find did not open');
    await page.cdp('Input.insertText', { text: words });
    assert.ok(await page.waitFor(`/1 \\/ 1|1 of 1/.test(${q('[data-film-find] [role="status"]')}.textContent)`, 5000), 'not found');
    // Out of the field, whose own words undo and redo would change.
    await put(from);
  };
  // `el` is clicked by the page's code, `point` with the mouse, `press` is done as it is; `at` is where that is in the
  // film with the short first scene, `from` where the playhead is before (0), `open` what brings the control on show.
  const ENTRIES = [
    ['a scene card', { point: q('[data-scene-button="1"]'), at: 4 }],
    ['a title', { el: named('[data-title-lane] button', 'Reedy'), at: 3.5 }],
    ['a laid shape', { point: q('[data-laid-id="oval1"]'), at: 4 }],
    ['a caption on the timeline', { el: q('[data-caption-lane] button'), at: 6.3 }],
    ['a caption in the panel', { open: tab('Properties'), from: 6, el: `${all('[data-video-panel] [data-caption-show]')}[1]`, at: 8.12 }],
    ['Edit captions', { press: menu(named('[data-scene-menu]', 'Talk'), 'Edit captions'), at: 6.32 }],
    ['a comment on the timeline', { el: q('[data-timeline-pin]'), at: 4.5 }],
    ['a voiceover line on the timeline', { el: named('[data-voice-lane] button', 'Line 1'), at: 2.5 }],
    ['a voiceover line in the panel', { open: tab('Properties'), el: panel('Go to line 1'), at: 2.5 }],
    ['a scene in the script', { open: tab('Properties'), el: panel('Go to Pond'), at: 2 }],
    ['the next scene in the panel', { open: tab('Properties'), el: panel('Next scene'), at: 4.4 }],
    ['Properties in a scene’s menu', { press: menu(named('[data-scene-menu]', 'Pond'), 'Properties'), at: 2 }],
    ['a layer that is off the picture', { open: tab('Properties'), from: 2, el: named('[data-layers-tree] [role="treeitem"]', 'Reeds'), at: 4.03 }],
    ['a keyframe', { open: tab('Tweaks'), el: q('[data-key-id="pond/reeds/1"]'), at: 5 }],
    ['the next keyframe', { open: tab('Tweaks'), from: 2, el: panel('Next keyframe'), at: 5 }],
    ['a clip in Media', { open: tab('Media'), el: q('[data-video-media] [data-media="talk.mp4"]'), at: 6 }],
    ['Next cut', { el: q('button[aria-label="Next cut"]'), at: 2 }],
    ['Previous cut', { from: Infinity, el: q('button[aria-label="Previous cut"]'), at: 6 }],
    ['Page Up', { press: keyDown('PageUp'), at: 2 }],
    ['End', { press: keyDown('End'), at: 10 }],
    ['Page Down', { from: Infinity, press: keyDown('PageDown'), at: 6 }],
    ['a storyboard scene', { open: click(q('[data-storyboard-button]')), el: q('[data-board-scene="1"]'), at: 4.4 }],
    ['a scene in Read as text', { open: menu(q('[data-video-more]'), 'Read as text'), el: q('[data-video-read-scene="1"] button'), at: 2 }],
    // Shown in the middle of the seconds it is on for.
    ['the next match in Find', { open: find('Reedy'), el: named('[data-film-find] button', 'Next match'), at: 4.25 }],
    ['a match in Find that is on show already', { open: find('Reedy', 4.1), el: named('[data-film-find] button', 'Next match'), at: 4.1 }],
  ];

  it('the playhead lands on it in the changed film, whatever it was gone to with', T, async () => {
    const wrong = [];
    for (const [name, { open, from = 0, el, point, press, at: place }] of ENTRIES) {
      await put(from);
      if (typeof open === 'function') await open();
      else if (open !== undefined) await page.evaluate(open);
      const control = el ?? point;
      if (control !== undefined) assert.ok(await page.waitFor(control, 5000), `${name}: not there`);
      await change(point !== undefined ? await page.evaluate(middle(point)) : (press ?? click(el)));
      if (!(await page.waitFor(at(placed(place)), 3000))) wrong.push(`${name}: at ${await page.evaluate(NOW)}, not ${placed(place)}`);
      await page.press('Escape');
      await page.press('Escape');
    }
    assert.deepEqual(wrong, []);
    if (shots.dir) await shots(page, 'motion-places.png');
  });

  it('a playhead moved or played meanwhile is left where the person put it', T, async () => {
    const card = click(named('[data-title-lane] button', 'Reedy'));
    await put(1);
    await change(card + keyDown('Home'));
    await settled();
    assert.ok(await page.evaluate(at(0)), `moved: at ${await page.evaluate(NOW)}`);
    await change(card + keyDown(' '));
    const playing = q('[data-video-transport] button[aria-label="Pause"]');
    assert.ok(await page.waitFor(playing, 5000), 'the film did not play');
    await page.press(' ');
    assert.ok(await page.waitFor(`!${playing}`, 5000));
  });

  it('a link to a moment past the end of the film on show goes there once the longer film is up', T, async () => {
    if (long) await change('');
    await put(0);
    await change(moment(11));
    assert.ok(await page.waitFor(at(11), 5000), `at ${await page.evaluate(NOW)}`);
  });

  it('a comment on a track is drafted where it was pressed, in the changed film too', T, async () => {
    await put(0);
    await page.evaluate(command({ cmd: 'comments_mode', on: true }));
    const track = q('[data-comment-track="title-reedy"]');
    assert.ok(await page.waitFor(track, 5000), 'no track to comment on');
    await change(await page.evaluate(middle(track)));
    assert.ok(await page.waitFor(at(placed(4.25)), 5000), `at ${await page.evaluate(NOW)}, not ${placed(4.25)}`);
    await page.press('Escape');
    await page.evaluate(command({ cmd: 'comments_mode', on: false }));
    assert.ok(await page.waitFor(`!${track}`, 5000), 'comment mode did not end');
  });

  it('a comment made in another version opens that version at its moment there', T, async () => {
    await put(0);
    await page.evaluate(command({ cmd: 'comments_list', open: true }));
    // The list is in a shadow root.
    const card = (text) => `((find) => find(${D}))(function find(root) {
      for (const el of root.querySelectorAll('*')) {
        if (el.matches('[data-comments-panel] .line-clamp-3') && el.textContent.trim() === ${JSON.stringify(text)}) return el;
        const inside = el.shadowRoot && find(el.shadowRoot);
        if (inside) return inside;
      }
      return null;
    })`;
    assert.ok(await page.waitFor(card('Slower still'), 5000), 'the comment is not listed');
    await page.click(...(await page.evaluate(middle(card('Slower still')))));
    // Second 3 of the film, a second into Pond, whose start is at 5 s where Gate is stretched to 5 s.
    assert.ok(await page.waitFor(`/5 seconds/.test(${q('[data-scene-button="0"]')}?.getAttribute('aria-label')) && ${at(6)}`, 15_000), `at ${await page.evaluate(NOW)}, not 6`);
    if (!(await page.evaluate(`!!${card('More reeds here')}`))) await page.evaluate(command({ cmd: 'comments_list', open: true }));
    assert.ok(await page.waitFor(card('More reeds here'), 5000), 'the list did not come back');
    await page.click(...(await page.evaluate(middle(card('More reeds here')))));
    assert.ok(await page.waitFor(at(placed(4.5)), 15_000), `at ${await page.evaluate(NOW)}, not ${placed(4.5)}`);
  });
});

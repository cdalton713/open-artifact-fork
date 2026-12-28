// Sketched looks before a film, in Chrome with the installed Motion type. The film has `modules/first-looks.json` and
// the code of two of its three looks, and no `film/script`.
//
//  (a) `check` passes a film that is still at the looks stage.
//  (b) Without the looks preference the page shows the empty stage and no looks.
//  (c) With it, the looks show over the stage: each look's name and its words, a Make this one button only for a look
//      with code, its first frame drawn as a picture, a frame whose code throws as "Couldn’t be drawn" and a look with
//      no code yet as "Not sketched yet".
//  (d) Escape in the looks puts them away; with the focus outside them it does nothing.
//  (e) Writing the film's script, as the agent does once a look is picked, puts the looks away; raising "again" in
//      first-looks.json brings them back over the film.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { png } from './lib/http.mjs';
import { readPng } from '../packages/server-sdk/test/png.ts';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const TYPE = 'motion';
const T = { timeout: 120_000 };
const browserSkip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;

function skip() {
  const dir = typePath(TYPE);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return `${TYPE} is not in ${dir}`;
  const missing = ['scripts/cli.mjs', 'scripts/editors/motion/index.html'].filter((f) => !fs.existsSync(path.join(dir, f)));
  return missing.length ? `${TYPE} is not built (npm run build): no ${missing.join(', ')}` : false;
}

const LOOKS = {
  v: 1,
  width: 640,
  height: 360,
  lang: 'en',
  looks: [
    { name: 'Chalk', say: 'Numbers chalked on a board', fonts: { display: { family: 'Georgia' } }, stills: [1, 2, 3, 4].map((n) => ({ note: `Beat ${n}`, what: `Moment ${n}.` })) },
    { name: 'Neon', say: 'A sign lights up letter by letter', stills: [1, 2, 3, 4].map((n) => ({ note: `Buzz ${n}`, what: `Step ${n}.` })) },
    { name: 'Paper', say: 'Cut paper layers slide in', stills: [] },
  ],
};

const frame = (bg) => `\`<div style="position:absolute;inset:0;background:${bg}"></div>\``;
// Look 1 draws all five frames, its first one filled by the film's picture; look 2's last frame calls something that
// isn't there.
const PICTURE = `\`<img alt="" src="\${kit.assets.url('dot.png')}" style="position:absolute;inset:0;width:100%;height:100%">\``;
const LOOK_1 = `return [${PICTURE}, ${[1, 2, 3, 4].map(() => frame('#2f4f3f')).join(', ')}];`;
const LOOK_2 = `return [${[0, 1, 2, 3].map(() => frame('#1a1033')).join(', ')}, notThere()];`;

const looksShown = `Boolean(document.querySelector('[data-first-looks]'))`;

describe(`${TYPE} looks first`, { skip: skip() }, () => {
  let run, root, url, browser, page;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-looks-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-looks-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-looks-film'), 'film');
    const opened = await run.json(['open', root, '--type', TYPE, '--title', 'Looks film', '--json']);
    url = new URL('index.html', opened.url).href;
    const pictureFile = path.join(tmpDir('motion-looks-picture'), 'dot.png');
    fs.writeFileSync(pictureFile, png([194, 86, 43], { width: 64, height: 36 }));
    const uploaded = await run.run(['upload', root, pictureFile]);
    assert.equal(uploaded.code, 0, uploaded.stdout + uploaded.stderr);
    const [ref] = uploaded.stdout.trim().split('\n')[0].split('\t');
    const writes = [
      { op: 'set', path: 'assets/dot.png', data: { ref, mime: 'image/png', w: 64, h: 36 } },
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Looks film', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/first-looks.json', data: { kind: 'json', text: JSON.stringify(LOOKS) } },
      { op: 'set', path: 'modules/first-look-1.txt', data: { kind: 'text', text: LOOK_1 } },
      { op: 'set', path: 'modules/first-look-2.txt', data: { kind: 'text', text: LOOK_2 } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('checks a film that is still at the looks stage', T, async () => {
    const checked = await run.run(['check', root, '--json']);
    assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  });

  it('shows no looks until the preference is on', { ...T, skip: browserSkip }, async () => {
    const plain = await launch();
    try {
      const shown = await plain.load(url, { ready: `document.querySelector('[data-video-transport] button')` });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(await shown.evaluate(looksShown), false);
    } finally {
      await plain.close();
    }
  });

  it('lays the looks over the empty stage, drawing each frame or saying why it can\u2019t', { ...T, skip: browserSkip }, async () => {
    browser = await launch({ initialStorage: { 'open-artifacts.video.flags': JSON.stringify({ firstLooks: true }) } });
    page = await browser.load(url, { ready: `document.querySelector('[data-video-transport] button')` });
    assert.ok(await page.waitFor(looksShown, 30_000), 'the looks show');
    const looks = await page.evaluate(`[...document.querySelectorAll('[data-first-look]')].map((li) => ({
      text: li.querySelector('h3').textContent,
      say: li.querySelector('p').textContent,
      make: [...li.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Make this one'),
    }))`);
    assert.deepEqual(looks, [
      { text: '1 Chalk', say: 'Numbers chalked on a board', make: true },
      { text: '2 Neon', say: 'A sign lights up letter by letter', make: true },
      { text: '3 Paper', say: 'Cut paper layers slide in', make: false },
    ]);
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-first-look="1"] img').length === 5`, 60_000), 'look 1 draws its five frames');
    // The first frame is the film's picture: its middle has the picture's colour (read from a screenshot, as the
    // still comes from the stage's own origin).
    const spot = await page.evaluate(`(async () => {
      const still = document.querySelector('[data-first-look="1"] img');
      still.scrollIntoView({ block: 'center' });
      await still.decode();
      const box = still.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2, wide: innerWidth };
    })()`);
    const shot = readPng(fs.readFileSync(await page.screenshot(path.join(tmpDir('motion-looks-shot'), 'looks.png'))));
    const scale = shot.width / spot.wide;
    const middle = shot.pixel(Math.round(spot.x * scale), Math.round(spot.y * scale));
    assert.ok(middle.every((v, i) => Math.abs(v - [194, 86, 43][i]) <= 8), `the picture shows in the first frame: ${middle}`);
    assert.ok(await page.waitFor(`document.querySelector('[data-first-look="2"]').textContent.includes('Couldn\\u2019t be drawn')`, 60_000), 'a frame that throws says so');
    assert.ok(await page.evaluate(`document.querySelector('[data-first-look="3"]').textContent.includes('Not sketched yet')`));
  });

  it('puts the looks away with Escape pressed in them, and not with the focus outside them', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.activeElement?.blur()`);
    await page.press('Escape');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await page.evaluate(looksShown), true, 'Escape outside the looks leaves them');
    await page.evaluate(`document.querySelector('[data-first-looks] h2').focus()`);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!${looksShown}`, 10_000), 'Escape in the looks closes them');
  });

  it('puts the looks away once the film has a script, and brings them back when "again" is raised', { ...T, skip: browserSkip }, async () => {
    await page.reload();
    assert.ok(await page.waitFor(looksShown, 30_000), 'the looks show again after a reload');
    const wrote = await run.run(['write-db', root, JSON.stringify([{ op: 'set', path: 'film/script', data: { code: 'window.CUT = [];' } }])]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    assert.ok(await page.waitFor(`!${looksShown}`, 30_000), 'the looks go once the film is made');
    const again = await run.run(['write-db', root, JSON.stringify([
      { op: 'set', path: 'modules/first-looks.json', data: { kind: 'json', text: JSON.stringify({ ...LOOKS, again: 1 }) } },
    ])]);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.ok(await page.waitFor(looksShown, 30_000), 'raising "again" shows the looks over the film');
  });
});

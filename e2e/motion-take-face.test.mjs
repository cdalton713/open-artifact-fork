// The face of a voiceover filmed with the camera, and the export's Shape menu, in Chrome with the installed Motion type
// and its recording tools on. The film is the `laid` test film with two filmed voiceover takes added, one in each
// scene, both with a face.
//
//  (a) The take's face has the whole face menu: the four corners, Larger and Smaller, Circle or Square, and hiding it
//      in this scene or in all of them.
//  (b) Moving it to a corner says where it went and moves every take's face; hiding it in this scene takes the face
//      off this take only and leaves a dashed ring, which puts it back when pressed.
//  (c) With the shape menu on, Export's Shape button names the film's own shape and lists the others under "Make it
//      in another shape", each with its ratio; picking Custom moves the focus to the ratio's width.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { clickOn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { enableMotionTools } from './lib/motion.mjs';
import { browserOff, install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const TYPE = 'motion';
const T = { timeout: 120_000 };
const FIXTURE = path.join(repoRoot, 'test-artifacts', 'motion', 'laid');

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const dir = typePath(TYPE);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return `${TYPE} is not in ${dir}`;
  const missing = ['scripts/cli.mjs', 'scripts/editors/motion/index.html'].filter((f) => !fs.existsSync(path.join(dir, f)));
  if (missing.length) return `${TYPE} is not built (npm run build): no ${missing.join(', ')}`;
  return fs.existsSync(path.join(FIXTURE, 'db', 'modules', 'laid.json.json')) ? false : `no test film at ${FIXTURE}`;
}

const FACE = { x: 0.9, y: 0.85, size: 0.3 };
const TAKE = 'voice-k3m9qa.mp4';

const face = `document.querySelector('[data-face-overlay] [data-recording-face-place]')`;
const said = `document.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? ''`;
const menuItems = `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((item) => item.textContent.trim())`;
const menuItem = (name) => `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((item) => item.textContent.trim() === ${JSON.stringify(name)})`;

describe(`${TYPE} take face and export shape`, { skip: skip() }, () => {
  let run, root, url, browser, page;

  const takes = () => {
    const doc = JSON.parse(fs.readFileSync(path.join(root, 'db', 'modules', 'laid.json.json'), 'utf8'));
    return JSON.parse(doc.text).items.filter((item) => item.asset === TAKE);
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-face-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-face-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-face-film'), 'film');
    fs.cpSync(FIXTURE, root, { recursive: true, filter: (from) => !/[\\/](history|_agent)$/.test(from) });
    const db = path.join(root, 'db');
    const clip = JSON.parse(fs.readFileSync(path.join(db, 'assets', 'clip.json'), 'utf8'));
    fs.writeFileSync(path.join(db, 'assets', `${TAKE}.json`), JSON.stringify({ ...clip, w: 320, h: 180 }) + '\n');
    const laidFile = path.join(db, 'modules', 'laid.json.json');
    const laid = JSON.parse(JSON.parse(fs.readFileSync(laidFile, 'utf8')).text);
    laid.items.push(
      { id: 'take1', kind: 'sound', asset: TAKE, scene: 'intro', at: 0, dur: 3, face: FACE },
      { id: 'take2', kind: 'sound', asset: TAKE, scene: 'outro', at: 0, dur: 2, from: 3, face: FACE },
    );
    fs.writeFileSync(laidFile, JSON.stringify({ kind: 'json', text: JSON.stringify(laid) }) + '\n');
    const opened = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', opened.url).href;
    browser = await launch();
    page = await browser.load(url, { ready: `document.querySelector('[data-video-transport] button')` });
    await enableMotionTools(page, { recording: true });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('offers the whole face menu on a filmed voiceover', T, async () => {
    assert.ok(await page.waitFor(`${face}?.getAttribute('aria-label') === 'Move the face'`, 20_000), 'the take shows its face');
    assert.ok(await page.evaluate(`!!document.querySelector('[data-face-overlay] [data-recording-face] button:not([data-recording-face-place])')`), 'the face can be resized');
    await page.evaluate(`${face}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.querySelector('[role="menu"]')`, 5_000), 'Enter opens the face menu');
    assert.deepEqual(await page.evaluate(menuItems), ['Top left', 'Top right', 'Bottom left', 'Bottom right', 'Larger', 'Smaller', 'Circle', 'Square', 'Hide in this scene', 'Hide in all scenes']);
  });

  it('says where the face went, hides it in this scene only, and puts it back from its ring', T, async () => {
    await clickOn(page, menuItem('Top left'), 'Top left');
    assert.ok(await until(async () => /^Moved to \d+% from the left, \d+% from the top$/.test(await page.evaluate(said)), 5_000), await page.evaluate(said));
    // The face sits a little in from the corner, and every take keeps it in the same place.
    const inCorner = (take) => take?.face?.x < 0.1 && take.face.y < 0.1;
    assert.ok(await until(() => takes().every(inCorner), 5_000), JSON.stringify(takes()));

    await page.evaluate(`${face}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(menuItem('Hide in this scene'), 5_000), 'the menu opens again');
    await clickOn(page, menuItem('Hide in this scene'), 'Hide in this scene');
    assert.ok(await page.waitFor(`${face}?.getAttribute('data-recording-face-place') === 'hidden' && ${face}.getAttribute('aria-label') === 'Show face'`, 5_000), 'a dashed ring is left');
    assert.ok(await until(async () => (await page.evaluate(said)) === 'Face hidden', 5_000), await page.evaluate(said));
    assert.ok(await until(() => takes().find((take) => take.id === 'take1')?.face === undefined, 5_000), 'the take has no face');
    assert.ok(inCorner(takes().find((take) => take.id === 'take2')), 'the other scene keeps its face');

    await clickOn(page, face, 'the dashed ring');
    assert.ok(await page.waitFor(`${face}?.getAttribute('aria-label') === 'Move the face'`, 5_000), 'pressing the ring shows the face');
    assert.equal(await page.evaluate(`!!document.querySelector('[role="menu"]')`), false, 'without a menu');
    assert.ok(await until(async () => (await page.evaluate(said)) === 'Face shown', 5_000), await page.evaluate(said));
    assert.ok(await until(() => takes().find((take) => take.id === 'take1')?.face !== undefined, 5_000), 'the take has its face again');
  });

  it('names the film\u2019s shape on Export\u2019s Shape menu and moves to the ratio for Custom', T, async () => {
    await enableMotionTools(page, { recording: true, shapeMenu: true });
    const exportButton = `document.querySelector('button[aria-label="Export"]')`;
    assert.ok(await page.waitFor(`${exportButton} && !${exportButton}.disabled`, 20_000), 'Export is ready');
    await clickOn(page, exportButton, 'Export');
    const shape = `document.querySelector('[role="dialog"] [data-export-shape]')`;
    // Headless Chrome checks what it can encode before the export shows its choices.
    assert.ok(await page.waitFor(shape, 30_000), await page.evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? 'no dialog'`));
    assert.equal(await page.evaluate(`${shape}.getAttribute('aria-label')`), 'Shape: Wide 16:9');
    await clickOn(page, shape, 'Shape');
    assert.ok(await page.waitFor(`document.querySelector('[role="menu"]')`, 5_000), 'the shape menu opens');
    const menu = await page.evaluate(`(() => {
      const menu = document.querySelector('[role="menu"]');
      return {
        items: [...menu.querySelectorAll('[role="menuitemradio"]')].map((item) => [item.textContent.trim(), item.getAttribute('aria-checked')]),
        label: [...menu.querySelectorAll('[role="group"] > :not([role="menuitemradio"]), [role="menu"] > :not([role="menuitemradio"]):not([role="group"]):not([role="separator"])')].map((el) => el.textContent.trim()).filter(Boolean),
        quiet: [...menu.querySelectorAll('[role="menuitemradio"] .text-fg-muted')].map((el) => el.textContent.trim()),
      };
    })()`);
    assert.deepEqual(menu.items, [['Wide 16:9', 'true'], ['Vertical 9:16', 'false'], ['Square 1:1', 'false'], ['Portrait 4:5', 'false'], ['Custom', 'false']]);
    assert.ok(menu.label.includes('Make it in another shape'), JSON.stringify(menu.label));
    assert.deepEqual(menu.quiet, ['16:9', '9:16', '1:1', '4:5']);
    await clickOn(page, menuItem('Custom'), 'Custom');
    assert.ok(await page.waitFor(`document.activeElement?.closest('[data-export-ratio]') && document.activeElement.getAttribute('aria-label') === 'Width part of the ratio'`, 5_000), 'the focus is on the ratio\u2019s width');
    assert.equal(await page.evaluate(`${shape}.getAttribute('aria-label')`), 'Shape: Custom 21:9');
  });
});

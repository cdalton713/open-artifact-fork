import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, useBrowserPool } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

useBrowserPool();

const ready = `document.querySelector('[data-video-transport] button[aria-label="Play"]')`;
const field = `document.querySelector('[data-video-text]')`;
const overlay = `document.querySelector('[data-type-on-picture] textarea')`;
const titleField = `document.querySelector('[data-title-row="flight"] input[type=text]')`;
const picture = `document.querySelector('button[data-picture-word]')`;
const title = `document.querySelector('button[data-title-handle="flight"]')`;
const options = { timeout: 60000 };

describe('editing text through a Motion reload', { skip: browserOff || !findChrome() }, () => {
  let browser, run, page, root;
  function saved(name) {
    const file = path.join(root, 'db/modules', name + '.json.json');
    return fs.existsSync(file) ? JSON.parse(JSON.parse(fs.readFileSync(file, 'utf8')).text) : null;
  }
  async function reload() {
    // A line waiting for the store to acknowledge it can raise the browser's beforeunload prompt.
    const accept = setInterval(() => {
      void page.cdp('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }, 100);
    try {
      assert.ok(await page.reload({ ready }), 'the editor came back');
    } finally {
      clearInterval(accept);
    }
  }
  async function finishTyping() {
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.activeElement.matches('[data-video-play],[data-layer-move],[data-laid-move]')`, 5000));
  }
  async function replace(expression, words) {
    assert.ok(await page.waitFor(expression, 12000), expression);
    await page.evaluate(`(() => {const input = ${expression}; input.focus(); input.select();})()`);
    await page.type(words);
    await page.evaluate(`document.activeElement.setSelectionRange(1, 5, "backward")`);
  }
  async function check(expression, words) {
    assert.ok(await page.waitFor(`document.activeElement === ${expression}`, 8000), 'the edit has focus again');
    assert.deepEqual(await page.evaluate(`(() => { const e = document.activeElement;
      return [e.value, e.selectionStart, e.selectionEnd, e.selectionDirection]; })()`), [words, 1, 5, 'backward']);
  }

  before(async () => {
    const { dir } = install(typePath('motion'), 'motion');
    root = path.join(tmpDir('resume-work'), 'terminal');
    run = cli(dir, {
      HOME: tmpDir('resume-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('resume-state'), OPEN_ARTIFACTS_USER: 'Tester',
    });
    const film = {
      v: 1, stage: 'final', prompt: '2', width: 960, height: 540, fps: 30, background: '#23334a',
      scenes: [{ id: 'gate', name: 'Departure', dur: 12, desc: 'Boarding' }],
    };
    const code = `const board = '<div style="position:absolute;left:80px;top:75px;font-size:34px;color:white">Boarding now</div>';
    kit.scene('gate', {
      init(kit) { kit.stage.append(kit.h(board)); },
      render() {}
    });`;
    const titles = [{ id: 'flight', scene: 'gate', text: 'Flight 208', x: 0.5, y: 0.6, size: 0.07, ink: 'main' }];
    const docs = {
      'film/meta': { v: 1, title: 'Terminal', updatedAt: Date.now() },
      'film/script': { code: `if ('Boarding now' === 'Ground' + 'ed') throw Error('Board unavailable'); window.CUT = kit.scenes();` },
      'modules/scenes.json': { kind: 'json', text: JSON.stringify(film) },
      'modules/hand-titles.json': { kind: 'json', text: JSON.stringify({ v: 1, titles }) },
      'modules/scene-gate.js': { kind: 'js', text: code },
    };
    for (const [name, value] of Object.entries(docs)) {
      const file = path.join(root, 'db', name + '.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    }
    const open = await run.json(['open', root, '--type', 'motion', '--title', 'Terminal', '--json']);
    const flags = { smoothRestart: true, titles: true, layers: true };
    browser = await launch({ initialStorage: { 'open-artifacts.video.flags': JSON.stringify(flags) } });
    page = await browser.load(new URL('index.html', open.url).href, { ready });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('reopens a changed line on the picture with its selection', options, async () => {
    assert.ok(await page.waitFor(picture, 12000));
    await page.evaluate(picture + '.click()');
    await replace(overlay, 'Wait   here');
    await reload();
    await check(overlay, 'Wait   here');
    await finishTyping();
    assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Wait here', 10000));
  });

  it('reopens a hand title separately from a line', options, async () => {
    assert.ok(await page.waitFor(title, 12000));
    await page.evaluate(title + '.click()');
    await replace(overlay, 'Flight 471');
    await reload();
    await check(overlay, 'Flight 471');
    await finishTyping();
    assert.ok(await until(() => saved('hand-titles').titles[0].text === 'Flight 471', 10000));
  });

  it('keeps Properties edits through reload and blur, but cancels on Escape', options, async () => {
    await page.evaluate(`document.querySelector('button[aria-label="Properties"]')?.click()`);
    await replace(field, 'Gate   C');
    await reload();
    await check(field, 'Gate   C');
    await page.evaluate(field + '.blur()');
    assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Gate C', 10000));
    await replace(field, 'Gate D');
    await page.press('Escape');
    assert.ok(await page.waitFor(`${field}?.value === "Gate C" && document.activeElement !== ${field}`, 6000));
    await reload();
    assert.ok(await page.waitFor(`${field}?.value === "Gate C"`, 5000));
    assert.equal(await page.evaluate(overlay + ' !== null'), false);
  });

  it('returns to a title in Properties without starting an edit on the picture', options, async () => {
    await replace(titleField, 'Flight 391');
    await reload();
    await check(titleField, 'Flight 391');
    assert.equal(await page.evaluate(overlay + ' !== null'), false);
    await page.evaluate(titleField + '.blur()');
    assert.ok(await until(() => saved('hand-titles').titles[0].text === 'Flight 391', 10000));
  });

  it('saves the active Properties field when its tab goes into the background', options, async () => {
    await replace(field, 'Gate   F');
    const other = await browser.load('about:blank', { settle: 0 });
    try {
      await other.cdp('Page.bringToFront');
      assert.ok(await page.waitFor('document.hidden', 5000));
      assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Gate F', 10000));
    } finally {
      await page.cdp('Page.bringToFront');
      await other.close();
    }
    await check(field, 'Gate   F');
    await page.evaluate(field + '.blur()');
  });

  it('puts the last playable text back if the new words prevent the film from loading', options, async () => {
    await replace(field, 'Grounded');
    await page.evaluate(field + '.blur()');
    assert.ok(await page.waitFor(`document.body.innerText.includes('play with that text')`, 7000), 'explains the failed edit');
    assert.ok(await page.waitFor(`${field}?.value === 'Gate F'`, 6000), 'the previous line is back');
    assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Gate F', 10000));
  });

  it('resets all the edits together and restores both words and the handwritten title in one undo', options, async () => {
    const reset = `[...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Reset all changes')`;
    assert.ok(await page.waitFor(reset, 5000));
    await page.evaluate(reset + '.click()');
    assert.ok(await until(() => !saved('retyped') && !saved('hand-titles'), 10000));
    assert.ok(await page.waitFor(`${field}?.value === 'Boarding now'`, 6000));
    await page.evaluate(ready + '.focus()');
    await page.press('z', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
    assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Gate F' && saved('hand-titles')?.titles[0]?.text === 'Flight 391', 10000));
  });

  it('keeps a focused transport control independent of text', options, async () => {
    await page.evaluate(ready + '.focus()');
    await reload();
    assert.ok(await page.waitFor(`document.activeElement === ${ready}`, 5000));
    assert.equal(await page.evaluate(overlay + ' !== null'), false);
  });

  it('keeps the last working words even if the original wording no longer loads', options, async () => {
    const script = path.join(root, 'db/film/script.json');
    fs.writeFileSync(script, JSON.stringify({ code: `if ('Boarding now' !== 'Gate ' + 'F') throw Error('Gate closed'); window.CUT = kit.scenes();` }));
    await reload();
    assert.ok(await page.waitFor(`${field}?.value === 'Gate F'`, 6000));
    await replace(field, 'Closed');
    await page.evaluate(field + '.blur()');
    assert.ok(await page.waitFor(`document.body.innerText.includes('play with that text')`, 7000));
    assert.ok(await page.waitFor(`${ready} && ${field}?.value === 'Gate F'`, 7000));
    assert.ok(await until(() => saved('retyped')?.lines[0]?.v === 'Gate F', 10000));
  });

  it('reports the lost write permission and leaves the saved version alone', options, async () => {
    await page.evaluate(`(() => {
      const send = window.fetch;
      window.fetch = (input, options) => {
        if (!String(input).includes('_api/db/write')) return send(input, options);
        window.refusals = (window.refusals ?? 0) + 1;
        return Promise.resolve(Response.json({ code: 'not_writer', message: 'View only.' }, { status: 403 }));
      };
    })()`);
    await replace(titleField, 'Flight 392');
    await page.evaluate(titleField + '.blur()');
    assert.ok(await page.waitFor('window.refusals === 1', 7000));
    assert.ok(await page.waitFor(`document.body.innerText.includes('This page can no longer change the video')`, 5000));
    assert.equal(saved('hand-titles').titles[0].text, 'Flight 391');
    assert.ok(await page.evaluate(`!${titleField} || ${titleField}.disabled`));
  });
});

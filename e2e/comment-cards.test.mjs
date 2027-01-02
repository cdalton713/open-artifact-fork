// The comment cards of every type, as a person works with them: a real daemon (in this process, from source, in a
// temporary home), the built types in the Shell, in Chrome, with real pointer and key events.
//
//  (a) a card's edge is dragged (a deck): the edge follows and the other one stays, no narrower than the card's own
//      width; Escape during the drag puts it back and closes nothing; the comment it becomes, the next one and the page
//      loaded again are as wide; the arrow keys move an edge too, Shift further;
//  (b) the same width in a page's comment box, whose comments the page's frame draws;
//  (c) a card with no pin (its slide was deleted) stands beside All comments: resized, it still does;
//  (d) "Send to" starts as the person left it, in the next comment and on the next visit; untagging one comment is that
//      comment's alone; Enter held down from before posts nothing;
//  (e) All comments with nothing in it says how to comment while comment mode is on;
//  (f) a sheet: a comment on a cell low on the screen shows whole, and stays where it is as it is resized; what
//      "Send to" starts as is each sheet's own;
//  (g) on a phone there are no tabs at the edges for the pins out of view;
//  (h) a trackpad pinch over an open comment or All comments never zooms the browser's page: the canvas, slide, sheet or
//      doc under the pointer zooms, a list that stands beside it leaves it alone, and a scroll still scrolls the comments;
//  (i) nor does one over any other part of an editor with a zoom of its own (its panels, its menus, a film's picture),
//      while a slide show, a touch screen and a person who chose so still have the browser's.
//
// OA_E2E_SHOTS=<folder> keeps pictures of each step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { freePort } from './lib/docs-rig.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const shot = screenshots();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('slides') || skipFor('sheets') || skipFor('whiteboard');
  if (missing) return missing;
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/frame-host/client/comments.js'];
  return built.every(f => fs.existsSync(path.join(repoRoot, f))) ? false : 'the Shell or the frame host is not built (npm run build)';
}

/** What is drawn in the artifact's page, its comment layers' shadow roots included, that fits. */
const deep = selector => `(() => {
  const found = [];
  const look = root => {
    found.push(...root.querySelectorAll(${JSON.stringify(selector)}));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) look(el.shadowRoot);
  };
  if (window !== top) look(document);
  return found.filter(el => el.getClientRects().length);
})()`;
const CARD = '[data-comment-card]';
const PANEL = '[data-comments-panel]';
const FIELD = `${CARD} textarea`;
const SEND = `${CARD} [role=checkbox]`;
const BUTTON = '[data-comments-button] button[aria-pressed]';
const edgeOf = side => `[data-card-edge=${side}]`;
const near = (actual, expected, what, slack = 1) => assert.ok(Math.abs(actual - expected) <= slack, `${what}: ${actual}, not ${expected}`);

describe('comment cards', { skip: skip() }, () => {
  const ctx = {};
  let page;

  /** What `expression` is in the first frame that knows it. */
  const framed = async expression => (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null);
  const shows = (selector, ms = 8000) => page.waitFor(`${deep(selector)}.length > 0`, ms);
  const gone = (selector, ms = 8000) => until(async () => !(await framed(`${deep(selector)}.length || null`)), ms);
  /** The box of what `selector` finds first (or the one with `words`) in the artifact's page, on the window. */
  const box = async (selector, words = '') => {
    const at = await framed(`(() => {
      const r = ${deep(selector)}.find(el => el.textContent.includes(${JSON.stringify(words)}))?.getBoundingClientRect();
      return r ? [r.left, r.top, r.width, r.height] : null;
    })()`);
    if (!at) return null;
    const [x, y] = await page.evaluate(`(() => { const r = document.querySelector('iframe[name="open-artifacts-shell"]').getBoundingClientRect(); return [r.x, r.y]; })()`);
    const [left, top, width, height] = at;
    return { left: left + x, top: top + y, width, height, right: left + x + width, bottom: top + y + height };
  };
  /** The same once it holds still. */
  const settled = async (selector, words) => {
    let at = null;
    const still = async () => {
      const was = at;
      at = await box(selector, words);
      return at && was && ['left', 'top', 'width', 'height'].every(side => at[side] === was[side]);
    };
    assert.ok(await until(still, 8000, 80), `not there, or not still: ${selector} ${words ?? ''}`);
    return at;
  };
  const middle = at => [at.left + at.width / 2, at.top + at.height / 2];
  const press = async (selector, words) => page.click(...middle(await settled(selector, words)));
  const typing = () => page.waitFor(`(() => { let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return window !== top && document.hasFocus() && !!el?.matches('textarea'); })()`, 5000);
  const mouse = (type, [x, y], buttons) => page.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  /** Takes an edge of the open card and moves it by each of `steps` in turn, from where it was; `then` runs before it is let go. */
  const dragEdge = async (side, steps, then = async () => {}) => {
    const [x, y] = middle(await settled(edgeOf(side)));
    await page.hover(x, y);
    await mouse('mousePressed', [x, y], 1);
    let from = 0;
    for (const to of steps) {
      for (let n = 1; n <= 6; n++) await mouse('mouseMoved', [x + from + ((to - from) * n) / 6, y + 3], 1);
      from = to;
    }
    await sleep(60);
    await then();
    await mouse('mouseReleased', [x + from, y + 3], 0);
  };
  /** Whether "Send to" is ticked, given a moment to be `expected`. */
  const ticked = async expected => {
    const now = () => framed(`(box => (box ? box.getAttribute('aria-checked') === 'true' : null))(${deep(SEND)}[0])`);
    await until(async () => (await now()) === expected, 3000);
    return now();
  };

  const open = async (id, ready, options = {}) => {
    page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: `!!document.querySelector('${BUTTON}:not([disabled])')`, timeout: 40000, ignore: [/favicon\.ico/, /fonts\.g/], ...options });
    assert.ok(await shows(ready, 20000), `the artifact does not show ${ready}`);
    await sleep(300);
  };
  const commentMode = async (on = true) => {
    await page.evaluate(`document.querySelector('${BUTTON}').click()`);
    assert.ok(await page.waitFor(`document.querySelector('${BUTTON}').getAttribute('aria-pressed') === '${on}'`, 5000), `comment mode did not turn ${on ? 'on' : 'off'}`);
    await sleep(500);
  };
  /** Begins a comment on what `selector` finds, as a person does in comment mode. */
  const begin = async (selector, words) => {
    await press(selector, words);
    assert.ok(await typing(), 'the composer does not have the keyboard');
  };
  const post = async (id, words) => {
    await page.type(words);
    await page.press('Enter');
    assert.ok(await until(() => threads(id).some(t => t.messages[0].text === words), 10000), `not posted: ${words}`);
    assert.ok(await page.waitFor(`${deep(CARD)}.some(el => el.textContent.includes(${JSON.stringify(words)}))`, 8000), `no card for ${words}`);
  };
  const closeCard = async () => {
    await press(`${CARD} button[aria-label=Close]`);
    assert.ok(await gone(CARD), 'the card stayed open');
  };
  const showAll = async (list = PANEL) => {
    await page.evaluate(`document.querySelector('button[aria-label="More comment options"]').click()`);
    assert.ok(await page.waitFor(`(el => el ? (el.click(), true) : false)([...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments')))`, 5000), 'no Show all comments');
    return settled(list);
  };

  before(async () => {
    const tmp = tmpDir('comment-cards');
    ctx.home = path.join(tmp, 'home');
    ctx.work = path.join(tmp, 'work');
    for (const dir of [ctx.home, ctx.work]) fs.mkdirSync(dir, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS']) delete process.env[name];
    const port = await freePort();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(port),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null });
    // An app with a session, so that there is an agent to send a comment to.
    ctx.app = await createHarness({ harness: 'ada-app', agentName: 'Ada', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, profile: { title: 'Ada App' }, wake: () => 'delivered' });
    await ctx.app.ready();
    await ctx.app.attach({ session: 'ada-1', workspace: ctx.work, title: 'The chat', status: 'idle' });
  });

  // The browser keeps the width and the choice: each case starts with one that has kept nothing.
  const fresh = async (options = {}) => {
    ctx.browser = await launch({ width: 1600, height: 900, ...options });
  };

  after(async () => {
    ctx.app?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  afterEach(async t => {
    if (page?.problems.length && t.passed === false) console.error(`the page said: ${page.problems.join('\n').slice(0, 1500)}`);
    if (page && shot.dir && t.passed === false) await shot(page, `fail-${t.name.slice(0, 40).replace(/\W+/g, '-')}.png`);
    await page?.close();
    page = undefined;
    await ctx.browser?.close();
    ctx.browser = undefined;
  });

  let made = 0;
  const call = async args => {
    const result = await ctx.app.call('Artifact', args, { session: 'ada-1', workspace: ctx.work });
    assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
    return result;
  };
  const idIn = said => /art_[0-9a-z]+/.exec(JSON.stringify(said))?.[0] ?? assert.fail(JSON.stringify(said));
  const adopt = async (type, write) => {
    const folder = path.join(ctx.work, `${type}-${++made}`);
    fs.mkdirSync(folder, { recursive: true });
    write(folder);
    return idIn(await call({ action: 'adopt', folder, type_url: `open-artifacts://type/${type}`, title: `${type} ${made}` }));
  };
  const rootOf = id => ctx.daemon.store.require(id).root;
  const threads = id => {
    try {
      return JSON.parse(fs.readFileSync(path.join(rootOf(id), 'comments.json'), 'utf8')).threads;
    } catch {
      return [];
    }
  };

  const SLIDES = { cover: 'The ferry leaves at nine', plan: 'Two boats a day' };
  const deckFile = order => JSON.stringify({ v: 4, createdOnFiles: { v: 1, at: '2026-12-01T00:00:00Z' }, lists: 'css', title: 'Ferry', cover: 'cover', order, sections: {}, faces: {}, designSystems: [], attachments: {} });
  const deck = () => adopt('slides', folder => {
    fs.mkdirSync(path.join(folder, 'project', 'slides'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'project', 'deck.json'), deckFile(Object.keys(SLIDES)));
    for (const [name, words] of Object.entries(SLIDES)) {
      fs.writeFileSync(path.join(folder, 'project', 'slides', `${name}.html`), `<section id="${name}" style="background:#fff"><h1 style="position:absolute;left:200px;top:200px;width:500px;font-size:80px;color:#111">${words}</h1><p style="position:absolute;left:200px;top:700px;width:500px;font-size:48px;color:#333">From the north shore</p></section>`);
    }
  });
  const STAGE = '[data-open-artifacts-mode="edit"]';
  const site = () => adopt('page', folder => {
    fs.writeFileSync(path.join(folder, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Ferry</title><body style="margin:80px;font:24px sans-serif"><h1 style="width:400px">The ferry leaves at nine</h1><p>The last boat back is at six.</p></body>');
  });

  it('a deck: an edge dragged makes every card as wide, now and on the next visit; Escape puts it back', T, async () => {
    await fresh();
    const id = await deck();
    await open(id, `${STAGE} h1`);
    await commentMode();
    await begin(`${STAGE} h1`);
    const first = await settled(CARD);
    near(first.width, 330, 'a card nobody resized');
    await page.type('Which ferry?');

    // The right edge follows the pointer, and stops at the card's own width.
    let during;
    await dragEdge('right', [-200, 123], async () => {
      during = await box(CARD);
      await shot(page, 'deck-1-dragging.png');
    });
    near(during.width, 453, 'the card while its edge is dragged');
    const wide = await settled(CARD);
    near(wide.width, 453, 'the card after the drag');
    near(wide.left, first.left, 'its left edge');
    near(wide.top, first.top, 'its top edge');
    assert.ok(await typing(), 'the drag took the keyboard from the comment');
    await dragEdge('right', [-300], async () => near((await box(CARD)).width, 330, 'the card pulled past its own width'));
    await dragEdge('right', [123]);
    near((await settled(CARD)).width, 453, 'the card pulled out again');

    // The edge says what it is for.
    await page.hover(...middle(await settled(FIELD)));
    await page.hover(...middle(await settled(edgeOf('right'))));
    assert.ok(await page.waitFor(`${deep('div')}.some(el => el.textContent === 'Drag to resize')`, 3000), 'the edge has no tooltip');
    await shot(page, 'deck-2-tooltip.png');

    // Escape in the drag, with the keyboard in the comment.
    await dragEdge('right', [80], async () => {
      near((await box(CARD)).width, 533, 'the card before Escape');
      await page.press('Escape');
      assert.ok(await until(async () => Math.abs((await box(CARD)).width - 453) <= 1, 2000), 'Escape did not put the card back');
    });
    near((await settled(CARD)).width, 453, 'the card once the button is up');
    assert.equal(await framed(`${deep(FIELD)}[0]?.value`), 'Which ferry?', 'Escape closed the comment');
    // And with the keyboard on the page around the comments, where the editor hears the key first.
    await framed(`(() => { const field = ${deep(FIELD)}[0]; if (!field) return null; field.blur(); return true; })()`);
    await dragEdge('left', [-60], async () => {
      near((await box(CARD)).width, 513, 'the card before the second Escape');
      await page.press('Escape');
      assert.ok(await until(async () => Math.abs((await box(CARD)).width - 453) <= 1, 2000), 'Escape on the page did not put the card back');
    });
    assert.equal(await framed(`${deep(FIELD)}[0]?.value`), 'Which ferry?', 'Escape on the page closed the comment');
    assert.equal(await page.evaluate(`document.querySelector('${BUTTON}').getAttribute('aria-pressed')`), 'true', 'Escape on the page ended comment mode');

    // The comment it becomes, and another one.
    await press(FIELD);
    await page.press('Enter');
    assert.ok(await until(() => threads(id).length === 1, 10000), 'not posted');
    assert.ok(await shows(`${CARD} textarea[aria-label="Reply"]`), 'the comment did not open');
    near((await settled(CARD)).width, 453, 'the posted comment');
    await shot(page, 'deck-3-posted.png');
    await closeCard();
    await begin(`${STAGE} p`);
    near((await settled(CARD)).width, 453, 'the next comment');

    // The arrow keys move the edge that has the keyboard.
    await framed(`(() => { const edge = ${deep(edgeOf('right'))}[0]; if (!edge) return null; edge.focus(); return true; })()`);
    await page.press('ArrowLeft');
    near((await settled(CARD)).width, 437, 'ArrowLeft on the right edge');
    await page.press('ArrowRight', { shift: true });
    near((await settled(CARD)).width, 501, 'Shift and ArrowRight on the right edge');
    assert.deepEqual(await framed(`(edge => edge ? ['role', 'aria-label', 'aria-valuenow', 'aria-valuemin'].map(name => edge.getAttribute(name)) : null)(${deep(edgeOf('right'))}[0])`), ['separator', 'Resize comment box', '501', '330']);
    await shot(page, 'deck-4-keys.png');

    // The next visit, and another deck.
    await page.close();
    await open(id, `${STAGE} h1`);
    await commentMode();
    await begin(`${STAGE} p`);
    near((await settled(CARD)).width, 501, 'the card on the next visit');
    assert.deepEqual(page.problems, []);
  });

  it('a page: its comments are resized too', T, async () => {
    await fresh();
    const id = await site();
    await open(id, 'h1');
    await commentMode();
    await begin('h1');
    const first = await settled(CARD);
    near(first.width, 330, 'a card nobody resized');
    await dragEdge('right', [90]);
    near((await settled(CARD)).width, 420, 'the card after the drag');
    await shot(page, 'page-1-resized.png');
    await post(id, 'Which ferry?');
    near((await settled(CARD)).width, 420, 'the posted comment');
    await dragEdge('right', [-40], async () => {
      await page.press('Escape');
    });
    near((await settled(CARD)).width, 420, 'the card after Escape');
    assert.deepEqual(page.problems, []);
  });

  it('a deck: a comment whose slide is gone keeps beside All comments as it is resized', T, async () => {
    await fresh();
    const id = await deck();
    await open(id, `${STAGE} h1`);
    await commentMode();
    await begin(`${STAGE} h1`);
    await dragEdge('right', [60]);
    await post(id, 'Do we still sail?');
    await closeCard();
    const deckJson = path.join(rootOf(id), 'project', 'deck.json');
    fs.writeFileSync(deckJson, deckFile(['plan']));
    fs.rmSync(path.join(rootOf(id), 'project', 'slides', 'cover.html'));
    assert.ok(await page.waitFor(`${deep(`${STAGE} h1`)}.some(el => el.textContent.includes('Two boats'))`, 15000), 'the deck did not go to the other slide');
    const panel = await showAll();
    await press(`${PANEL} article`, 'Do we still sail?');
    const card = await settled(CARD);
    near(card.width, 390, 'the card beside the list');
    assert.ok(card.right <= panel.left, `the card lies on the list: ${card.right}, ${panel.left}`);
    await shot(page, 'gone-1-beside-list.png');
    await dragEdge('left', [-100]);
    const wide = await settled(CARD);
    near(wide.width, 490, 'the card after its left edge was dragged');
    near(wide.right, card.right, 'its right edge');
    await dragEdge('right', [-70]);
    near((await settled(CARD)).left, wide.left, 'its left edge after the right one was dragged');
    // Opened again it is back at the list, as wide as it was left.
    await closeCard();
    await press(`${PANEL} article`, 'Do we still sail?');
    const again = await settled(CARD);
    near(again.width, 420, 'the card opened again');
    near(again.right, card.right, 'its place opened again');
    await shot(page, 'gone-2-again.png');
    assert.deepEqual(page.problems, []);
  });

  it('a deck: "Send to" starts as it was left, and Enter held from before posts nothing', T, async () => {
    await fresh();
    const id = await deck();
    await open(id, `${STAGE} h1`);
    await commentMode();
    await begin(`${STAGE} h1`);
    assert.equal(await ticked(false), false, 'a first comment goes to the agent by itself');
    await press(SEND);
    assert.equal(await ticked(true), true);
    await press(FIELD);
    await post(id, 'Which ferry?');
    await closeCard();
    await begin(`${STAGE} p`);
    assert.equal(await ticked(true), true, 'the next comment does not start as the last');
    await shot(page, 'send-1-remembered.png');
    // Backspace in the empty comment takes the agent out of this one alone.
    await page.press('Backspace');
    assert.equal(await ticked(false), false, 'Backspace did not untag the agent');
    await page.type('Not for you');
    // The key that is still down posts nothing; pressed anew it does.
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat: true });
    await sleep(600);
    assert.equal(await framed(`${deep(FIELD)}[0]?.value`), 'Not for you', 'Enter held down changed the comment');
    assert.equal(threads(id).length, 1, 'Enter held down posted the comment');
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await page.press('Enter');
    assert.ok(await until(() => threads(id).length === 2, 10000), 'not posted');

    await page.close();
    const other = await deck();
    await open(other, `${STAGE} h1`);
    await commentMode();
    await begin(`${STAGE} h1`);
    assert.equal(await ticked(true), true, 'the choice was not kept for the next visit');
    await press(SEND);
    await press(FIELD);
    await post(other, 'Only a note');
    await closeCard();
    await begin(`${STAGE} p`);
    assert.equal(await ticked(false), false, 'cleared, it starts ticked again');
    assert.deepEqual(page.problems, []);
  });

  it('a deck: All comments with nothing in it says how to comment while comment mode is on', T, async () => {
    await fresh();
    await open(await deck(), `${STAGE} h1`);
    await showAll();
    const said = () => framed(`${deep(PANEL)}[0]?.textContent`);
    const HOW = 'Add a comment on the whole artifact, or click the spot you want to comment on.';
    assert.ok(!(await said()).includes(HOW), await said());
    await commentMode();
    assert.ok(await page.waitFor(`${deep(PANEL)}[0]?.textContent.includes(${JSON.stringify(HOW)})`, 4000), await said());
    await shot(page, 'empty-1-mode.png');
    await commentMode(false);
    assert.ok(await until(async () => !(await said()).includes(HOW), 4000), 'the words stayed after comment mode');
    assert.deepEqual(page.problems, []);
  });

  it('a sheet: a comment low on the screen shows whole and stays as it is resized; the "Send to" choice is its own', T, async () => {
    await fresh();
    const sheet = async () => {
      const id = idIn(await call({ action: 'publish', type_url: 'open-artifacts://type/sheets', title: `Sheet ${++made}`, open: 'never' }));
      const rows = [['Quarter', 'Revenue'], ['Q1', 100], ['Q2', 120]];
      await call({ action: 'call', url: `open-artifacts://artifact/${id}`, name: 'update', args: { payload: { kind: 'applyEdits', base: 1, edits: [{ kind: 'writeCells', sheet: 'Sheet1', topLeft: 'A1', rows }] } } });
      return id;
    };
    const cell = '[role=gridcell]';
    const at = async (column, row) => {
      const across = await settled(`[role=rowheader][aria-rowindextext="${row}"]`), down = await settled(`[role=columnheader][aria-colindextext="${column}"]`);
      return [down.left + down.width / 2, across.top + across.height / 2];
    };
    /** The last row whose cells are all on the screen. */
    const lastRow = () => framed(`(() => {
      const rows = ${deep('[role=rowheader][aria-rowindextext]')}.map(el => [Number(el.getAttribute('aria-rowindextext')), el.getBoundingClientRect().bottom]).filter(([, bottom]) => bottom < innerHeight - 60);
      return rows.length ? Math.max(...rows.map(([row]) => row)) : null;
    })()`);
    const on = async (column, row) => {
      await page.click(...await at(column, row));
      assert.ok(await typing(), `no comment on ${column}${row}`);
    };
    const first = await sheet();
    await open(first, cell);
    await commentMode();
    const low = await lastRow();
    await on('B', low);
    const card = await settled(CARD);
    const frame = await page.evaluate(`document.querySelector('iframe[name="open-artifacts-shell"]').getBoundingClientRect().bottom`);
    assert.ok(card.bottom <= frame - 7, `the card runs off the screen: ${card.bottom}, ${frame}`);
    assert.equal(await framed(`(() => { const body = ${deep(CARD)}[0]?.querySelector('textarea'); return body ? body.scrollHeight <= body.clientHeight + 1 : null; })()`), true, 'the comment field is cut');
    await shot(page, 'sheet-1-low.png');
    await dragEdge('right', [110]);
    const wide = await settled(CARD);
    near(wide.width, card.width + 110, 'the card after the drag');
    near(wide.left, card.left, 'its left edge');
    near(wide.top, card.top, 'its top');
    await shot(page, 'sheet-2-resized.png');
    assert.equal(await ticked(false), false);
    await press(SEND);
    await press(FIELD);
    await post(first, 'Which quarter?');
    // The posted comment's card is taller than the room under its cell: it slides up rather than being cut there.
    const posted = await settled(CARD);
    near(posted.width, wide.width, 'the posted comment');
    const cut = await framed(`(card => card ? [card, ...card.querySelectorAll('*')].filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).map(el => [el.scrollHeight, el.clientHeight]) : null)(${deep(CARD)}[0])`);
    assert.deepEqual({ cut, inside: posted.bottom <= frame - 7 }, { cut: [], inside: true }, `the posted comment's card does not show whole: ${JSON.stringify({ posted, frame })}`);
    await shot(page, 'sheet-3-posted.png');
    await closeCard();
    await on('D', 5);
    assert.equal(await ticked(true), true, 'the next comment does not start as the last');
    await page.close();

    await open(await sheet(), cell);
    await commentMode();
    await on('D', 5);
    assert.equal(await ticked(false), false, 'another sheet starts as this one was left');
    near((await settled(CARD)).width, wide.width, 'the width in another sheet');
    assert.deepEqual(page.problems, []);
  });

  it('a whiteboard: the pins out of view have a tab at the edge, except on a phone', T, async () => {
    const id = await adopt('whiteboard', folder => {
      const write = (name, value) => {
        fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
        fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
      };
      const at = '2026-12-01T10:00:00.000Z';
      const far = [['near', 0], ['far', 9000]];
      write('db/board/meta.json', { v: 1, title: 'Boats', order: far.map(([name]) => name) });
      for (const [name, x] of far) write(`db/elements/${name}.json`, { type: 'note', x, y: 0, w: 200, h: 160, color: 'yellow', text: name, tilt: 0 });
      write('comments.json', { version: 1, next: 3, threads: far.map(([name], n) => ({
        id: `c_${name}`, n: n + 1, anchor: `#wb-${name} > wx50005000:nth-of-type(1)`, label: name, status: 'open', createdAt: at, updatedAt: at,
        messages: [{ id: `m_${name}`, author: { kind: 'user', name: 'Ana' }, text: `About ${name}`, at }],
      })) });
    });
    const zoomIn = async () => {
      // Closer, on a spot without a note, so that both are out of view.
      await framed(`(el => el ? (el.focus?.(), true) : null)(${deep('.wb-surface')}[0])`);
      for (let n = 0; n < 12; n++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 430, deltaX: 0, deltaY: -240, modifiers: 2 });
      await sleep(400);
    };
    const tabs = () => framed(`${deep('.wb-surface')}.length ? [${deep('[data-comment-pin]')}.length, ${deep('[data-comment-edge-pile]')}.length] : null`);
    await fresh();
    await open(id, '.wb-surface');
    await zoomIn();
    const [pins, atEdges] = await tabs();
    assert.ok(atEdges > 0, 'no tab at the edge for a pin out of view');
    await shot(page, 'phone-1-computer.png');
    await page.close();
    await ctx.browser.close();
    // The whole browser says it is one: the artifact's page is another site's frame, which a tab's own answer misses.
    await fresh({ args: ['--user-agent=Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'] });
    await open(id, '.wb-surface');
    await zoomIn();
    assert.deepEqual(await tabs(), [pins, 0]);
    await shot(page, 'phone-2-phone.png');
    assert.deepEqual(page.problems, []);
  });

  // Trackpad pinches over the comments (2026-12-31): the whole page zoomed, controls and all, and the canvas did not. The
  // comments keep every wheel inside their shadow root (Docs draws its own), so no editor saw the pinch and no one took it.
  const PINCHED = {
    design: { sample: 'design/sections', at: [0.4, 0.45], list: 'zooms' },
    whiteboard: { sample: 'whiteboard/elements', at: [0.4, 0.45], list: 'zooms', leave: ['open-artifacts-whiteboard-page-zoom', '1'] },
    slides: { sample: 'slides/ferry', at: [0.4, 0.4], list: 'stays' },
    sheets: { sample: 'sheets/sales', at: [0.4, 0.45], list: 'zooms', leave: ['sheets-zoom-left-to-page', 'true'] },
    docs: { sample: 'docs/review', list: 'stays', leave: ['open-artifacts.docs.zoom-keys-left', '1'] },
    motion: { sample: 'motion/bakery', at: [0.4, 0.4], card: 'stays', list: 'stays' },
  };
  const COMMENTS = `${PANEL}, [data-comments-list]`;
  /** How big the editor says it draws what it shows, on its zoom button (whole percents) or on the doc's text. */
  const zoomed = async () => {
    const read = () => framed(`(() => {
      if (window === top) return null;
      const own = document.querySelector('[data-doc-zoom]')?.style.zoom;
      if (own) return Number(own);
      const said = [...document.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') ?? '') + ' ' + b.textContent).find(t => (/zoom/i.test(t) && /\\d%/.test(t)) || /^ ?\\d+%$/.test(t));
      if (said) return Number(/(\\d+)%/.exec(said)[1]) / 100;
      // A film's picture does not zoom, but its timeline below does.
      return parseFloat(document.querySelector('[data-timeline-rows]')?.style.width) / 100 || null;
    })()`);
    let at = null;
    assert.ok(await until(async () => {
      const was = at;
      at = await read();
      return at !== null && at === was;
    }, 8000, 120), 'the zoom does not settle');
    return at;
  };
  // Site isolation off: Chrome's made gesture goes to the tab's own process alone, never to a frame of another site.
  const oneProcess = () => fresh({ args: ['--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process'] });
  /** Presses at a share of the artifact's frame. */
  const pressAt = async ([across, down]) => {
    const [x, y, width, height] = await page.evaluate(`(() => { const r = document.querySelector('iframe[name="open-artifacts-shell"]').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
    await page.click(x + width * across, y + height * down);
  };
  /** Pinches out by a fifth over what `selector` finds, with Chrome's own trackpad gesture: one nobody takes zooms the
   * page. `expected`: how much bigger the browser's page and what the editor shows are after it. */
  const pinch = async (selector, expected, what, size = zoomed) => {
    const before = await size();
    const [x, y] = middle(await settled(selector));
    await page.cdp('Input.synthesizePinchGesture', { x, y, scaleFactor: 1.2, gestureSourceType: 'mouse' });
    // The editor draws the gesture's last steps after it has ended, so a zoom at rest for a moment may still be on its way.
    if (expected.by === 1) await new Promise(done => setTimeout(done, 400));
    else await until(async () => Math.abs(await size() / before - expected.by) <= 0.03 || null, 4000);
    near(await page.evaluate('visualViewport.scale'), expected.page, `the browser's page, ${what}`, 0.005);
    near(await size() / before, expected.by, `the editor's zoom, ${what}`, 0.03);
  };
  /** The same as Safari tells it, in gesture events; whether every one was taken. */
  const safari = selector => framed(`(() => {
    const el = ${deep(selector)}[0];
    if (!el) return null;
    const r = el.getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    return [['gesturestart', 1], ['gesturechange', 0.9], ['gestureend', 0.9]].every(([type, scale]) => {
      const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
      Object.defineProperties(event, { scale: { value: scale }, clientX: { value: at.clientX }, clientY: { value: at.clientY } });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
  })()`);
  for (const [type, { sample, at, card = 'zooms', list, leave }] of Object.entries(PINCHED)) {
    it(`${type}: a trackpad pinch over a comment or All comments leaves the browser's page alone`, { ...T, skip: skipFor(type) }, async () => {
      await oneProcess();
      const when = '2026-12-01T10:00:00.000Z';
      const id = await adopt(type, folder => {
        fs.cpSync(path.join(repoRoot, 'test-artifacts', sample), folder, { recursive: true });
        // Enough comments for All comments to scroll.
        if (type === 'whiteboard') fs.writeFileSync(path.join(folder, 'comments.json'), JSON.stringify({ version: 1, next: 31, threads: Array.from({ length: 30 }, (_, n) => ({
          id: `c_${n}`, n: n + 1, anchor: `#wb-gone${n} > wx50005000:nth-of-type(1)`, label: 'note', status: 'open', createdAt: when, updatedAt: when,
          messages: [{ id: `m_${n}`, author: { kind: 'user', name: 'Ana' }, text: `Note ${n}`, at: when }],
        })) }));
      });
      await open(id, type === 'docs' ? '.doc-text p' : 'button');
      await zoomed();
      if (at) {
        await commentMode();
        await pressAt(at);
      } else {
        const line = await settled('.doc-text p');
        await page.clickTimes(line.left + 40, line.top + line.height / 2, 2);
        await page.press('m', { alt: true, ...(process.platform === 'darwin' ? { meta: true } : { ctrl: true }) });
      }
      assert.ok(await shows(CARD), 'no comment box');
      await pinch(CARD, { page: 1, by: card === 'zooms' ? 1.2 : 1 }, 'over the comment');
      await shot(page, `pinch-${type}-card.png`);
      assert.equal(await safari(CARD), true, "Safari's pinch over the comment went to the page");

      await page.close();
      await open(id, type === 'docs' ? '.doc-text p' : 'button');
      await showAll(COMMENTS);
      await pinch(COMMENTS, { page: 1, by: list === 'zooms' ? 1.2 : 1 }, 'over All comments');
      await shot(page, `pinch-${type}-list.png`);
      assert.equal(await safari(COMMENTS), true, "Safari's pinch over All comments went to the page");
      if (type === 'whiteboard') {
        const before = await zoomed();
        const [x, y] = middle(await settled(PANEL));
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 240 });
        assert.ok(await until(() => framed(`(panel => panel ? [panel, ...panel.querySelectorAll('*')].some(el => el.scrollTop > 100) || null : null)(${deep(PANEL)}[0])`), 3000), 'an ordinary scroll no longer scrolls All comments');
        near(await zoomed(), before, 'the zoom after an ordinary scroll', 0.001);
      }
      assert.deepEqual(page.problems, []);

      // "Zoom shortcuts enlarge everything": the person gave pinches to the browser, over the comments too.
      if (!leave) return;
      await framed(`window === top ? null : (localStorage.setItem(...${JSON.stringify(leave)}), true)`);
      await page.close();
      await open(id, type === 'docs' ? '.doc-text p' : 'button');
      await showAll(COMMENTS);
      await pinch(COMMENTS, { page: 1.2, by: 1 }, 'with pinches left to the browser');
    });
  }

  // Over the slides' thumbnails, a film's picture, the panels and the menus (2026-12-31): no view was under the pinch, so the
  // browser enlarged the whole page.
  const BESIDE = {
    slides: [['the thumbnails', '[data-thumb-box]'], ['Properties', '[data-open-artifacts-properties]', 'Properties'], ['a menu', '[role=menu]', 'View']],
    motion: [['the picture', '[data-video-player-area]'], ['the play controls', '[data-video-transport]'], ['a menu', '[role=menu]', 'More']],
    design: [['Properties', '[data-properties-panel]', 'Show the properties panel'], ['a menu', '[role=menu]', 'Play an artboard']],
    whiteboard: [['a menu', '[role=menu]', 'Zoom']],
    docs: [['the tabs', '[data-tabs-mode] button'], ['a menu', '[role=menu]', 'Insert']],
    sheets: [['a menu', '[role=menu]', 'Zoom']],
  };
  const pressNamed = async name => assert.ok(await until(() => framed(`(el => el ? (el.focus(), el.click(), true) : null)(window === top ? null : ${deep('button:not(:disabled)')}.find(el => (el.getAttribute('aria-label') ?? el.textContent).split(/, | (?=\\d)/).some(part => part.trim() === ${JSON.stringify(name)})))`), 8000), `no ${name} button`);
  for (const [type, places] of Object.entries(BESIDE)) {
    it(`${type}: a trackpad pinch over ${places.map(([name]) => name).join(', ')} leaves the browser's page alone`, { ...T, skip: skipFor(type) }, async () => {
      await oneProcess();
      const id = await adopt(type, folder => fs.cpSync(path.join(repoRoot, 'test-artifacts', PINCHED[type].sample), folder, { recursive: true }));
      await open(id, type === 'docs' ? '.doc-text p' : 'button');
      // Every place is tried, so that one failure names them all.
      const failed = [];
      for (const [name, selector, opener] of places) {
        await zoomed();
        if (opener && !(await framed(`${deep(selector)}.length || null`))) await pressNamed(opener);
        assert.ok(await shows(selector), `${name} does not show`);
        let wrong = null;
        try {
          await pinch(selector, { page: 1, by: 1 }, `over ${name}`);
          assert.equal(await safari(selector), true, `Safari's pinch over ${name} went to the page`);
        } catch (error) {
          wrong = error.message;
        }
        await shot(page, `pinch-${type}-${name.replace(/\W+/g, '-')}.png`);
        if (wrong) {
          failed.push(wrong);
          await page.cdp('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
        }
        if (selector === '[role=menu]') await page.press('Escape');
      }
      assert.deepEqual(failed, []);
      assert.deepEqual(page.problems, []);

      const { leave } = PINCHED[type];
      if (!leave) return;
      await framed(`window === top ? null : (localStorage.setItem(...${JSON.stringify(leave)}), true)`);
      await page.close();
      await open(id, type === 'docs' ? '.doc-text p' : 'button');
      const [name, selector, opener] = places[0];
      if (opener) await pressNamed(opener);
      await pinch(selector, { page: 1.2, by: 1 }, `over ${name}, with pinches left to the browser`);
    });
  }

  it('slides: a slide show and a touch screen keep the browser\'s pinch', { ...T, skip: skipFor('slides') }, async () => {
    await oneProcess();
    const id = await adopt('slides', folder => fs.cpSync(path.join(repoRoot, 'test-artifacts/slides/ferry'), folder, { recursive: true }));
    await open(id, '[data-thumb-box]');
    assert.equal(await safari('[data-thumb-box]'), true, 'the editor');
    await pressNamed('Present');
    const show = '[data-open-artifacts-mode="present"]';
    assert.ok(await shows(show), 'the show did not start');
    await sleep(500);
    const [x, y] = middle(await settled(show));
    await page.cdp('Input.synthesizePinchGesture', { x, y, scaleFactor: 1.2, gestureSourceType: 'mouse' });
    near(await page.evaluate('visualViewport.scale'), 1.2, "the browser's page, over a show", 0.005);
    await page.close();

    await open(id, '[data-thumb-box]');
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    assert.ok(await until(() => framed(`window !== top && matchMedia('(pointer: coarse)').matches || null`), 5000), 'the pointer is not coarse');
    assert.equal(await safari('[data-thumb-box]'), false, 'two fingers on a touch screen');
  });

  it('design: a pinch over a comment on an artboard shown alone zooms that artboard, and nothing once it fills the window', { ...T, skip: skipFor('design') }, async () => {
    await oneProcess();
    const id = await adopt('design', folder => fs.cpSync(path.join(repoRoot, 'test-artifacts/design/sections'), folder, { recursive: true }));
    await open(id, '[aria-label="Play an artboard"]');
    await press('[aria-label="Play an artboard"]');
    await press('[role^=menuitem], [role=option]', 'Opal Lake');
    assert.ok(await shows('[data-comment-view] iframe'), 'the artboard does not show alone');
    const width = async () => (await settled('[data-comment-view] iframe')).width;
    const choose = async name => framed(`(el => el ? (el.click(), true) : null)(${deep('button, [role=radio]')}.find(el => (el.getAttribute('aria-label') ?? el.textContent).trim() === ${JSON.stringify(name)}))`);
    assert.ok(await choose('Fit'), 'no Fit');
    await commentMode();
    await pressAt([0.5, 0.5]);
    assert.ok(await shows(CARD), 'no comment box');
    await pinch(CARD, { page: 1, by: 1.2 }, 'over a comment on one artboard', width);
    await shot(page, 'pinch-design-alone.png');
    assert.ok(await choose('Fill'), 'no Fill');
    await pinch(CARD, { page: 1, by: 1 }, 'over a comment on a filled artboard', width);
    await shot(page, 'pinch-design-filled.png');
    assert.deepEqual(page.problems, []);
  });
});

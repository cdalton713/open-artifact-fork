// End-to-end test of where a comment lands on a page and what its pin follows, in Chrome, with the real mouse and keys:
// presses that make no click, areas and selected words, the keyboard, a page the agent rewrites, a page that shows one
// slide or one screen at a time, and Alt held with the comment mode off.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { openCommentedPage } from './lib/commented-page.mjs';
import { browserOff, removeTmp, repoRoot } from './lib/target.mjs';

const T = { timeout: 60000 };
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
const page = (body, style = '', script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>Test page</title><style>*{box-sizing:border-box}body{margin:0;font:16px/24px system-ui,sans-serif}${style}</style></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
const near = (actual, expected, slack, what) => assert.ok(Math.abs(actual - expected) <= slack, `${what}: ${actual} is not within ${slack} of ${expected}`);

describe('comment pins on a page', { skip }, () => {
  /** @type {Awaited<ReturnType<typeof openCommentedPage>>} */
  let rig;
  before(async () => {
    rig = await openCommentedPage('page-pins');
  });
  after(async () => {
    await rig?.close();
    removeTmp();
  });

  it('comments on a disabled button, and on what is gone before the button is let go: neither makes a click', T, async () => {
    await rig.write(page('<button id="off" disabled style="margin:40px;width:200px;height:60px">Not yet</button><div id="list"><p id="going" style="margin:40px;height:60px">Going</p></div>', '', "document.getElementById('going').addEventListener('mousedown', () => {}, true); addEventListener('pointerdown', (ev) => { if (ev.target.id === 'going') ev.target.remove(); });"));
    await rig.setComments(true);
    await rig.click([140, 70]);
    const thread = await rig.post('Enable this');
    assert.equal(thread.location.target.id, 'off');
    await rig.closeCard();
    const going = await rig.boxOf('#going');
    await rig.click([going.x + 20, going.y + 20]);
    assert.ok(await rig.until(rig.hasComposer), 'no composer where the removed element was');
    await rig.page.press('Escape');
  });

  const TABLE = page(`<table id="t"><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody>${['Pots', 'Seeds', 'Tools', 'Soil'].map(n => `<tr><td>${n}</td><td>5</td></tr>`).join('')}</tbody></table>`, 'table{margin:40px;width:600px;border-collapse:collapse}td,th{height:50px;text-align:left}');

  it('comments on an area: its element, what of it is marked in words, and its box', T, async () => {
    await rig.write(TABLE);
    await rig.setComments(true);
    // From the empty end of the first body row to the end of the second.
    await rig.dragTo([630, 95], [45, 185]);
    assert.equal(await rig.inPage("document.querySelector('[data-comment-area]').style.display"), 'block', 'the box is not drawn');
    await rig.mouse('mouseReleased', [45, 185], 0);
    const thread = await rig.post('Merge these rows');
    assert.match(thread.detail, /^Marked area: only body row 1 to 2 of 4$/);
    assert.match(thread.label, / · \d elements?$/);
    const [x, y, w, h] = thread.location.target.bounds;
    near(x, 45, 2, 'x');
    near(y, 95, 2, 'y');
    near(w, 585, 2, 'w');
    near(h, 90, 2, 'h');
    // The area shows for as long as its comment is open.
    assert.equal(await rig.inPage("document.querySelector('[data-comment-area]').style.display"), 'block');
    await rig.closeCard();
    assert.ok(await rig.until(() => rig.inPage("document.querySelector('[data-comment-area]').style.display === 'none'")), 'the area stayed on the page');
  });

  it('finds the element of an area that stands out of a page shorter than the window', T, async () => {
    await rig.write(page('<div id="card"><i></i></div>', 'html,body{height:200px}#card{position:absolute;left:100px;top:60px;width:500px;height:480px;background:#eef}'));
    await rig.setComments(true);
    await rig.dragTo([140, 260], [400, 480]);
    await rig.mouse('mouseReleased', [400, 480], 0);
    assert.equal((await rig.post('Too tall')).location.target.id, 'card');
    await rig.closeCard();
  });

  it('keeps a drag whose release never came: committed out of the window, dropped in it, and going on when the button is still down', T, async () => {
    await rig.write(TABLE);
    await rig.setComments(true);
    await rig.dragTo([630, 95], [300, 150]);
    await rig.mouse('mouseMoved', [290, 150], 0);
    await rig.sleep(80);
    await rig.mouse('mouseMoved', [200, 180], 1);
    await rig.sleep(300);
    assert.equal(await rig.inPage("document.querySelector('[data-comment-area]').style.display"), 'block', 'the drag did not go on');
    await rig.mouse('mouseMoved', [200, 180], 0);
    assert.ok(await rig.until(() => rig.inPage("document.querySelector('[data-comment-area]').style.display === 'none'")), 'the box stayed');
    assert.equal(await rig.hasComposer(), false, 'a box left in the window was committed');
    await rig.mouse('mouseReleased', [200, 180], 0);
    await rig.dragTo([630, 95], [45, 185]);
    // The pointer's last word is a point out of the window with the button up.
    await rig.inPage("(dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, buttons: 0, clientX: -20, clientY: 185, bubbles: true })), 1)");
    assert.ok(await rig.until(rig.hasComposer), 'the box drawn out of the window was dropped');
    await rig.mouse('mouseReleased', [45, 185], 0);
    await rig.page.press('Escape');
  });

  it('quotes selected words for the agent, and says which of the equal ones they are', T, async () => {
    await rig.write(page('<p id="p" style="margin:40px;width:600px">The plan is late. The plan needs an owner, and the plan needs a date.</p>'));
    await rig.setComments(true);
    const [from, to] = await rig.inPage("(() => { const t = document.getElementById('p').firstChild; const r = document.createRange(); const at = t.data.indexOf('plan', 10); r.setStart(t, at); r.setEnd(t, at + 4); const b = r.getBoundingClientRect(); return [[b.left + 1, b.top + b.height / 2], [b.right - 1, b.top + b.height / 2]]; })()");
    await rig.dragTo(from, to);
    await rig.mouse('mouseReleased', to, 0);
    const thread = await rig.post('Which plan?');
    assert.equal(thread.detail, 'Selected text: plan\n(place 2 of 3 with these words in this element)');
    assert.equal(await rig.inPage("[...CSS.highlights.get('open-artifacts-comment')][0].toString()"), 'plan');
    await rig.closeCard();
  });

  it('quotes a long list by the beginning of each item, after the words before it', T, async () => {
    const rows = ['Clay pots', 'Seeds', 'Hand tools', 'Potting soil', 'Garden gloves'].map((n, i) => `<tr><td>${n} for the garden shop, with a description that goes on for quite a while</td><td>${i + 1}2.50</td></tr>`).join('');
    await rig.write(page(`<table id="t"><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody>${rows}</tbody></table>`, 'table{margin:20px;width:760px}td,th{text-align:left}'));
    await rig.setComments(true);
    const [from, to] = await rig.inPage("(() => { const at = (node, start, end) => { const r = document.createRange(); r.setStart(node, start); r.setEnd(node, end); return r.getBoundingClientRect(); }; const first = document.querySelector('th').firstChild; const last = [...document.querySelectorAll('td')].at(-1).firstChild; const a = at(first, 0, 1); const b = at(last, last.length - 1, last.length); return [[a.left + 1, a.top + a.height / 2], [b.right - 1, b.top + b.height / 2]]; })()");
    await rig.dragTo(from, to);
    await rig.mouse('mouseReleased', to, 0);
    const { detail } = await rig.post('Sort by price');
    assert.match(detail, /^Selected text: Item Price… Clay pots [^…]*…12\.50… Seeds [^…]*…22\.50… Hand tools [^…]*…32\.50… Potting soil [^…]*…42\.50… Garden gloves [^…]*…52\.50… \[5 items selected\] … .*52\.50$/);
    assert.ok(detail.length <= 'Selected text: '.length + 400, `${detail.length} characters`);
    await rig.closeCard();
  });

  it('comments with Enter on an element the page made reachable, unless the page answers the key itself', T, async () => {
    await rig.write(page('<div id="plain" tabindex="0" style="margin:40px;height:60px">A card</div><div id="own" tabindex="0" style="margin:40px;height:60px">Opens</div>', '', "document.getElementById('own').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.currentTarget.textContent = 'Opened'; });"));
    await rig.setComments(true);
    await rig.inPage("(focus(), document.getElementById('plain').focus(), 1)");
    await rig.page.press('Enter');
    assert.equal((await rig.post('From the keys')).location.target.id, 'plain');
    await rig.closeCard();
    // Nothing is being written now, so a comment could open.
    assert.ok(await rig.until(async () => !(await rig.hasComposer())), 'the composer stayed open');
    await rig.sleep(500);
    await rig.inPage("(focus(), document.getElementById('own').focus(), 1)");
    await rig.page.press('Enter');
    await rig.sleep(1000);
    assert.equal(await rig.inPage("document.getElementById('own').textContent"), 'Opened');
    assert.equal(await rig.hasComposer(), false, 'the page answered Enter, and a comment opened as well');
  });

  it('follows its words when the agent puts another section before them', T, async () => {
    const section = (title, text) => `<section style="height:120px"><h2>${title}</h2><p>${text}</p></section>`;
    const hours = section('Opening hours', 'Monday to Saturday, from nine in the morning to six in the evening.');
    await rig.write(page(`<main>${hours}${section('Where we are', 'Behind the old station, two minutes from the river.')}</main>`));
    await rig.setComments(true);
    const box = await rig.boxOf('section p');
    await rig.click([box.x + 60, box.y + 10]);
    const { n } = await rig.post('Sundays too?');
    await rig.closeCard();
    await rig.write(page(`<main>${section('Spring sale', 'Everything in the garden shop is twenty percent off until the end of May.')}${hours}</main>`));
    await rig.setComments(true);
    const pinTop = () => rig.inShell(`(() => { const out = []; const walk = r => { for (const el of r.querySelectorAll('*')) { if (el.matches('[data-comment-pin]') && el.textContent.replace(/\\D+/g, '') === '${n}') out.push(el.getBoundingClientRect().bottom); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return out[0]; })()`);
    const moved = await rig.boxOf('section:nth-of-type(2) p');
    assert.ok(await rig.until(async () => Math.abs((await pinTop() ?? -999) - moved.y) < 40), `the pin is at ${await pinTop()}, its words at ${moved.y}`);
  });

  it('hides the pin of what does not show, and turns the page’s own slideshow to it', T, async () => {
    const DECK = page(`<div id="deck">${[1, 2, 3, 4].map(n => `<div class="slide"><h2>Slide number ${n}</h2></div>`).join('')}</div>`, 'html,body{height:100%;overflow:hidden}#deck{position:relative;height:100%}.slide{position:absolute;inset:0;padding:60px;visibility:hidden}.slide.open{visibility:visible}', "let at = 0; const slides = [...document.querySelectorAll('.slide')]; const show = (n) => { at = Math.max(0, Math.min(slides.length - 1, n)); slides.forEach((s, i) => s.classList.toggle('open', i === at)); }; addEventListener('keydown', (ev) => { if (ev.key === 'ArrowRight') show(at + 1); if (ev.key === 'ArrowLeft') show(at - 1); }); show(0); window.show = show;");
    await rig.write(DECK);
    await rig.inPage('(show(3), 1)');
    await rig.setComments(true);
    const box = await rig.boxOf('.slide.open h2');
    await rig.click([box.x + 40, box.y + 10]);
    const { id, n } = await rig.post('End on a question');
    await rig.closeCard();
    assert.ok((await rig.pins()).includes(String(n)));
    await rig.inPage('(show(0), 1)');
    assert.ok(await rig.until(async () => !(await rig.pins()).includes(String(n))), 'the pin of a slide that is not open still shows');
    // The person picks the comment from the list: the inner shell asks the page to bring it into view.
    await rig.inShell(`(document.querySelector('#stage iframe').contentWindow.postMessage({ __open_artifacts_comments: true, op: 'reveal', id: ${JSON.stringify(id)} }, '*'), 1)`);
    assert.ok(await rig.until(() => rig.inPage("document.querySelector('.slide.open h2').textContent === 'Slide number 4'"), 10000), 'the slideshow did not turn');
    assert.ok(await rig.until(async () => (await rig.pins()).includes(String(n))), 'the pin did not come back');
  });

  it('turns a slideshow with the goTo of the element that holds the slides', T, async () => {
    // It answers no key, so only goTo can turn it.
    await rig.write(page(`<div id="deck">${[1, 2, 3].map(n => `<div class="slide"><h2>Part ${n}</h2></div>`).join('')}</div>`, 'html,body{height:100%;overflow:hidden}#deck{position:relative;height:100%}.slide{position:absolute;inset:0;padding:60px;visibility:hidden}.slide.open{visibility:visible}', "const deck = document.getElementById('deck'); deck.goTo = (n) => [...deck.children].forEach((s, i) => s.classList.toggle('open', i === n)); deck.goTo(2);"));
    await rig.setComments(true);
    const box = await rig.boxOf('.slide.open h2');
    await rig.click([box.x + 20, box.y + 10]);
    const { id } = await rig.post('Shorter');
    await rig.closeCard();
    await rig.inPage("(document.getElementById('deck').goTo(0), 1)");
    await rig.inShell(`(document.querySelector('#stage iframe').contentWindow.postMessage({ __open_artifacts_comments: true, op: 'reveal', id: ${JSON.stringify(id)} }, '*'), 1)`);
    assert.ok(await rig.until(() => rig.inPage("document.querySelector('.slide.open h2').textContent === 'Part 3'")), 'goTo was not used');
  });

  it('hides the pin of what is behind an open dialog', T, async () => {
    await rig.write(page('<p id="behind" style="margin:40px">Two rooms are left for the last week of June.</p><dialog id="d"><p>Book now?</p></dialog>'));
    await rig.setComments(true);
    const box = await rig.boxOf('#behind');
    await rig.click([box.x + 60, box.y + 10]);
    const { n } = await rig.post('Which rooms?');
    await rig.closeCard();
    assert.ok((await rig.pins()).includes(String(n)));
    await rig.inPage("(document.getElementById('d').showModal(), 1)");
    assert.ok(await rig.until(async () => !(await rig.pins()).includes(String(n))), 'the pin shows over the dialog');
    await rig.inPage("(document.getElementById('d').close(), 1)");
    assert.ok(await rig.until(async () => (await rig.pins()).includes(String(n))), 'the pin did not come back');
  });

  it('keeps the comment of words that change by themselves only where the page says they do', T, async () => {
    const texts = ['Home leads by three points with nine minutes left to play.', 'After extra time nobody has scored again and the match is drawn.'];
    const clocks = `<p id="told" data-comment-live style="margin:40px">${texts[0]}</p><p id="untold" style="margin:40px">${texts[0].replace('Home', 'The visiting side')}</p>`;
    await rig.write(page(clocks));
    await rig.setComments(true);
    const made = {};
    for (const id of ['told', 'untold']) {
      const box = await rig.boxOf(`#${id}`);
      await rig.click([box.x + 60, box.y + 10]);
      made[id] = String((await rig.post(`On ${id}`)).n);
      await rig.closeCard();
      await rig.sleep(300);
    }
    await rig.inPage(`(document.querySelectorAll('p').forEach((p) => (p.textContent = ${JSON.stringify(texts[1])} + p.id)), 1)`);
    assert.ok(await rig.until(async () => !(await rig.pins()).includes(made.untold)), 'a pin stayed on other words');
    assert.ok((await rig.pins()).includes(made.told), 'the live words lost their comment');
  });

  it('gives the focus back to what the keyboard commented on', T, async () => {
    await rig.write(page('<div id="card" tabindex="0" style="margin:40px;height:60px">A card</div>'));
    await rig.setComments(true);
    await rig.inPage("(focus(), document.getElementById('card').focus(), 1)");
    await rig.page.press('Enter');
    await rig.post('By key');
    // The page loses the element's focus while the person writes, as when it redraws.
    await rig.inPage('(document.activeElement.blur(), 1)');
    await rig.closeCard();
    await rig.inPage('(focus(), 1)');
    assert.ok(await rig.until(() => rig.inPage("document.activeElement.id === 'card'")), `the focus is on ${await rig.inPage('document.activeElement.tagName')}`);
  });

  it('has a page that holds the pointer let go of it to comment, and take it back after', T, async () => {
    await rig.write(page('<div id="game" style="height:400px;background:#ddd" onclick="this.requestPointerLock()">Click to play</div>'));
    await rig.setComments(false);
    await rig.click([300, 200]);
    assert.ok(await rig.until(() => rig.inPage("document.pointerLockElement?.id === 'game'")), 'the game did not get the pointer');
    await rig.setComments(true);
    assert.ok(await rig.until(() => rig.inPage('document.pointerLockElement === null')), 'the page kept the pointer');
    await rig.inPage("(document.getElementById('game').requestPointerLock = function () { this.dataset.asked = 1; return Promise.resolve(); }, 1)");
    await rig.inPage('(focus(), 1)');
    // The mode ends from the page's side of the tab, so that the page has the focus.
    await rig.inShell(`(document.querySelector('#stage iframe').contentWindow.postMessage({ __open_artifacts_comments: true, op: 'mode', on: false }, '*'), 1)`);
    assert.ok(await rig.until(() => rig.inPage("document.getElementById('game').dataset.asked === '1'")), 'the pointer was not asked back');
    await rig.setComments(false);
  });

  it('keeps a comment on the page itself to the screen it was made on', T, async () => {
    const APP = page('<nav><a href="#home">Home</a><a href="#orders">Orders</a><a href="#stock">Stock</a></nav><h1></h1>', 'html,body{height:100%}nav a{margin:12px}', "const draw = () => { const name = location.hash.slice(1) || 'home'; document.querySelector('h1').textContent = name; document.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.hash === '#' + name)); }; addEventListener('hashchange', draw); draw();");
    await rig.write(APP);
    await rig.inPage("(location.hash = 'orders', 1)");
    await rig.setComments(true);
    await rig.click([600, 500]);
    const { n } = await rig.post('Too empty');
    await rig.closeCard();
    assert.ok((await rig.pins()).includes(String(n)));
    await rig.inPage("(location.hash = 'stock', 1)");
    assert.ok(await rig.until(async () => !(await rig.pins()).includes(String(n))), 'the pin shows on another screen');
    await rig.inPage("(location.hash = 'orders', 1)");
    assert.ok(await rig.until(async () => (await rig.pins()).includes(String(n))), 'the pin did not come back with its screen');
  });

  it('comments while Alt is held, with the comment mode off, and goes back to the page after', T, async () => {
    await rig.write(page('<button id="b" style="margin:40px;width:200px;height:60px" onclick="this.dataset.clicked = 1">Buy</button>'));
    await rig.setComments(false);
    const alt = type => rig.page.cdp('Input.dispatchKeyEvent', { type, key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: type === 'keyUp' ? 0 : 1 });
    await rig.click([900, 600]);
    await rig.mouse('mouseMoved', [120, 70], 0);
    await alt('rawKeyDown');
    assert.ok(await rig.until(() => rig.inPage("getComputedStyle(document.documentElement).cursor.includes('svg')")), 'Alt did not start commenting');
    await rig.mouse('mousePressed', [120, 70], 1, 1);
    await rig.mouse('mouseReleased', [120, 70], 0, 1);
    await alt('keyUp');
    assert.equal((await rig.post('Bigger')).location.target.id, 'b');
    assert.equal(await rig.inPage("document.getElementById('b').dataset.clicked"), undefined, 'the page got the click too');
    await rig.closeCard();
    assert.ok(await rig.until(async () => !(await rig.commenting())), 'comment mode stayed on');
  });

  it('leaves Alt to a page that keeps the key', T, async () => {
    await rig.write(page('<button id="b" style="margin:40px;width:200px;height:60px" onclick="this.dataset.clicked = 1">Buy</button>').replace('<html>', '<html data-comment-alt="off">'));
    await rig.setComments(false);
    await rig.click([900, 600]);
    await rig.mouse('mouseMoved', [120, 70], 0);
    await rig.page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
    await rig.mouse('mousePressed', [120, 70], 1, 1);
    await rig.mouse('mouseReleased', [120, 70], 0, 1);
    await rig.page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 });
    assert.equal(await rig.inPage("document.getElementById('b').dataset.clicked"), '1', 'the page did not get the click');
    assert.equal(await rig.hasComposer(), false);
  });

  it('keeps the area drawn with Alt on the page, where the page moves it, after Alt is let go', T, async () => {
    await rig.write(TABLE);
    await rig.setComments(false);
    const alt = type => rig.page.cdp('Input.dispatchKeyEvent', { type, key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: type === 'keyUp' ? 0 : 1 });
    await rig.click([900, 600]);
    await rig.mouse('mouseMoved', [630, 95], 0);
    await alt('rawKeyDown');
    await rig.dragTo([630, 95], [45, 185], 1);
    await rig.mouse('mouseReleased', [45, 185], 0, 1);
    await alt('keyUp');
    assert.ok(await rig.until(rig.hasComposer), 'Alt did not open the composer');
    const shown = "document.querySelector('[data-comment-area]').style.display === 'block'";
    await rig.sleep(300);
    assert.ok(await rig.inPage(shown), 'the area went away with Alt');
    const before = await rig.boxOf('[data-comment-area]');
    await rig.inPage("document.getElementById('t').style.marginTop = '140px', 1");
    assert.ok(await rig.until(async () => Math.abs((await rig.boxOf('[data-comment-area]')).y - before.y - 100) < 2), 'the area did not follow the page');
    await rig.page.press('Escape');
    assert.ok(await rig.until(() => rig.inPage(`!(${shown})`)), 'the area stayed after the composer closed');
  });

  it('comments on the words over a canvas that fills the window', T, async () => {
    await rig.write(page('<canvas id="scene"></canvas><div id="words"><h1>Night trains</h1></div>', 'html,body{height:100%;overflow:hidden}#scene,#words{position:absolute;inset:0;width:100%;height:100%}#words{pointer-events:none;padding:60px}'));
    await rig.setComments(true);
    await rig.click([500, 400]);
    assert.equal((await rig.post('Lovely')).location.target.id, 'words');
    await rig.closeCard();
  });
});

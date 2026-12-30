// End-to-end test of the stickers that look at the pointer, in Chrome: the built Whiteboard type, with the emoji art
// answered by the test (no network).
//
// The eyes of a smiley go after the pointer and back when it leaves the board; a sticker turned upside down looks at
// the same place; a star, which has no eyes, and art whose eyes are not where they were stay as drawn. Nothing about it
// is saved. With reduced motion the eyes stay as drawn. A sticker dragged out of the picker looks around too.
//
// Stickers drawn from marks look as well: an icon with eyes (a smile), a drawn face with two dark dots, and a bead
// face, whose eyes go a peg at a time; an icon without eyes (a heart) has none to move.
//
// OA_E2E_SHOTS=<folder> saves gaze-left.png, gaze-right.png, gaze-still.png, gaze-placed.png and gaze-pictures.png.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { clickOn, settledMiddleOf } from './lib/editor.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { openWhiteboard } from './lib/whiteboard.mjs';

const shot = screenshots();
const query = css => `document.querySelector(${JSON.stringify(css)})`;
const sticker = (glyph, x, more = {}) => ({ type: 'sticker', glyph, x, y: 0, w: 160, h: 160, ...more });

// A face as Noto draws the smiley: the eyes are shapes of their own over a whole face.
const face = (...eyes) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="56" fill="#fde030"/>${eyes.join('')}<path d="M40 80h48v10h-48Z" fill="#422b0d"/></svg>`;
const eye = cx => `<ellipse cx="${cx}" cy="51.5" rx="8" ry="9.4" fill="#422b0d"/>`;
const ART = {
  '1f642': face(eye(44.8), eye(83.2)),
  // The sad face's eyes have moved since.
  '1f641': face(eye(30), eye(98)),
};
const answerArt = `(() => {
  const art = ${JSON.stringify(ART)};
  const real = window.fetch;
  window.askedArt = [];
  window.fetch = (input, init) => {
    const name = /notoemoji\\/latest\\/([0-9a-f_]+)\\/emoji\\.svg$/.exec(String(input?.url ?? input))?.[1];
    if (name === undefined) return real(input, init);
    window.askedArt.push(name);
    return Promise.resolve(art[name] ? new Response(art[name], { headers: { 'Content-Type': 'image/svg+xml' } }) : new Response('', { status: 404 }));
  };
})()`;

/** How far the eyes of `id` are from where they are drawn, in percent of its art ([0, 0] as drawn, null without eyes to move). */
const eyes = id => `(node => node && [...(node.style.transform || 'translate(0%, 0%)').matchAll(/(-?[\\d.]+)%/g)].map(m => Number(m[1])))(${query(`#wb-${id} .wb-sticker-eyes`)})`;

describe('whiteboard stickers that look at the pointer', { skip: skipFor('whiteboard') || browserOff || !findChrome() }, () => {
  let run, browser;
  before(async () => {
    run = cli(install(typePath('whiteboard')).dir, { HOME: tmpDir('gaze-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('gaze-state') });
    browser = await launch({ width: 1240, height: 840 });
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  const open = (t, items, options = {}) => openWhiteboard(browser, run, t, items, '#wb-smile', { beforeLoad: answerArt, ...options });
  /** The box of an element of the board on the tab. */
  const boxOf = (page, id) => page.evaluate(`(r => ({ x: r.x, y: r.y, w: r.width, h: r.height }))(${query('#wb-' + id)}.getBoundingClientRect())`);

  it('move their eyes after it, and back when it leaves', async t => {
    const items = { smile: sticker('🙂', 0), over: sticker('🙂', 240, { turn: 180 }), star: sticker('⭐', 480), moved: sticker('🙁', 720) };
    const { page, item } = await open(t, items);
    assert.ok(await page.waitFor(`${eyes('smile')} !== null && ${eyes('over')} !== null`, 5000), 'the eyes are taken apart');
    assert.deepEqual(await page.evaluate(eyes('smile')), [0, 0]);

    const { x, y, w, h } = await boxOf(page, 'smile');
    const level = y + h * 0.42;
    await page.hover(x - 60, level);
    assert.ok(await page.waitFor(`${eyes('smile')}[0] < -2`, 3000), 'it looks left');
    assert.ok(await page.waitFor(`${eyes('over')}[0] > 2`, 3000), 'one upside down looks to its own right, which is left');
    await shot(page, 'gaze-left.png');

    const last = await boxOf(page, 'moved');
    await page.hover(last.x + last.w / 2, last.y + last.h + 60);
    assert.ok(await page.waitFor(`${eyes('smile')}[0] > 2 && ${eyes('smile')}[1] > 0`, 3000), 'it looks right and down');
    assert.ok(await page.waitFor(`${eyes('over')}[0] < -2 && ${eyes('over')}[1] < 0`, 3000));
    await shot(page, 'gaze-right.png');

    // The face shows without its eyes under them, whole again only as the two together.
    assert.match(await page.evaluate(`${query('#wb-smile .wb-sticker-noto img')}.src`), /^blob:/);
    assert.equal(await page.evaluate(`getComputedStyle(${query('#wb-smile .wb-sticker-eyes img:last-child')}).visibility`), 'hidden');

    assert.equal(await page.evaluate(eyes('star')), null);
    assert.equal(await page.evaluate(eyes('moved')), null, 'art that has changed stays as it is');
    assert.deepEqual(await page.evaluate('[...new Set(window.askedArt)].sort()'), ['1f641', '1f642']);
    assert.equal(await page.evaluate(`window.askedArt.filter(name => name === '1f642').length`), 1, 'the art is asked for once');

    await page.evaluate(`${query('.wb-surface')}.dispatchEvent(new PointerEvent('pointerleave'))`);
    assert.ok(await page.waitFor(`JSON.stringify(${eyes('smile')}) === '[0,0]'`, 3000), 'the eyes go back');
    for (const id of Object.keys(items)) assert.deepEqual(item(id), items[id], `${id} was saved`);
    assert.deepEqual(page.problems, []);
  });

  it('stay as drawn for a viewer who asked for less motion', async t => {
    const reduce = `(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = media => /prefers-reduced-motion/.test(media) ? Object.assign(new EventTarget(), { matches: /reduce/.test(media), media, onchange: null, addListener() {}, removeListener() {} }) : real(media);
    })();`;
    const { page } = await open(t, { smile: sticker('🙂', 0) }, { beforeLoad: reduce + answerArt });
    const { x, y } = await boxOf(page, 'smile');
    await page.hover(x - 40, y);
    await new Promise(done => setTimeout(done, 500));
    assert.equal(await page.evaluate(eyes('smile')), null);
    assert.deepEqual(await page.evaluate('window.askedArt'), []);
    await shot(page, 'gaze-still.png');
  });

  it('look around once dragged out of the picker', async t => {
    const { page } = await open(t, { smile: sticker('🙂', 0) });
    const { x, y, w, h } = await boxOf(page, 'smile');
    await clickOn(page, query('[aria-label="Board tools"] button[aria-label="Stickers"]'));
    const search = query('[aria-label="Search stickers"]');
    assert.ok(await page.waitFor(search));
    await clickOn(page, search);
    await page.type('🙂');
    const cell = query('button[data-sticker-drag][aria-label*="miley"], button[data-sticker-drag][aria-label*="🙂"]');
    assert.ok(await page.waitFor(cell, 4000), 'the picker finds the smiley');
    const from = await settledMiddleOf(page, cell);
    await page.dragMouse([from.x, from.y], [x + w * 2, y + h / 2], { steps: 12 });
    const placed = `[...document.querySelectorAll('.wb-sticker')].find(node => node.id !== 'wb-smile')`;
    assert.ok(await page.waitFor(`${placed}?.querySelector('.wb-sticker-eyes')`, 5000), 'the placed sticker has eyes to move');
    const its = await page.evaluate(`${placed}.id.slice(3)`);
    await page.hover(x + w / 2, y + h + 80);
    assert.ok(await page.waitFor(`${eyes(its)}[0] < -2`, 3000), 'it looks back at the pointer');
    // The peel lays down on the sticker while it looks, and leaves nothing behind on it.
    const laid = `!document.querySelector('.wb-flyer, .wb-peel, [data-wb-peel]') && (art => art.style.clipPath === '' && art.style.transform === '')(${placed}.querySelector('.wb-sticker-gaze'))`;
    assert.ok(await page.waitFor(laid, 5000), 'the peel is over');
    assert.ok(await page.evaluate(`${eyes(its)}[0] < -2`), 'and it still looks at the pointer');
    await shot(page, 'gaze-placed.png');
    assert.deepEqual(page.problems, []);
  });

  it('move the eyes of an icon, of a drawn face and of a bead face', async t => {
    const dot = (x, y) => `M${x - 3} ${y} A3 3 0 1 0 ${x + 3} ${y} A3 3 0 1 0 ${x - 3} ${y} Z`;
    const rows = ['................', '....kkkkkkkk....', '...kooooooook...', '...kooooooook...', '...kokooookok...', '...kooooooook...', '...kooooooook...', '...kookkkkook...', '...kooooooook...', '....kkkkkkkk....'];
    const items = {
      smile: sticker('🙂', 0),
      icon: sticker('🙂', 240, { art: 'icon-smile' }),
      drawn: sticker('🙂', 480, { title: 'Face', strokes: ['M10 50 A40 40 0 1 0 90 50 A40 40 0 1 0 10 50 Z', dot(36, 42), dot(64, 42), 'M34 62 Q50 76 66 62'], fills: 'fKK-', hue: 'ochre' }),
      beads: sticker('🙂', 720, { title: 'Bead face', grid: [...rows, ...Array.from({ length: 6 }, () => '................')].join('') }),
      heart: sticker('❤️', 960, { art: 'icon-heart' }),
    };
    const { page, item } = await open(t, items);
    /** How far the eyes of `id` are from where they are drawn, in units of its picture's box (null without eyes to move). */
    const moved = id => `(node => node && [...(node.style.transform || 'translate(0px, 0px)').matchAll(/(-?[\\d.]+)px/g)].map(m => Number(m[1])))(${query(`#wb-${id} .wb-picture-eyes`)})`;
    assert.ok(await page.waitFor(`${moved('icon')} !== null && ${moved('drawn')} !== null && ${moved('beads')} !== null`, 5000), 'the three have eyes to move');
    assert.equal(await page.evaluate(moved('heart')), null, 'a heart has none');
    assert.equal(await page.evaluate(`${query('#wb-icon .wb-picture-eyes')}.querySelectorAll('path').length`), 2, 'the two dots of the smile');

    const first = await boxOf(page, 'smile');
    const last = await boxOf(page, 'heart');
    await page.hover(first.x - 60, first.y + first.h * 0.45);
    assert.ok(await page.waitFor(`${moved('icon')}[0] < -2 && ${moved('drawn')}[0] < -2`, 3000), 'the icon and the drawn face look left');
    const peg = 90 / 16;
    assert.ok(await page.waitFor(`Math.abs(${moved('beads')}[0] + ${peg}) < 0.01`, 3000), `the bead eyes are one peg to the left (${await page.evaluate(`JSON.stringify(${moved('beads')})`)})`);
    await page.hover(last.x + last.w + 60, last.y + last.h + 200);
    assert.ok(await page.waitFor(`${moved('icon')}[0] > 2 && ${moved('icon')}[1] > 0 && ${moved('drawn')}[0] > 2`, 3000), 'they look right and down');
    assert.ok(await page.waitFor(`Math.abs(${moved('beads')}[0] - ${peg}) < 0.01`, 3000), 'the bead eyes are one peg to the right');
    await shot(page, 'gaze-pictures.png');

    await page.evaluate(`${query('.wb-surface')}.dispatchEvent(new PointerEvent('pointerleave'))`);
    assert.ok(await page.waitFor(`[${moved('icon')}, ${moved('drawn')}, ${moved('beads')}].every(at => at[0] === 0 && at[1] === 0)`, 3000), 'the eyes go back');
    for (const id of Object.keys(items)) assert.deepEqual(item(id), items[id], `${id} was saved`);
    assert.deepEqual(page.problems, []);
  });
});

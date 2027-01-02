// Artifacts shown in a doc, in the Open Artifacts Shell with the real keyboard and mouse: a paragraph with one link whose
// address says `live` shows the artifact under the link; the button beside the link switches it; its edges size it; the
// text around it is edited and read as before; what leaves the doc has the link only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { chromeSkip, focusTaken } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const MOD = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const built = ['docs', 'slides'].every(type => fs.existsSync(path.join(typePath(type), 'scripts/editors', type, 'index.html')));
const lines = count => Array.from({ length: count }, (_, at) => `Line ${at} of the text around it.`).join('\n\n');

describe('docs in Chrome: artifacts shown in the page', { skip: chromeSkip() || (!built && 'docs and slides are not built (npm run build)') }, () => {
  let daemon, state, docs, browser, previous, publish, deck, notes;

  before(async () => {
    const overrides = {
      OPEN_ARTIFACTS_HOME: tmpDir('docs-live-daemon'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('docs-live-state'),
      OPEN_ARTIFACTS_USER_TYPES: tmpDir('docs-live-types'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      HOME: tmpDir('docs-live-home'),
    };
    previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    Object.assign(process.env, overrides);
    docs = cli(install(typePath('docs'), 'docs').dir, overrides);
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    const { api, readDaemon } = await import('../packages/daemon/src/client.ts');
    daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, builtinTypesDir: path.dirname(typePath('docs')) });
    state = await readDaemon();
    const workspace = tmpDir('docs-live-workspace');
    const call = async args => {
      const made = await api(state, 'tools.call', {
        name: 'Artifact', arguments: { action: 'publish', ...args },
        caller: { harness: 'e2e', session: 'docs-live-embed', workspace },
      });
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      return made;
    };
    publish = async (type, title, files, capabilities) => {
      const { url } = await call({ type_url: `open-artifacts://type/${type}`, title, ...(capabilities && { capabilities }) });
      if (files) await call({ url, files });
      const id = url.split('/').at(-1);
      return { id, url, root: daemon.store.require(id).root };
    };
    deck = await writeDeck('Q3 deck', ['one']);
    notes = await write('Meeting notes', `# Notes\n\nAt the top.\n\n${lines(8)}\n\n## Part two\n\nIn part two.\n\n${lines(8)}`);
    browser = await launch({ width: 1200, height: 900 });
  });

  after(async () => {
    await browser?.close();
    await daemon?.close();
    for (const [key, value] of Object.entries(previous ?? {})) value === undefined ? delete process.env[key] : (process.env[key] = value);
    removeTmp();
  });

  async function write(title, markdown) {
    const { birth } = await import('../packages/type-server/src/docs/calls.ts');
    const { docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const made = await publish('docs', title);
    const answer = birth(docDirOf(made.root), { name: title, doc: { markdown } }, { id: 'owner', name: 'Owner' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return made;
  }

  /** A deck of these slides, each with the word "Totals". */
  async function writeDeck(title, order) {
    const made = await publish('slides', title);
    fs.mkdirSync(path.join(made.root, 'project/slides'), { recursive: true });
    fs.writeFileSync(path.join(made.root, 'project/deck.json'), JSON.stringify({
      v: 5, lists: 'css', title, order, cover: order[0], sections: {}, faces: {}, designSystems: [],
      createdOnFiles: { v: 1, at: '2026-01-01T00:00:00Z' },
    }));
    for (const id of order) fs.writeFileSync(path.join(made.root, `project/slides/${id}.html`), `<section id="${id}"><p style="position:absolute;left:100px;top:100px;width:600px;font-size:80px">Totals</p></section>`);
    return made;
  }

  /** A page 900 px high with a button that counts and a field, which takes the keyboard as it starts when asked. */
  const writePage = (title, { focuses = false } = {}) => publish('page', title, {
    'index.html': `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;height:900px}body.more{height:1100px}#totals{position:absolute;top:700px}</style></head>
<body><button id="more" style="margin:20px;width:160px;height:40px">Pressed 0</button><input id="name"><h2 id="totals">Totals</h2>
<script>let n = 0; document.getElementById('more').onclick = event => { event.target.textContent = 'Pressed ' + (n += 1); document.body.className = 'more'; };
${focuses ? "const take = () => document.getElementById('name').focus(); take(); addEventListener('load', take);" : ''}</script></body></html>`,
  });

  /** A page with a button that counts, one that votes, a field, and what became of the vote; it is told whether the person may edit. */
  const writePoll = title => publish('page', title, {
    'index.html': `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;height:300px}button{margin:20px;width:160px;height:40px}</style></head>
<body><button id="more">Pressed 0</button><button id="vote">Vote</button><input id="name"><p id="votes"></p><p id="said"></p><p id="may"></p>
<script>const say = (id, words) => { document.getElementById(id).textContent = words; };
let n = 0; document.getElementById('more').onclick = () => say('more', 'Pressed ' + (n += 1));
(async () => {
  const [db, user] = await Promise.all([openArtifacts.use('db'), openArtifacts.use('user')]);
  say('may', String((await user.me()).canEdit));
  const votes = db.collection('votes');
  votes.onSnapshot(snap => say('votes', 'Votes ' + snap.docs.length));
  document.getElementById('vote').onclick = () => votes.add({ at: 1 }).then(() => say('said', 'Kept'), error => say('said', 'Refused ' + error.code));
})();</script></body></html>`,
  }, { db: true, user: true });

  /** The files of a doc as they are kept, but for what the page says of the person's place in it. */
  const keptIn = root => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && path.basename(entry.parentPath) !== '_agent')
    .map(entry => path.join(entry.parentPath, entry.name)).sort()
    .map(file => [path.relative(root, file), fs.readFileSync(file, 'utf8')]));

  /** A doc of `markdown` (its first heading is "Host"), open in the Shell, with what a case asks of it. */
  async function open(name, markdown, hash = '') {
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const doc = await write(name, `# Host\n\n${markdown}`);
    const tab = DocStore.open(docDirOf(doc.root)).tabIds()[0];
    const page = await browser.load(`${state.url}/a/${doc.id}${hash}`, { ready: `document.querySelector('.doc-text h1')?.textContent === 'Host'`, ignore: [/\/favicon\.ico$/] });
    /** What `expression` is in the doc itself: the docs shown in it are pages like it. */
    const inDoc = async expression => (await page.evaluateAll(`(() => {
      if (document.querySelector('.doc-text h1')?.textContent !== 'Host') return null;
      return [(${expression}) ?? null];
    })()`)).find(Boolean)?.[0];
    const outer = await page.evaluate(`(box => [box.x, box.y])(document.querySelector('iframe').getBoundingClientRect())`);
    const placeOf = async element => {
      const box = await inDoc(`(box => box && [box.x, box.y, box.width, box.height])((${element})?.getBoundingClientRect())`);
      assert.ok(box, `not on the page: ${element}`);
      return [outer[0] + box[0], outer[1] + box[1], box[2], box[3]];
    };
    const middleOf = async element => (([x, y, width, height]) => [x + width / 2, y + height / 2])(await placeOf(element));
    const holds = async (expression, message, ms = 10000) => assert.ok(await until(async () => await inDoc(expression) === true, ms), `${message} (${name})`);
    return {
      ...doc,
      page,
      inDoc,
      placeOf,
      middleOf,
      holds,
      click: async element => {
        await page.click(...await middleOf(element));
        await focusTaken(page);
      },
      /** A click past the end of the words of a paragraph, which puts the caret at its end. */
      async clickAfter(words) {
        const [x, y, width] = await placeOf(lineOf(words));
        await page.click(x + width - 4, y + 10);
        await focusTaken(page);
      },
      async mode(from, to) {
        await this.click(`document.querySelector('[data-doc-page-card="view"] button[aria-label^="Mode, ${from}"]')`);
        const item = `[...document.querySelectorAll('[role^="menuitem"]')].find(item => item.textContent.trim().startsWith('${to}'))`;
        await holds(`!!${item}`, `no ${to}`);
        await this.click(item);
      },
      saves: async expected => {
        const read = async () => (await docs.run(['read', doc.root, tab, '--markdown'])).stdout;
        assert.ok(await until(async () => expected.test(await read()), 10000), `not saved as ${expected}:\n${await read()}`);
      },
    };
  }

  const lineOf = words => `[...document.querySelectorAll('.doc-text > p')].find(line => line.textContent.trim().startsWith(${JSON.stringify(words)}))`;
  const boxes = `[...document.querySelectorAll('.live-embed:not([hidden])')]`;
  const box = at => `${boxes}[${at}]`;
  const sizeOf = at => `(box => box && [Math.round(box.width), Math.round(box.height)].join('x'))(${box(at)}?.getBoundingClientRect())`;
  const offer = `document.querySelector('.doc-text .live-embed-offer:not([hidden])')`;
  const handle = (at, side) => `${box(at)}.querySelector('[data-live-handle="${side}"]')`;
  const caretIn = words => `${lineOf(words)}?.contains(document.getSelection().focusNode) === true`;

  it('shows the artifact of a link that stands by itself, at the size and the part its address says; other links stay links', T, async () => {
    const doc = await open('Shown', [
      'Before',
      `[Q3 deck](${deck.url}?live=1)`,
      `[Meeting notes](${notes.url}?live=420x300#part-two)`,
      `[Only a link](${deck.url})`,
      `Read [the deck](${deck.url}?live=1) first`,
      `- [In a list](${deck.url}?live=1)`,
      `| A | B |\n| --- | --- |\n| [In a table](${deck.url}?live=1) | b |`,
      `## [In a heading](${deck.url}?live=1)`,
      `[Gone part](${notes.url}?live=1#no-such-part)`,
      'After',
    ].join('\n\n'));
    await doc.holds(`${boxes}.length === 3`, 'the three artifacts do not show');
    await doc.holds(`${box(0)}.querySelector('iframe')?.dataset.openArtifactsCard === 'edit'`, 'the deck cannot be edited in its box');
    const textWidth = await doc.inDoc(`Math.round(${lineOf('Before')}.getBoundingClientRect().width)`);
    assert.match(await doc.inDoc(sizeOf(0)), new RegExp(`^${textWidth}x`), 'an artifact with no size is not as wide as the text');
    assert.equal(await doc.inDoc(sizeOf(1)), '420x300');
    // Its room is in the text: the next paragraph starts below it.
    assert.ok(await doc.inDoc(`${lineOf('Meeting notes')}.getBoundingClientRect().top >= ${box(0)}.getBoundingClientRect().bottom`), 'the text runs under the deck');
    await doc.inDoc(`${box(1)}.scrollIntoView({ block: 'center' }), true`);
    let inNotes;
    assert.ok(await until(async () => (inNotes = (await doc.page.evaluateAll(`(() => {
      if (document.querySelector('.doc-text h1')?.textContent !== 'Notes') return null;
      const top = document.querySelector('.doc-text h2').getBoundingClientRect().top;
      return innerWidth < 500 && top > -4 && top < 60 ? { foot: !!document.querySelector('[data-doc-foot]'), mine: document.hasFocus() } : null;
    })()`)).find(Boolean)), 15000), 'the notes are not at the part the link names');
    assert.deepEqual(inNotes, { foot: false, mine: false }, 'the notes have bars of their own, or took the keyboard');
    await doc.inDoc(`${box(2)}.scrollIntoView({ block: 'center' }), true`);
    await doc.holds(`${box(2)}.querySelector('[data-part-missing]')?.textContent.includes('This part can\\u2019t be found.') === true`, 'nothing says that the part is gone', 20000);
    assert.equal(await doc.inDoc(`${box(2)}.querySelector('[data-part-missing] a').getAttribute('href').endsWith('#no-such-part')`), true);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('shows fifty at most, and leaves the links after them links', T, async () => {
    const doc = await open('Many', Array.from({ length: 52 }, (_, at) => `[Copy ${at}](${deck.url}?live=240x120)`).join('\n\n'));
    await doc.holds(`${boxes}.length === 50`, 'fifty do not show');
    const room = words => doc.inDoc(`Math.round(${lineOf(words)}.getBoundingClientRect().height)`);
    assert.ok(await room('Copy 49') > 120 && await room('Copy 50') < 60, 'the fifty-first leaves room for its artifact');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('the button beside the link shows the artifact and takes it away again, each undone by itself', T, async () => {
    const doc = await open('Switched', `Before\n\n[Q3 deck](${deck.url}#slide-~one)\n\nAfter`);
    await doc.clickAfter('Q3 deck');
    await doc.holds(`${offer}?.getAttribute('aria-label') === 'Show in page'`, 'nothing offers to show the deck');
    await doc.click(offer);
    await doc.holds(`${boxes}.length === 1`, 'the deck does not show');
    await doc.saves(/artifact\/art_\w+\?live=1#slide-~one\)/);
    await doc.holds(`${offer}?.getAttribute('aria-label') === 'Show as link'`, 'nothing offers the link again');
    await doc.click(offer);
    await doc.holds(`${boxes}.length === 0`, 'the deck still shows');
    await doc.saves(/artifact\/art_\w+#slide-~one\)/);
    await doc.page.press('z', MOD);
    await doc.holds(`${boxes}.length === 1`, 'Undo does not bring the deck back');
    await doc.page.press('z', MOD);
    await doc.holds(`${boxes}.length === 0`, 'Undo does not take the first change back');
    await doc.page.press('z', { ...MOD, shift: true });
    await doc.holds(`${boxes}.length === 1`, 'Redo does not show the deck');
    await doc.saves(/artifact\/art_\w+\?live=1#slide-~one\)/);
    // Out of the paragraph, nothing is offered.
    await doc.clickAfter('Before');
    await doc.holds(`!${offer}`, 'the button stays beside a link the caret is not at');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('dragging an edge or the corner, or the arrow keys on an edge, size it and write the size in the address', T, async () => {
    const doc = await open('Sized', `Before\n\n[Meeting notes](${notes.url}?live=1)\n\nAfter`);
    await doc.holds(`!!${box(0)}?.querySelector('iframe') && !!${handle(0, 'width')}`, 'the notes do not show with edges to drag');
    const [wide, high] = (await doc.inDoc(sizeOf(0))).split('x').map(Number);
    const drag = async (side, by, options) => {
      const from = await doc.middleOf(handle(0, side));
      await doc.page.dragMouse(from, [from[0] + by[0], from[1] + by[1]], options);
    };
    await drag('width', [-200, 0]);
    await doc.holds(`${sizeOf(0)} === '${wide - 200}x${high}'`, 'the edge does not set the width');
    await doc.saves(new RegExp(`\\?live=${wide - 200}x0\\)`));
    await drag('height', [0, -100]);
    await doc.holds(`${sizeOf(0)} === '${wide - 200}x${high - 100}'`, 'the edge does not set the height');
    await doc.saves(new RegExp(`\\?live=${wide - 200}x${high - 100}\\)`));
    // The corner sets both, and near its own width the artifact follows the text again.
    await drag('both', [197, 40]);
    await doc.saves(new RegExp(`\\?live=0x${high - 60}\\)`));
    await doc.holds(`${sizeOf(0)} === '${wide}x${high - 60}'`, 'the corner does not set both');

    await doc.inDoc(`${handle(0, 'height')}.focus(), true`);
    assert.equal(await doc.inDoc(`[document.activeElement.getAttribute('role'), document.activeElement.getAttribute('aria-label'), document.activeElement.getAttribute('aria-valuenow')].join(' ')`), `separator Resize embed height ${high - 60}`);
    await doc.page.press('ArrowDown');
    await doc.page.press('ArrowDown', { shift: true });
    await doc.saves(new RegExp(`\\?live=0x${high - 60 + 8 + 32}\\)`));
    // Undo on an edge takes back one press at a time, and leaves the keyboard there.
    await doc.page.press('z', MOD);
    await doc.saves(new RegExp(`\\?live=0x${high - 52}\\)`));
    await doc.page.press('z', MOD);
    await doc.page.press('z', MOD);
    await doc.saves(new RegExp(`\\?live=${wide - 200}x${high - 100}\\)`));
    assert.equal(await doc.inDoc(`document.activeElement.dataset.liveHandle`), 'height', 'Undo took the keyboard from the edge');

    // Escape gives up a drag.
    const [x, y] = await doc.middleOf(handle(0, 'width'));
    const mouse = (type, at, buttons) => doc.page.cdp('Input.dispatchMouseEvent', { type, x: at, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    await mouse('mouseMoved', x, 0);
    await mouse('mousePressed', x, 1);
    await mouse('mouseMoved', x - 60, 1);
    await doc.holds(`${sizeOf(0)} === '${wide - 260}x${high - 100}'`, 'the drag does not show');
    await doc.page.press('Escape');
    await mouse('mouseReleased', x - 60, 0);
    await doc.holds(`${sizeOf(0)} === '${wide - 200}x${high - 100}'`, 'Escape does not give the drag up');
    await doc.saves(new RegExp(`\\?live=${wide - 200}x${high - 100}\\)`));
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('the page of an artifact stays as it is while the text around it changes, and keeps the keyboard only while the person is in it', T, async () => {
    const doc = await open('Edited', `Before\n\n[Meeting notes](${notes.url}?live=1)\n\nBetween\n\n[Q3 deck](${deck.url}?live=1)\n\nAfter`);
    await doc.holds(`${boxes}.length === 2 && ${boxes}.every(box => box.querySelector('iframe'))`, 'the artifacts do not show');
    const inNotes = expression => `(document.querySelector('.doc-text h1')?.textContent === 'Notes' ? (${expression}) : null)`;
    assert.ok(await until(async () => (await doc.page.evaluateAll(inNotes('window.__stays = true'))).includes(true), 15000), 'the notes do not load');
    // Typing starts in the text: no artifact took the keyboard as it loaded.
    await doc.clickAfter('Before');
    await doc.page.type(' it');
    await doc.page.press('Enter');
    await doc.page.type('A new line');
    await doc.saves(/Before it\n\nA new line\n/);
    await doc.page.press('ArrowDown');
    await doc.holds(caretIn('Meeting notes'), 'the Down key does not reach the link');
    await doc.page.press('ArrowDown');
    await doc.holds(caretIn('Between'), 'the Down key does not pass the artifact');
    assert.ok(await doc.inDoc(`${box(0)}.getBoundingClientRect().top >= ${lineOf('Meeting notes')}.getBoundingClientRect().top && ${box(0)}.getBoundingClientRect().bottom <= ${lineOf('Between')}.getBoundingClientRect().top`), 'the notes are not under their link');

    // Into the notes, which may be edited there, and back out.
    const [x, y, width] = await doc.placeOf(`${box(0)}.querySelector('iframe')`);
    // Chrome tells the page around a frame that the mouse came over it; a mouse moved by DevTools it does not tell of.
    await doc.inDoc(`${box(0)}.querySelector('iframe').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), true`);
    await doc.page.click(x + width / 2, y + 130);
    await doc.holds(`document.activeElement === ${box(0)}.querySelector('iframe')`, 'a click does not go into the notes');
    await focusTaken(doc.page);
    await doc.page.type('Written in the box. ');
    assert.ok(await until(async () => (await doc.page.evaluateAll(inNotes(`document.querySelector('.doc-text').textContent.includes('Written in the box.') && window.__stays`))).includes(true), 8000), 'the notes loaded again, or do not take the keys');
    assert.equal(await doc.inDoc(`document.querySelector('.doc-text').textContent.includes('Written in the box')`), false);
    await doc.page.press('Escape');
    await doc.page.press('Escape');
    await doc.holds(`document.activeElement === document.querySelector('.doc-text') && ${caretIn('Meeting notes')}`, 'Escape does not come back to the text');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a deck is edited in its box, which changes the deck and nothing in the doc; in Viewing it is only read there', T, async () => {
    const plan = await writeDeck('Plan', ['one', 'two']);
    const doc = await open('Worked in', `Before\n\n[Plan](${plan.url}?live=1)\n\nAfter`);
    const inBox = card => `document.querySelector('.live-embed iframe[data-open-artifacts-card="${card}"]')`;
    const slide = () => fs.readFileSync(path.join(plan.root, 'project/slides/one.html'), 'utf8');
    /** Presses the word on the slide in the box: once, then twice more. */
    const wordIn = async card => {
      let word;
      assert.ok(await until(async () => (word = (await doc.page.evaluateAll(`(() => {
        if (!location.pathname.startsWith('/slides/')) return null;
        const words = [...document.querySelectorAll('p')].filter(line => line.textContent.startsWith('Totals')).map(line => line.getBoundingClientRect());
        const shown = words.find(rect => rect.width > 40 && rect.height > 8);
        return shown ? [shown.x + 8, shown.y + shown.height / 2] : null;
      })()`)).find(Boolean)), 15000), `the slide does not show (${card})`);
      const [left, top] = await doc.placeOf(inBox(card));
      const at = [left + word[0], top + word[1]];
      // Chrome tells the page around a frame that the mouse came over it; a mouse moved by DevTools it does not tell of.
      await doc.inDoc(`${inBox(card)}.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), true`);
      await doc.page.click(...at);
      await focusTaken(doc.page);
      await doc.page.clickTimes(...at, 2);
    };
    await doc.holds(`!!${inBox('edit')}`, 'the deck cannot be edited in its box');
    // What the doc tells the page around it of its saving, from here on: each thing it said once.
    await doc.page.evaluate(`(() => {
      const said = (window.savingSaid = new Set());
      addEventListener('message', ({ source, data }) => {
        if (data?.openArtifacts === 'chrome_report' && source === document.querySelector('iframe').contentWindow) said.add(data.report.saved + (data.report.leaveLosesWork ? ', not to be left' : ''));
      });
    })()`);
    const savingSaid = () => doc.page.evaluate('[...window.savingSaid]');
    const [size, before] = [await doc.inDoc(sizeOf(0)), keptIn(doc.root)];
    await wordIn('edit');
    await doc.page.press('End');
    await doc.page.type(' of the year');
    assert.ok(await until(() => slide().includes('Totals of the year'), 10000), `the deck did not change:\n${slide()}`);
    assert.equal(await doc.inDoc(`document.querySelector('.doc-text').textContent.includes('of the year')`), false);
    // Out of the words, out of what is selected, and back to the text around the deck.
    for (let press = 0; press < 3; press += 1) await doc.page.press('Escape');
    await doc.holds(`document.activeElement === document.querySelector('.doc-text')`, 'Escape does not come back to the text');
    assert.deepEqual(keptIn(doc.root), before, 'the doc changed with the deck');
    assert.deepEqual((await savingSaid()).filter(said => said !== 'saved'), [], 'the doc has changes of its own to save');

    await doc.mode('Editing', 'Viewing');
    await doc.holds(`!!document.querySelector('[data-testid="viewing-pane"]')?.contains(${inBox('read')})`, 'Viewing does not show the deck to read');
    const written = slide();
    await wordIn('read');
    await doc.page.type('Not here');
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.equal(slide(), written, 'the deck changed in Viewing');
    // A deck that is read asks for room for its pager: that is not how high it is where it is edited.
    await doc.mode('Viewing', 'Editing');
    await doc.holds(`!!${inBox('edit')} && ${sizeOf(0)} === '${size}'`, 'the deck has another size after Viewing');
    // Words typed in the doc itself are told of, so nothing told above is nothing changed.
    await doc.clickAfter('Before');
    await doc.page.type(' them');
    await doc.saves(/Before them/);
    assert.ok((await savingSaid()).some(said => said !== 'saved'), `the doc told only: ${await savingSaid()}`);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a page is shown from its link as tall as it is, to look at and click: its button works, and the doc stays as it was', T, async () => {
    const counter = await writePage('Counter');
    const doc = await open('With a page', `Before\n\n[Counter](${counter.url})\n\nAfter\n\n${lines(30)}`);
    await doc.clickAfter('Counter');
    await doc.holds(`${offer}?.getAttribute('aria-label') === 'Show in page'`, 'nothing offers to show the page');
    await doc.click(offer);
    await doc.saves(/artifact\/art_\w+\?live=1\)/);
    const frame = `${box(0)}?.querySelector('iframe:not([data-starting])')`;
    await doc.holds(`${frame}?.clientHeight === 900`, 'the page does not show as tall as it is');
    const before = keptIn(doc.root);
    const inCounter = async expression => (await doc.page.evaluateAll(`(document.getElementById('more') ? [(${expression})] : null)`)).find(Boolean)?.[0];
    const [x, y] = await doc.placeOf(frame);
    await doc.inDoc(`${frame}.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), true`);
    await doc.page.click(x + 100, y + 40);
    assert.ok(await until(async () => await inCounter(`document.getElementById('more').textContent`) === 'Pressed 1', 8000), 'the button in the page does nothing');
    await doc.holds(`${frame}.clientHeight === 1100`, 'the box does not follow the page as it grows');
    await doc.holds(`document.activeElement === ${frame}`, 'the page does not have the keyboard after a click in it');
    await focusTaken(doc.page);
    await doc.page.press('Escape');
    await doc.holds(`document.activeElement === document.querySelector('.doc-text') && ${caretIn('Counter')}`, 'Escape does not come back to the text at the page');
    assert.deepEqual(keptIn(doc.root), before, 'the doc changed with the page');
    await doc.page.press('ArrowDown');
    await doc.holds(caretIn('After'), 'the Down key does not pass the page');
    await doc.page.press('End');
    await doc.page.type(' all');
    await doc.saves(/\nAfter all\n/);
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('what a page saves is kept while the doc is edited; in Viewing it saves nothing, and its buttons still work', T, async () => {
    const poll = await writePoll('Poll');
    const kept = () => { const at = path.join(poll.root, 'db/votes'); return fs.existsSync(at) ? fs.readdirSync(at).length : 0; };
    const doc = await open('With a poll', `Before\n\n[Poll](${poll.url}?live=1)\n\nAfter`);
    const inPoll = async expression => (await doc.page.evaluateAll(`(document.getElementById('vote') ? [(${expression})] : null)`)).find(Boolean)?.[0];
    const reads = async (id, words, message) => assert.ok(await until(async () => await inPoll(`document.getElementById('${id}').textContent`) === words, 15000), `${message}: ${await inPoll('document.body.innerText')}`);
    const shown = async card => {
      const frame = `document.querySelector('${card === 'read' ? '[data-testid="viewing-pane"] ' : ''}.live-embed iframe[data-open-artifacts-card="${card}"]:not([data-starting])')`;
      await doc.holds(`${frame}?.clientHeight === 300`, `the page is not shown to ${card}`);
      return async id => {
        const [x, y] = await doc.placeOf(frame);
        const [left, top] = await inPoll(`(at => [at.x + at.width / 2, at.y + at.height / 2])(document.getElementById('${id}').getBoundingClientRect())`);
        await doc.inDoc(`${frame}.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), true`);
        await doc.page.click(x + left, y + top);
      };
    };

    let press = await shown('edit');
    await reads('may', 'true', 'the page is not told that it may save');
    const before = keptIn(doc.root);
    await press('vote');
    await reads('votes', 'Votes 1', 'the vote does not show');
    await reads('said', 'Kept', 'the vote is not kept');
    assert.equal(kept(), 1);
    assert.deepEqual(keptIn(doc.root), before, 'the doc changed with the vote');

    await doc.mode('Editing', 'Viewing');
    press = await shown('read');
    await reads('votes', 'Votes 1', 'the vote is gone in Viewing');
    await reads('may', 'false', 'the page is told that it may save in Viewing');
    await press('more');
    await reads('more', 'Pressed 1', 'the button in the page does nothing in Viewing');
    await press('vote');
    await reads('said', 'Refused invalid_argument', 'a vote in Viewing is not refused');
    assert.equal(kept(), 1, 'a vote was kept in Viewing');
    await doc.page.close();

    const again = await open('With the same poll', `[Poll](${poll.url}?live=1)`);
    assert.ok(await until(async () => (await again.page.evaluateAll(`document.getElementById('votes')?.textContent ?? null`)).includes('Votes 1'), 15000), 'the vote is gone once loaded again');
    assert.deepEqual(again.page.problems, []);
    await again.page.close();
  });

  it('a page that takes the keyboard and scrolls as it starts neither keeps it nor moves the doc, at its top or below the page', T, async () => {
    const eager = await writePage('Eager', { focuses: true });
    for (const [name, above, part, hash, ready] of [['Eager top', 1, '', '', `document.querySelector('[data-doc-scroll]').scrollTop === 0`],
      ['Eager low', 30, '#totals', '#low-heading', `Math.abs(document.querySelector('.doc-text h2').getBoundingClientRect().top - 60) < 60`]]) {
      const doc = await open(name, `${lines(above)}\n\n[Eager](${eager.url}?live=1${part})\n\n${lines(8)}\n\n## Low heading\n\n${lines(60)}`, hash);
      const height = `${box(0)}?.querySelector('iframe:not([data-starting])')?.clientHeight`;
      await doc.holds(part ? `${height} > 700 && ${height} < 900` : `${height} === 900`, 'the page does not show as tall as it is', 20000);
      await new Promise(resolve => setTimeout(resolve, 1500));
      await doc.holds(ready, 'the page moved the doc');
      assert.notEqual(await doc.inDoc('document.activeElement.tagName'), 'IFRAME', `the page kept the keyboard (${name})`);
      assert.deepEqual(doc.page.problems, []);
      await doc.page.close();
    }
  });

  it('a part of a page shows alone, as tall as it is and as it grows; one the page has not got is said in its place', T, async () => {
    const report = await publish('page', 'Report', {
      'index.html': `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Report</title><style>body{margin:0}section{height:500px}#orders{height:240px}#orders.more{height:360px}button{width:160px;height:40px}</style></head>
<body><h1>Report</h1><section id="sales">Sales</section><section id="orders"><button onclick="this.parentElement.className = 'more'">More</button></section><section>Returns</section></body></html>`,
    });
    const doc = await open('With parts', `[Orders](${report.url}?live=1#orders)\n\n[Refunds](${report.url}?live=1#refunds)\n\nAfter`);
    const frame = `${box(0)}?.querySelector('iframe:not([data-starting])')`;
    await doc.holds(`${frame}?.clientHeight === 240`, 'the part does not show as tall as it is', 20000);
    await doc.holds(`${box(1)}?.querySelector('[data-part-missing]')?.textContent.includes('This part can\\u2019t be found.') === true`, 'nothing says that the page has no such part', 20000);
    const [x, y] = await doc.placeOf(frame);
    await doc.inDoc(`${frame}.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), true`);
    await doc.page.click(x + 60, y + 20);
    await doc.holds(`${frame}.clientHeight === 360`, 'the box does not follow the part as it grows');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a doc shown in the page says in its corner that what is typed in it waits for its server, and that it was saved', T, async () => {
    const shown = await write('Shared notes', '# Shared\n\nTotals.');
    const doc = await open('cut off', `[Shared notes](${shown.url}?live)\n\nAfter.`);
    /** What `expression` is in the doc in the box. */
    const inBox = async expression => (await doc.page.evaluateAll(`(() => {
      if (document.querySelector('.doc-text h1')?.textContent !== 'Shared') return null;
      return [(${expression}) ?? null];
    })()`)).find(Boolean)?.[0];
    const shows = async (expression, message) => assert.ok(await until(async () => await inBox(expression) === true, 20000), message);
    const network = offline => doc.page.cdpFrames('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const line = `[...document.querySelectorAll('.doc-text > p')].find(p => p.textContent.startsWith('Totals.'))`;
    const pill = `document.querySelector('[data-testid="offline-pill"]')`;
    await shows(`!!${line} && !${pill}`, 'the doc is not shown in its box');
    const [left, top] = await doc.placeOf(`${box(0)}.querySelector('iframe')`);
    const [x, y, width, height] = await inBox(`(box => [box.x, box.y, box.width, box.height])(${line}.getBoundingClientRect())`);
    await doc.page.click(left + x + width - 4, top + y + height / 2);
    await focusTaken(doc.page);
    await network(true);
    await doc.page.type(' Typed with no server.');
    await shows(`${pill}?.dataset.face === 'kept'`, 'nothing in the box says that the words wait');
    assert.equal(await inBox(`(box => box.width > 0 && box.top < 60 && innerWidth - box.right < 60)(${pill}.getBoundingClientRect())`), true, 'the mark is not in the corner');
    await network(false);
    await shows(`${pill}?.dataset.face === 'synced'`, 'nothing says that the words were saved');
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const tab = DocStore.open(docDirOf(shown.root)).tabIds()[0];
    assert.match((await docs.run(['read', shown.root, tab, '--markdown'])).stdout, /Totals\. Typed with no server\./);
    await doc.page.close();
  });

  it('in Viewing the artifacts show with nothing to change; a size set in Suggesting is a suggestion, and a link until it is taken', T, async () => {
    const doc = await open('Modes', `Before\n\n[Meeting notes](${notes.url}?live=400x240)\n\nAfter`);
    await doc.holds(`!!${handle(0, 'both')}`, 'no edges in Editing');
    await doc.mode('Editing', 'Viewing');
    await doc.holds(`!!document.querySelector('[data-testid="viewing-pane"] .live-embed iframe[data-open-artifacts-card="read"]')`, 'Viewing does not show the notes');
    assert.equal(await doc.inDoc(`document.querySelectorAll('[data-testid="viewing-pane"] [data-live-handle], [data-testid="viewing-pane"] .live-embed-offer').length`), 0);
    await doc.mode('Viewing', 'Suggesting');
    await doc.holds(`!!${handle(0, 'height')}`, 'no edges in Suggesting');
    await doc.inDoc(`${handle(0, 'height')}.focus(), true`);
    await doc.page.press('ArrowDown', { shift: true });
    await doc.holds(`${boxes}.length === 0 && document.querySelectorAll('[data-suggest-card]').length === 1`, 'the size is not a suggestion');
    await doc.click(`document.querySelector('[data-suggest-card] button[aria-label^="Accept"], [data-suggest-card] [data-suggest-accept]') ?? [...document.querySelectorAll('[data-suggest-card] button')].find(button => /Accept/.test(button.textContent + button.title))`);
    await doc.holds(`${sizeOf(0)} === '400x272'`, 'the size does not show once taken');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('a doc opened at a heading below artifacts stays there as they load, and those far from the screen are let go', T, async () => {
    const shown = Array.from({ length: 16 }, (_, at) => `[Copy ${at}](${deck.url}?live=${at % 5 ? '300x120' : '1'})\n\n${lines(8)}`).join('\n\n');
    const doc = await open('Placed', `${shown}\n\n## Low heading\n\n${lines(40)}`, '#low-heading');
    const loaded = `${boxes}.map(box => box.querySelector('iframe') !== null)`;
    await doc.holds(`${boxes}.length === 16 && ${loaded}.at(-1)`, 'the last artifact does not load', 20000);
    await doc.holds(`Math.abs(document.querySelector('.doc-text h2').getBoundingClientRect().top - 60) < 60`, 'the doc is not at its heading');
    // The artifacts it went past have said by then how high they are.
    await new Promise(resolve => setTimeout(resolve, 2500));
    const at = await doc.inDoc(`document.querySelector('.doc-text h2').getBoundingClientRect().top`);
    assert.ok(at > 0 && at < 120, `the heading moved to ${at}`);
    assert.equal(await doc.inDoc(`${loaded}[0]`), false, 'the artifact farthest from the screen is still loaded');
    await doc.inDoc(`${box(0)}.scrollIntoView({ block: 'center' }), true`);
    await doc.holds(`${loaded}[0]`, 'an artifact come back to does not load again');
    assert.deepEqual(doc.page.problems, []);
    await doc.page.close();
  });

  it('printed and exported, the link stands for the artifact', T, async () => {
    const doc = await open('Leaves', `Before\n\n[Q3 deck](${deck.url}?live=500x300#slide-~one)\n\nAfter`);
    await doc.holds(`${sizeOf(0)} === '500x300'`, 'the deck does not show');
    const height = await doc.inDoc(`${lineOf('Q3 deck')}.getBoundingClientRect().height`);
    await doc.page.cdpFrames('Emulation.setEmulatedMedia', { media: 'print' });
    await doc.holds(`${box(0)}.getClientRects().length === 0 && ${lineOf('Q3 deck')}.getBoundingClientRect().height < ${height - 290}`, 'the deck or its room is printed');
    await doc.page.cdpFrames('Emulation.setEmulatedMedia', { media: '' });
    await doc.page.close();
    const out = tmpDir('docs-live-out');
    for (const format of ['html', 'text', 'markdown', 'docx']) {
      const file = path.join(out, `doc.${format}`);
      const { code, stderr } = await docs.run(['export', doc.root, '--format', format, '--out', file]);
      assert.equal(code, 0, stderr);
      assert.ok(fs.statSync(file).size, format);
    }
    const html = fs.readFileSync(path.join(out, 'doc.html'), 'utf8');
    assert.match(html, new RegExp(`<a href="[^"?]*${deck.id}#slide-~one"[^>]*>Q3 deck</a>`));
    assert.doesNotMatch(html, /<iframe|live=/);
  });
});

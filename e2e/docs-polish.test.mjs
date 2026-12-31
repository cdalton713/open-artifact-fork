// Small things of the Docs page, in Chrome with the real keyboard and mouse: the colours of a dropdown's options, names
// and marks in the tab list, where the keyboard and the toolbars are after a click, high contrast, links to the doc
// itself, folders dropped on the text, and tables on a page too narrow for them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { freePort, startDocsDaemon } from './lib/docs-rig.mjs';
import { CARET_SET, chromeSkip, focusTaken } from './lib/editor.mjs';
import { png, until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 60000 };
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));
const shot = screenshots();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const button = name => `document.querySelector('button[aria-label=${JSON.stringify(name)}]')`;
const menuItem = name => `[...document.querySelectorAll('[role^="menuitem"]')].find(each => each.textContent.trim() === ${JSON.stringify(name)})`;
const option = name => `[...document.querySelectorAll('[role="option"]')].find(each => each.textContent.trim() === ${JSON.stringify(name)})`;
const cell = text => `[...document.querySelectorAll('.doc-text :is(td, th) p')].find(each => each.textContent === ${JSON.stringify(text)})`;

describe('docs in Chrome: small things', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-polish-state'), 'state'), HOME: tmpDir('docs-polish-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1280, height: 900, initialStorage: { 'open-artifacts.docs.wide-tip-done': '1' } });
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** What a case asks of an open doc. */
  function handle(page, root, tab) {
    const inDoc = expression => page.evaluate(`((document, window, getSelection) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow, () => frame.contentWindow.getSelection()])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
    const doc = {
      page,
      root,
      tab,
      inDoc,
      size: (width, height = 900) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
      onDisk: async () => (await docs.run(['read', root, tab, '--markdown'])).stdout.replace(/^\{.*\}\n/, '').trim(),
      saves: async (expected, message = 'saved') => assert.ok(await until(async () => expected.test(await doc.onDisk()), 8000), `${message}: ${await doc.onDisk()}`),
      sees: async (expression, message) => assert.ok(await until(async () => await inDoc(`!!(${expression})`), 5000), message),
      /** The middle of an element once it holds still, or the point `x`, `y` into it. */
      place: async (element, x = null, y = null) => {
        let at = null;
        const point = `(() => {
          const outer = window.frameElement.getBoundingClientRect();
          const box = (${element})?.getBoundingClientRect();
          return box?.width ? [outer.x + box.x + (${x} ?? box.width / 2), outer.y + box.y + (${y} ?? box.height / 2)] : null;
        })()`;
        assert.ok(
          await until(async () => {
            const last = at;
            at = await inDoc(point);
            return at !== null && last !== null && at[0] === last[0] && at[1] === last[1];
          }, 5000),
          `nothing to click: ${element}`,
        );
        return at;
      },
      click: async element => {
        await page.click(...(await doc.place(element)));
        await focusTaken(page);
      },
      /** Selects from one letter of the text block that reads `text` to another. */
      select: async (text, from, to = from) => {
        await inDoc(`(() => {
          const block = [...document.querySelectorAll('.doc-text :is(p, h1, h2)')].find(each => each.textContent === ${JSON.stringify(text)});
          const node = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode();
          document.querySelector('.doc-text').focus();
          getSelection().setBaseAndExtent(node, ${from}, node, ${to});
          ${CARET_SET};
        })()`);
        await focusTaken(page);
      },
    };
    return doc;
  }

  const TABS_AT_LEFT = { verb: 'update', object: 'project', payload: { kind: 'patch', patch: [{ op: 'set', path: ['display', 'tabsLocation'], value: 'left' }] } };

  /** A doc made of Markdown, or with the given `create` body, open. */
  async function open(name, content, options = {}) {
    const root = path.join(tmpDir(`docs-polish-${name}`), 'doc');
    let tab;
    if (typeof content === 'string') {
      const source = path.join(tmpDir(`docs-polish-${name}-src`), 'doc.md');
      fs.writeFileSync(source, content);
      tab = (await docs.json(['import', root, source])).tabs[0].id;
    } else tab = (await docs.json(['create', root, JSON.stringify({ name, ...content })])).lids.f;
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(`${url}#${tab}`, { ready: `document.querySelector('.doc-text')?.isContentEditable`, ignore: [/\/favicon\.ico$/], ...options });
    return handle(page, root, tab);
  }

  it('an option without a colour is coloured by its name beside the others, and any of nine colours can be picked', T, async () => {
    const chip = { stage: { type: 'dropdown', enum: '$lid:stages', index: 0 }, late: { type: 'dropdown', enum: '$lid:stages', index: 2 }, test: { type: 'dropdown', enum: '$lid:tests', index: 0 } };
    const doc = await open('colours', {
      doc: { markdown: 'Work: <?oa block stage?> then <?oa block late?>\n\nTests: <?oa block test?>', blocks: chip },
      batch: [
        { $lid: 'stages', verb: 'create', object: 'enum', payload: { name: 'Stage', options: ['Done', 'In progress', 'Blocked', '🟠 Watch'].map(name => ({ name })) } },
        { $lid: 'tests', verb: 'create', object: 'enum', payload: { name: 'Tests', options: [{ name: 'Pass' }, { name: 'Fail' }] } },
      ],
    });
    const chips = `[...document.querySelectorAll('.doc-text .doc-dropdown')].map(each => each.dataset.color).join(' ')`;
    assert.ok(await until(async () => (await doc.inDoc(chips)) === 'olive poppy olive', 5000), await doc.inDoc(chips));
    await doc.click(`document.querySelector('.doc-text .doc-dropdown')`);
    await doc.sees(option('Blocked'), 'the picker is not open');
    const dots = `[...document.querySelectorAll('[role="listbox"][aria-label="Stage"] [role="option"]')].map(each => getComputedStyle(each.querySelector('span')).backgroundColor)`;
    const [done, going, blocked, watch] = await doc.inDoc(dots);
    assert.deepEqual([done, going, blocked, watch], ['rgb(77, 124, 15)', 'rgb(2, 132, 199)', 'rgb(220, 38, 38)', 'rgb(234, 88, 12)']);
    await shot(doc.page, 'colours-picker.png');

    await doc.click(`[...document.querySelectorAll('button')].find(each => each.textContent.trim() === 'Edit options')`);
    await doc.click(`document.querySelectorAll('button[aria-label="Pick color"]')[1]`);
    const swatches = `[...document.querySelectorAll('[aria-label="Pick color"] button, [role="radiogroup"][aria-label="Pick color"] [role="radio"]')].map(each => each.getAttribute('aria-label')).join(' ')`;
    assert.equal(await doc.inDoc(swatches), 'gray sky mineral olive pencil orange poppy fig plum');
    await pause(300);
    await shot(doc.page, 'colours-swatches.png');
    await doc.click(`document.querySelector('[aria-label="Pick color"] [aria-label="orange"]')`);
    await doc.click(`[...document.querySelectorAll('button')].find(each => each.textContent.trim() === 'Done')`);
    const stored = async () => (await docs.json(['read', doc.root, JSON.stringify({ ref: { object: 'enum', id: (await docs.json(['read', doc.root])).enums.find(list => list.name === 'Stage').id } })]));
    assert.ok(await until(async () => JSON.stringify(await stored()).includes('"color":"orange"'), 5000), JSON.stringify(await stored()));
    assert.deepEqual(doc.page.problems, []);
  });

  it('a tab keeps its new name on the page from the moment it is typed', T, async () => {
    const doc = await open('rename', { doc: { markdown: 'First tab.' }, batch: [{ verb: 'create', object: 'file', payload: { name: 'Notes' } }, TABS_AT_LEFT] });
    const names = `[...document.querySelectorAll('[data-tabs-aside] [data-tab-name]')]`;
    const notes = `${names}.find(each => each.textContent === 'Notes')`;
    await doc.sees(notes, 'the tabs are not listed');
    await doc.page.clickTimes(...(await doc.place(notes)), 2);
    await doc.sees(`document.activeElement?.getAttribute('aria-label') === 'Tab name'`, 'the name is not being typed');
    await doc.inDoc(`(() => {
      window.seen = [];
      const look = () => window.seen.push(${names}.map(each => each.textContent).join('|'));
      new window.MutationObserver(look).observe(document.querySelector('[data-tabs-aside]'), { subtree: true, childList: true, characterData: true });
    })()`);
    await doc.page.press('a', { [process.platform === 'darwin' ? 'meta' : 'ctrl']: true, commands: ['selectAll'] });
    await doc.page.type('Plans');
    await doc.page.press('Enter');
    assert.ok(await until(async () => (await docs.json(['read', doc.root])).files.some(file => file.name === 'Plans'), 5000), 'the doc does not have the new name');
    await pause(1000);
    const seen = await doc.inDoc('window.seen');
    assert.ok(seen.some(each => each.endsWith('|Plans')), JSON.stringify(seen));
    assert.deepEqual(seen.filter(each => each.includes('Notes')), [], 'the old name came back for a moment');
    assert.deepEqual(doc.page.problems, []);
  });

  it('the marks at the page edge open for a mouse that moves over them, not for one they appear under', T, async () => {
    const doc = await open('edge', { doc: { markdown: '# One\n\nText.\n\n## Two\n\nText.\n\n## Three\n\nText.' }, batch: [{ verb: 'create', object: 'file', payload: { name: 'Notes' } }, TABS_AT_LEFT] });
    const marks = `document.querySelector('[data-testid="edge-lines-door"]')`;
    const card = `document.querySelector('[data-testid="edge-lines-card"]')`;
    await doc.sees(`document.querySelector('[data-tabs-aside]')`, 'the tabs are not beside the text');
    await doc.size(900);
    const [x, y] = await doc.place(marks);
    await doc.page.hover(600, 600);
    await doc.size(1280);
    await doc.sees(`!${marks} && document.querySelector('[data-tabs-aside]')`, 'the marks stay');
    await doc.page.hover(x, y);
    await doc.size(900);
    await doc.sees(marks, 'no marks');
    await pause(700);
    assert.equal(await doc.inDoc(`!!${card}`), false, 'the list opened under a mouse that lay still');
    await doc.page.hover(x, y + 3);
    await doc.sees(card, 'the list does not open');
    await pause(300);
    await shot(doc.page, 'edge-list.png');
    assert.deepEqual(doc.page.problems, []);
  });

  it('after a click on a theme the text has the keyboard; keys and the panel\u2019s own fields keep it', T, async () => {
    const doc = await open('theme', 'Some words');
    const inText = `document.activeElement?.closest('.doc-text')`;
    const card = id => `document.querySelector('[data-testid="theme-card-${id}"]')`;
    await doc.select('Some words', 10);
    await doc.click(`document.querySelector('[data-testid="pagebar-format"]')`);
    await doc.click(`[...document.querySelectorAll('[data-testid="doc-right-panel"] [role="tab"]')].find(each => each.textContent.trim() === 'Theme')`);
    await doc.click(card('warm'));
    await doc.sees(inText, 'the text has no caret after the click');
    await doc.page.type(' and more');
    await doc.saves(/Some words and more/);
    await doc.inDoc(`${card('warm')}.focus()`);
    await doc.page.press('Enter');
    await pause(300);
    assert.equal(await doc.inDoc(`!!${inText}`), false, 'the keyboard left the panel after Enter');
    assert.deepEqual(doc.page.problems, []);
  });

  it('the toolbar over selected words stays where it is while the selection grows', T, async () => {
    const line = 'Here is a line of plain words that is long enough to select more and more of';
    const doc = await open('toolbar', `Words above.\n\nMore words above.\n\n${line}`);
    const bar = `document.querySelector('[data-selbar=""]')`;
    const left = `${bar} && Math.round(${bar}.getBoundingClientRect().left)`;
    await doc.select(line, 46, 52);
    await doc.sees(bar, 'no toolbar');
    await pause(400);
    const at = await doc.inDoc(left);
    const stood = new Set();
    for (let more = 0; more < 12; more++) {
      await doc.page.press('ArrowRight', { shift: true });
      await pause(60);
      stood.add(await doc.inDoc(left));
    }
    assert.deepEqual([...stood], [at]);
    await shot(doc.page, 'toolbar-grown.png');
    // Words elsewhere: the bar goes there.
    await doc.select('Words above.', 0, 5);
    assert.ok(await until(async () => Math.abs((await doc.inDoc(left)) - at) > 40, 3000), 'the bar did not follow to other words');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a picture without alt text: Edit alt text takes the words at once', T, async () => {
    const doc = await open('alt', `![](data:image/png;base64,${png([30, 90, 200], { width: 120, height: 60 }).toString('base64')})\n\nElsewhere.`);
    await doc.page.rightClick(...(await doc.place(`document.querySelector('.doc-media img')`)));
    await doc.click(menuItem('Edit alt text'));
    await doc.sees(`document.activeElement?.matches('textarea[aria-label="Alt text"]')`, 'the box has no caret');
    await doc.page.type('A blue square');
    await doc.page.press('Enter');
    await doc.saves(/!\[A blue square\]/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('high contrast marks highlights, comments and found words in the system\u2019s colours', T, async () => {
    const doc = await open('contrast', 'A ==marked== word, a word with a remark, and a word to find.\n\n| One | Two |\n| --- | --- |\n| a | b |\n\n```js\nconst total = 12;\n```');
    await docs.json(['comment-add', doc.root, 'Which one?', '--tab', doc.tab, '--on', 'word with a remark']);
    await doc.sees(`document.querySelector('.doc-comment-anchor')`, 'the comment is not marked');
    await doc.page.cdpFrames('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await doc.sees(`window.matchMedia('(forced-colors: active)').matches`, 'no high contrast');
    const colours = `(() => {
      const probe = document.createElement('span');
      probe.style.forcedColorAdjust = 'none';
      document.body.append(probe);
      const said = name => { probe.style.background = name; return getComputedStyle(probe).backgroundColor; };
      const system = { mark: said('Mark'), page: said('Canvas'), highlight: said('Highlight') };
      probe.remove();
      const back = selector => { const each = document.querySelector('.doc-text ' + selector); return each && getComputedStyle(each).backgroundColor; };
      const current = document.querySelector('.doc-text .doc-find-current');
      return { system, mark: back('mark'), comment: back('.doc-comment-anchor'), found: back('.doc-find-match'), current: current && getComputedStyle(current).outlineColor };
    })()`;
    await doc.click(`document.querySelector('.doc-text p')`);
    await doc.page.press('f', { [process.platform === 'darwin' ? 'meta' : 'ctrl']: true });
    await doc.sees(`document.activeElement?.id === 'doc-find-query'`, 'find is not open');
    await doc.page.type('word');
    await doc.sees(`document.querySelectorAll('.doc-text .doc-find-match').length >= 3`, 'nothing found');
    const look = await doc.inDoc(colours);
    assert.notEqual(look.system.mark, look.system.page);
    assert.deepEqual([look.mark, look.comment, look.found, look.current], [look.system.mark, look.system.mark, look.system.mark, look.system.highlight], JSON.stringify(look));
    await shot(doc.page, 'contrast.png');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a right click on several selected cells keeps them selected and offers Merge cells', T, async () => {
    const doc = await open('cells', '| Item | Cost |\n| --- | --- |\n| Pens | 4 |\n| Ink | 9 |');
    const selected = `[...document.querySelectorAll('.doc-text .selectedCell')].map(each => each.textContent).join(' ')`;
    await doc.page.dragMouse(await doc.place(cell('Pens')), await doc.place(cell('9')));
    assert.ok(await until(async () => (await doc.inDoc(selected)) === 'Pens 4 Ink 9', 3000), await doc.inDoc(selected));
    await doc.page.rightClick(...(await doc.place(cell('Ink'))));
    await doc.sees(menuItem('Merge cells'), 'no Merge cells');
    assert.equal(await doc.inDoc(selected), 'Pens 4 Ink 9');
    await doc.click(menuItem('Merge cells'));
    await doc.sees(`document.querySelector('.doc-text td[rowspan="2"][colspan="2"]')`, 'the cells are not one');
    assert.deepEqual(doc.page.problems, []);
  });

  it('after a link is opened from its card, what is typed goes into the text', T, async () => {
    const doc = await open('link-card', 'See [the site](https://example.com/away) for more.');
    await doc.inDoc(`(() => { window.opened = []; window.open = href => { window.opened.push(href); return null; }; })()`);
    // The button is held as long as a person holds it.
    const [x, y] = await doc.place(`document.querySelector('.doc-text a')`);
    await doc.page.dragMouse([x, y], [x, y], { steps: 5 });
    await doc.click(button('Open link'));
    await doc.sees(`!document.querySelector('[data-link-box]')`, 'the card stays');
    assert.deepEqual(await doc.inDoc('window.opened'), ['https://example.com/away']);
    await doc.sees(`document.activeElement?.closest('.doc-text')`, 'the text has no caret');
    await doc.page.press('End');
    await doc.page.type(' Soon');
    await doc.saves(/for more\. Soon/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a doc slow to open says so, and then opens', T, async () => {
    // The page's clock starts seven seconds late, and what it asks of the server takes three.
    const slow = `(() => {
      const now = performance.now.bind(performance), ask = window.fetch.bind(window);
      performance.now = () => now() + 7000;
      window.fetch = (...args) => new Promise(resolve => setTimeout(resolve, 3000)).then(() => ask(...args));
      window.said = [];
      new MutationObserver(() => {
        const line = document.querySelector('#root [role="status"]')?.textContent;
        if (line && window.said.at(-1) !== line) window.said.push(line);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    })();`;
    const doc = await open('slow', 'It opened.', { beforeLoad: slow });
    assert.deepEqual((await doc.inDoc('window.said')).filter(line => line !== 'All changes saved'), ['Opening…', 'Still loading. This may take a moment on slower connections.']);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a folder dropped on the page becomes a tab for each of its documents, in the order a person counts', T, async () => {
    const doc = await open('folder', 'Words to drop on.');
    const folder = path.join(tmpDir('docs-polish-drop'), 'Trip');
    for (const [file, words] of [['Day 10/notes.md', 'Ten'], ['Day 2/notes 10.md', 'Two ten'], ['Day 2/notes 9.md', 'Two nine'], ['Day 2/._notes 9.md', 'Not a note'], ['Day 1.md', 'One']]) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), words);
    }
    const [x, y] = await doc.place(`document.querySelector('.doc-text p')`);
    const data = { items: [], files: [folder], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await doc.page.cdp('Input.dispatchDragEvent', { type, x, y, data });
    const tabs = async () => (await docs.json(['read', doc.root])).files.map(file => file.name).slice(1);
    assert.ok(await until(async () => (await tabs()).length === 4, 10000), JSON.stringify(await tabs()));
    assert.deepEqual(await tabs(), ['Day 1', 'notes 9', 'notes 10', 'notes']);
    assert.deepEqual(doc.page.problems, []);
  });

  const table = `document.querySelector('.doc-text > .tableWrapper > table')`;
  const drawn = `(table => ({
    width: table.offsetWidth,
    over: table.parentElement.scrollWidth - table.parentElement.clientWidth,
    columns: [...table.rows[0].cells].map(each => Math.round(each.getBoundingClientRect().width)),
    lines: Object.fromEntries([...table.querySelectorAll('p')].map(p => {
      const range = document.createRange();
      range.selectNodeContents(p);
      return [p.textContent, new Set([...range.getClientRects()].map(box => Math.round(box.top))).size];
    })),
  }))(${table})`;

  it('on a small page a table folds its short phrases before it has to scroll, and never a date or a word', T, async () => {
    const doc = await open('folds', ['Words above the table, enough of them to show how wide the text is on this page.', '', '| Owner | Status | Next step | Due | Risk | Region |', '| --- | --- | --- | --- | --- | --- |',
      '| Ann Lee | Not started | Ask legal | May 4 | Very low | North west |', '| Bo Kim | In review | Send draft | Jun 12 | Quite high | South east |'].join('\n'));
    const wide = await doc.inDoc(drawn);
    assert.deepEqual([...new Set(Object.values(wide.lines))], [1], JSON.stringify(wide.lines));
    await doc.size(560);
    assert.ok(await until(async () => (await doc.inDoc(drawn)).lines['Not started'] === 2, 5000), JSON.stringify(await doc.inDoc(drawn)));
    const small = await doc.inDoc(drawn);
    assert.equal(small.over, 0, JSON.stringify(small));
    assert.deepEqual([small.lines['May 4'], small.lines['Jun 12'], small.lines.Region], [1, 1, 1]);
    await shot(doc.page, 'table-folded.png');
    // With the caret in it, it stays as it is.
    await doc.click(cell('Ask legal'));
    await pause(400);
    assert.deepEqual((await doc.inDoc(drawn)).columns, small.columns);
    // Where not even that fits, the table scrolls with its cells whole.
    await doc.inDoc(`document.activeElement.blur()`);
    await doc.size(390);
    assert.ok(await until(async () => (await doc.inDoc(drawn)).over > 40, 5000), JSON.stringify(await doc.inDoc(drawn)));
    await doc.size(1280);
    assert.ok(await until(async () => (await doc.inDoc(drawn)).width === wide.width, 5000), JSON.stringify(await doc.inDoc(drawn)));
    assert.deepEqual(doc.page.problems, []);
  });

  it('beside comment markers a wide table is drawn in before it has to scroll, in a window of any width', T, async () => {
    const line = Array.from({ length: 7 }, (_, at) => `Words of column ${at + 1} long enough to fold`).join(' | ');
    const doc = await open('markers', ['Words above the table, enough of them to show how wide the text is on this page.', '', `| ${line} |`, `|${' --- |'.repeat(7)}`, `| ${line} |`].join('\n'));
    await doc.size(900);
    await pause(400);
    const scrolls = await doc.inDoc(drawn);
    assert.ok(scrolls.over > 0, `it fits without the markers: ${JSON.stringify(scrolls)}`);
    assert.equal((await docs.run(['comment-add', doc.root, 'Is this right?', '--on', 'Words above the table'])).code, 0);
    await doc.sees(`document.querySelector('[data-doc-scroll]').dataset.marginColumn === 'icons'`, 'no markers beside the page');
    assert.ok(await until(async () => (await doc.inDoc(drawn)).over === 0, 5000), JSON.stringify(await doc.inDoc(drawn)));
    await shot(doc.page, 'table-beside-markers.png');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a long word typed in a narrow column of a full table widens the column instead of breaking', T, async () => {
    const long = 'words that go on and on and on, for quite a while, over there';
    const doc = await open('long-word', ['Words above.', '', '| Name | What | Where | Why |', '| --- | --- | --- | --- |', `| Ann | Some ${long} | More ${long} | Even more ${long} |`, '| Bob or so on it | a | b | c |'].join('\n'));
    const [first] = (await doc.inDoc(drawn)).columns;
    await doc.click(cell('Bob or so on it'));
    await doc.page.press('End');
    await doc.sees(`document.querySelector('.tableWrapper[data-fit-lock]')`, 'the columns are not held');
    await doc.page.type(' internationalization');
    const text = 'Bob or so on it internationalization';
    const word = `(() => {
      const node = ${cell(text)}?.firstChild;
      if (!node) return null;
      const range = document.createRange();
      range.setStart(node, 16);
      range.setEnd(node, node.data.length);
      return range.getClientRects().length;
    })()`;
    assert.ok(await until(async () => (await doc.inDoc(word)) === 1, 5000), `the word is on ${await doc.inDoc(word)} lines`);
    const widened = await doc.inDoc(drawn);
    assert.ok(widened.columns[0] > first + 20, `${first} to ${widened.columns[0]}`);
    // From there on the columns are held again.
    await doc.page.type(' and so on');
    await pause(300);
    assert.deepEqual((await doc.inDoc(drawn)).columns, widened.columns);
    await shot(doc.page, 'table-long-word.png');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a person who has begun to write is no longer shown how to see a whole table', T, async () => {
    const columns = Array.from({ length: 20 }, (_, index) => `Measurement ${index + 1}`);
    const doc = await open('no-tip', ['First line.', '', 'Second line.', '', 'Third line.', '', 'Fourth line.', '', `| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`, `| ${columns.map(() => 'x').join(' | ')} |`].join('\n'), { settle: 0 });
    await doc.select('First line.', 11);
    // Pasted or spoken words come without a key.
    await doc.page.cdp('Input.insertText', { text: ' More' });
    await doc.saves(/First line\. More/);
    await pause(4000);
    assert.equal(await doc.inDoc(`!!document.querySelector('[data-testid="table-tip"]')`), false, 'the tip came up');
    assert.equal(await doc.inDoc(`window.localStorage.getItem('open-artifacts.docs.table-tip-done')`), null);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a link to a tab of the doc that is open, or to that doc by its own address, stays in it', T, async () => {
    const work = tmpDir('docs-polish-self');
    const root = path.join(work, 'doc');
    const born = await docs.json(['create', root, JSON.stringify({ name: 'Self', doc: { markdown: 'First words.' } })]);
    const daemon = await startDocsDaemon({ root: path.join(work, 'daemon'), work, env: { OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${await freePort()}` } });
    try {
      const id = await daemon.adopt(root);
      const { origin } = new URL(JSON.parse(fs.readFileSync(path.join(daemon.home, 'daemon.json'), 'utf8')).url);
      const address = `${origin}/a/${id}`;
      await docs.json(['update', root, JSON.stringify({ tab: born.lids.f, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: `[this doc](open-artifacts://artifact/${id}), [its tab](${address}#${born.lids.f}), [its page](${address}) and [another](${origin}/a/art_0000000000)` } }] })]);
      const page = await browser.load(address, { ready: `document.querySelector('.doc-text a')`, ignore: [/\/favicon\.ico$/, /art_0000000000/] });
      const opened = async () => (await page.evaluateAll('window.opened')).find(Array.isArray);
      await page.evaluateAll(`if (document.querySelector('.doc-text')) { window.opened = []; window.open = href => { window.opened.push(href); return null; }; }`);
      const corner = await page.evaluate(`(box => [box.x, box.y])(document.querySelector('iframe').getBoundingClientRect())`);
      for (const words of ['this doc', 'its tab', 'its page', 'another']) {
        const within = (await page.evaluateAll(`(box => box && [box.x + box.width / 2, box.y + box.height / 2])([...document.querySelectorAll('.doc-text a')].find(each => each.textContent === ${JSON.stringify(words)})?.getBoundingClientRect())`)).find(Boolean);
        const [x, y] = [corner[0] + within[0], corner[1] + within[1]];
        for (const type of ['mousePressed', 'mouseReleased']) await page.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers: process.platform === 'darwin' ? 4 : 2 });
        await pause(400);
      }
      assert.deepEqual(await opened(), [address, `${origin}/a/art_0000000000`]);
      assert.equal(await page.evaluate('location.pathname'), `/a/${id}`);
    } finally {
      await daemon.stop();
    }
  });
});

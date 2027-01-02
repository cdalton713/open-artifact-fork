// Saving a doc with pictures from its page, in Chrome: Markdown takes them along in a zip, or goes alone when the person
// wants one file or the zip can't be made; a chart goes as a picture of it; a PDF says it stopped a moving picture. And a
// link that could not be copied says what to do.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { filesIn, nextDownload, zipNames } from './lib/downloads.mjs';
import { chromeSkip, focusTaken } from './lib/editor.mjs';
import { pickExport } from './lib/export-panel.mjs';
import { png, until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));

const STILL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
/** Its one frame shown twice. */
const MOVING = Buffer.concat([STILL.subarray(0, -1), STILL.subarray(19)]);
const DRAWING = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="teal"/></svg>');
const PICTURE = /^images\/image-[0-9a-f]{16}\.png$/;

describe('docs in Chrome: exports with pictures', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser, saves, seen;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    const home = tmpDir('docs-export-pictures-home');
    saves = path.join(home, 'Downloads');
    fs.mkdirSync(saves);
    seen = filesIn(saves);
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-export-pictures-state'), 'state'), HOME: home, OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1200, height: 900 });
    await browser.downloadsTo(saves);
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** A doc of what `write` answers, given a way to store a picture and the ids of what `batch` made; open. */
  async function open(name, write, batch = []) {
    const root = path.join(tmpDir(`docs-export-pictures-${name.replaceAll(' ', '-')}`), 'doc');
    const files = tmpDir(`docs-export-pictures-${name.replaceAll(' ', '-')}-files`);
    const stored = async (file, bytes) => {
      fs.writeFileSync(path.join(files, file), bytes);
      return `blob/${/\/_blob\/([0-9a-f]+)/.exec((await docs.run(['upload', root, path.join(files, file)])).stdout)[1]}`;
    };
    const { lids } = await docs.json(['create', root, JSON.stringify({ name, batch, doc: { markdown: '# Top' } })]);
    const tab = lids.f;
    await docs.json(['update', root, JSON.stringify({ tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: await write(stored, lids) }] })]);
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')`, ignore: [/\/favicon\.ico$/] });
    const inDoc = expression => page.evaluate(`((document, window) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
    /** The middle of an element, once it stays where it is. */
    const middleOf = async (element, what) => {
      const place = `(() => {
        const button = ${element};
        if (!button) return null;
        const outer = window.frameElement.getBoundingClientRect(), box = button.getBoundingClientRect();
        return [Math.round(outer.x + box.x + box.width / 2), Math.round(outer.y + box.y + box.height / 2)];
      })()`;
      let last = null;
      assert.ok(await until(async () => {
        const at = await inDoc(place);
        const rests = at !== null && String(at) === String(last);
        last = at;
        return rests;
      }, 10000), `not there: ${what}`);
      return last;
    };
    // Every notice from now on: one stays for a few seconds, which waiting for its file may take.
    await inDoc(`(() => {
      const said = window.noticesSaid = [];
      const look = () => {
        for (const toast of document.querySelectorAll('[data-toast]')) {
          const words = toast.innerText.replace(/\\s+/g, ' ').trim();
          if (words && !said.includes(words)) said.push(words);
        }
      };
      new window.MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    })()`);
    const toasts = () => inDoc('window.noticesSaid');
    return {
      page,
      root,
      tab,
      inDoc,
      /** A notice said all of `words`. */
      says: async (...words) => assert.ok(await until(async () => (await toasts()).some(said => words.every(word => said.includes(word))), 10000), `not said: ${words.join(' + ')}; there is: ${JSON.stringify(await toasts())}`),
      neverSaid: async words => assert.deepEqual((await toasts()).filter(said => said.includes(words)), []),
      hover: async (element, what) => page.hover(...await middleOf(element, what)),
      async click(element, what) {
        await page.click(...await middleOf(element, what));
        await focusTaken(page);
      },
    };
  }

  async function saved(ending) {
    const file = await nextDownload(saves, seen, 60000);
    assert.ok(file, `nothing saved in ${saves}`);
    assert.ok(file.name.endsWith(ending), `saved ${file.name}`);
    return file;
  }

  const partOf = (file, name) => execFileSync('unzip', ['-p', file.path, name], { maxBuffer: 1 << 26 });
  const SINGLE = `[...document.querySelectorAll('[data-toast] button')].find(button => button.textContent.trim() === 'Save a single file')`;

  it('Markdown takes its pictures along in a zip, each once, and one press saves the words alone', T, async () => {
    const [red, blue] = [png([200, 30, 30], { width: 60, height: 40 }), png([30, 60, 200], { width: 60, height: 40 })];
    const doc = await open('Field notes', async stored => {
      const [north, south, plan] = [await stored('north.png', red), await stored('south.png', blue), await stored('plan.svg', DRAWING)];
      return { markdown: `![North](${north})\n\n| View | Picture |\n| --- | --- |\n| front | ![Door](${north}) |\n\n![Again](${north})\n\n![South](${south})\n\n![Floor plan](${plan})` };
    });
    await pickExport(doc.page, 'Markdown');
    const zip = await saved('.zip');
    assert.equal(zip.name, 'Field notes.zip');
    const [text, ...pictures] = zipNames(zip.bytes);
    assert.equal(text, 'Field notes.md');
    assert.equal(pictures.length, 2, String(pictures));
    assert.ok(pictures.every(name => PICTURE.test(name)), String(pictures));
    assert.deepEqual(pictures.map(name => partOf(zip, name)).sort(Buffer.compare), [red, blue].sort(Buffer.compare));
    const words = partOf(zip, text).toString();
    const north = pictures.find(name => partOf(zip, name).equals(red));
    assert.equal(words.split(`](${north})`).length - 1, 3, words);
    assert.match(words, /^Floor plan$/m);
    await doc.says('Exported as Markdown without 1 image', 'Its file type couldn\'t be exported.', 'Saved as 3 files in a ZIP file because a single file would leave out some images or charts.');

    await doc.click(SINGLE, 'Save a single file');
    const alone = await saved('.md');
    assert.equal(alone.name, 'Field notes.md');
    assert.doesNotMatch(alone.bytes.toString(), /images\/|blob\//);
    assert.match(alone.bytes.toString(), /^South$/m);
    await doc.says('Exported as Markdown without 5 images', 'They were left out so the export could finish.');
    assert.match((await docs.run(['export', doc.root])).stdout, /!\[North\]\(blob\/[0-9a-f]+\)/, 'the command keeps the doc’s own addresses');
    assert.deepEqual(doc.page.problems, []);
  });

  it('Markdown without a picture is one file, with nothing more to press', T, async () => {
    const doc = await open('Plain words', async () => ({ markdown: 'Only words, **here**.' }));
    await pickExport(doc.page, 'Markdown');
    const file = await saved('.md');
    assert.match(file.bytes.toString(), /Only words, \*\*here\*\*\./);
    await doc.says('Exported as Markdown');
    await doc.neverSaid('Save a single file');
  });

  it('a chart goes along as a picture of it', T, async () => {
    const chart = { definition: { kind: 'chart', source: 'rows', title: 'Orders', axes: { x: [{ type: 'band', column: 'name' }] }, marks: [{ type: 'bar', y: 'value' }] }, sources: { rows: { kind: 'data', data: [{ name: 'North', value: 20 }, { name: 'South', value: 35 }] } } };
    const doc = await open(
      'Quarter',
      async (_stored, lids) => ({ markdown: 'The orders:\n\n<?oa block c?>\n\nThat is all.', blocks: { c: { type: 'embed', ref: `node/${lids.c}` } } }),
      [{ verb: 'create', object: 'node', engine: 'widget', $lid: 'c', payload: { parent: { object: 'file', id: '$lid:f' }, visual: chart } }],
    );
    await pickExport(doc.page, 'Markdown');
    const zip = await saved('.zip');
    const [text, picture, ...rest] = zipNames(zip.bytes);
    assert.match(picture, /^images\/chart-[0-9a-f]{16}\.png$/);
    assert.deepEqual(rest, []);
    assert.ok(partOf(zip, text).toString().includes(`![Orders](${picture})`));
    assert.ok(partOf(zip, picture).length > 1000, 'the picture is empty');
    await doc.says('Exported as Markdown', 'Saved as 2 files in a ZIP file');
  });

  it('a zip that can’t be made leaves its pictures out and says so', T, async () => {
    const doc = await open('Too much', async stored => ({ markdown: `![Yard](${await stored('yard.png', png([90, 160, 60]))})\n\nBelow it.` }));
    for (const where of ['window', `document.querySelector('iframe[name="open-artifacts-shell"]').contentWindow`]) {
      await doc.page.evaluate(`(target => {
        const real = target.fetch;
        target.fetch = (address, init) => String(address?.url ?? address).includes('pictures=1')
          ? Promise.resolve(new target.Response(JSON.stringify({ code: 'too_large', message: 'too large' }), { status: 413, headers: { 'content-type': 'application/json' } }))
          : real.call(target, address, init);
      })(${where})`);
    }
    await pickExport(doc.page, 'Markdown');
    assert.match((await saved('.md')).bytes.toString(), /^Yard$/m);
    await doc.says('Exported as Markdown without 1 image', 'It was left out so the export could finish.');
    await doc.neverSaid('Save a single file');
  });

  it('a PDF says that a moving picture stands still in it', T, async () => {
    const doc = await open('Moves', async stored => ({ markdown: `![Spin](${await stored('spin.gif', MOVING)})\n\n![Dot](${await stored('dot.gif', STILL)})` }));
    await pickExport(doc.page, 'PDF · A4');
    await saved('.pdf');
    await doc.says('Exported as a PDF', '1 GIF was exported as a still image.');
  });

  it('a tab’s link that can’t be copied says whether to try again or to refresh', T, async () => {
    const doc = await open('Two tabs', async () => ({ markdown: 'First tab.' }), [
      { verb: 'create', object: 'file', payload: { name: 'Second' } },
      { verb: 'update', object: 'project', payload: { kind: 'patch', patch: [{ op: 'set', path: ['display', 'tabsLocation'], value: 'left' }] } },
    ]);
    const more = `document.querySelector('[data-tabs-aside] button[aria-label="More actions for Second"]')`;
    // The row shows its dots, and takes a press on them, under the mouse.
    const row = `${more}?.closest('[data-tab-line]')`;
    const copyLink = async () => {
      await doc.hover(row, 'the row of the second tab');
      await doc.click(more, 'More actions for Second');
      await doc.click(`[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.trim() === 'Copy link')`, 'Copy link');
    };
    const refused = page => `Object.defineProperty(${page}.navigator, 'clipboard', { configurable: true, value: { write: () => Promise.reject(new ${page}.DOMException('no', 'NotAllowedError')), writeText: () => Promise.reject(new ${page}.DOMException('no', 'NotAllowedError')) } }) && null`;
    // Refused to the editor and to the page around it, which copies for the editor where it may.
    await doc.inDoc(refused('window'));
    await doc.inDoc(refused('window.parent'));
    await copyLink();
    await doc.says('Couldn’t copy the link. Try again in a moment.', `#`);
    await doc.inDoc(`Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined }) && null`);
    await copyLink();
    await doc.says('Couldn’t copy the link. Refresh the page, then try again.', `#`);
  });
});

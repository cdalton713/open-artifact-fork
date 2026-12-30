// Deck import through the installed editor, including interrupted writes and reopening the files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { packZip } from '@openartifactsai/wasm-export';
import { crashes, findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const rels = (...entries) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id, type, target]) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const position = (y) => `<a:xfrm><a:off x="635000" y="${y}"/><a:ext cx="10922000" cy="762000"/></a:xfrm>`;
const shape = (id, text, geometry = '', placeholder = '') => `<p:sp>
  <p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr>
  <p:spPr>${geometry}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody>
</p:sp>`;
const title = '<p:ph type="title" idx="0"/>';
const effect = (id, trigger, kind, ms) => `<p:par><p:cTn nodeType="${trigger}" presetClass="${kind}" presetID="10">
  <p:stCondLst><p:cond delay="150"/></p:stCondLst>
  <p:childTnLst><p:animEffect transition="${kind === 'entr' ? 'in' : 'out'}" filter="fade"><p:cBhvr>
    <p:cTn dur="${ms}"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl>
  </p:cBhvr></p:animEffect></p:childTnLst>
</p:cTn></p:par>`;

async function presentation(label = 'Budget', count = 2, configure) {
  const pages = Array.from({ length: count }, (_, i) => i + 1);
  const parts = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId r:id="master"/></p:sldMasterIdLst>
      <p:sldIdLst>${pages.map(n => `<p:sldId id="${255 + n}" r:id="s${n}"/>`).join('')}</p:sldIdLst>
      <p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(['master', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ...pages.map(n => ['s' + n, 'slide', `slides/slide${n}.xml`])),
    'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${ns}><p:cSld>
      <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FAEEDF"/></a:solidFill></p:bgPr></p:bg>
      <p:spTree>${shape(12, 'Finance team', position(5500000))}${shape(13, 'Master prompt', position(635000), title)}</p:spTree>
      </p:cSld><p:sldLayoutIdLst><p:sldLayoutId r:id="layout"/></p:sldLayoutIdLst></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(['layout', 'slideLayout', '../slideLayouts/layout.xml']),
    'ppt/slideLayouts/layout.xml': `<p:sldLayout ${ns}><p:cSld name="Team update"><p:spTree>
      ${shape(9, 'Quarterly update', position(4450000))}${shape(10, 'Your heading', '', title)}
      </p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/layout.xml.rels': rels(['master', 'slideMaster', '../slideMasters/slideMaster1.xml']),
    'ppt/notesSlides/notes1.xml': `<p:notes ${ns}><p:cSld><p:spTree>${shape(3, 'Reminder ' + 'x'.repeat(4100), '', '<p:ph type="body"/>')}</p:spTree></p:cSld></p:notes>`,
  };
  for (const n of pages) {
    parts[`ppt/slides/slide${n}.xml`] = `<p:sld ${ns}><p:cSld><p:spTree>
      ${shape(2, label + ' ' + n, '', title)}
      ${shape(3, 'Forecast', position(2100000))}${shape(4, 'Revenue', position(3200000))}
      </p:spTree></p:cSld><p:transition advTm="4500"><p:pull dir="l"/></p:transition>
      <p:timing><p:tnLst><p:seq><p:cTn nodeType="mainSeq"><p:childTnLst>
      ${effect(3, 'clickEffect', 'entr', 600)}${effect(4, 'withEffect', 'entr', 700)}${effect(3, 'clickEffect', 'exit', 350)}
      </p:childTnLst></p:cTn></p:seq></p:tnLst></p:timing></p:sld>`;
    parts[`ppt/slides/_rels/slide${n}.xml.rels`] = rels(['layout', 'slideLayout', '../slideLayouts/layout.xml'],
      ...(n === 1 ? [['notes', 'notesSlide', '../notesSlides/notes1.xml'], ['comment', 'comments', '../comments/comment.xml']] : []));
  }
  configure?.(parts);
  return Buffer.from(await packZip(Object.entries(parts).map(([name, data]) => ({ name, data })))).toString('base64');
}

const picker = 'input[type="file"][accept*=".pptx"]';
const thumbnails = '[data-open-artifacts-thumbs] [data-slide-index]';
const choose = (page, bytes, name = 'update.pptx') => page.evaluate(`(() => {
  const input = document.querySelector('${picker}');
  const transfer = new DataTransfer();
  transfer.items.add(new File([Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0))], '${name}'));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const loaded = n => `document.querySelectorAll('${thumbnails}').length === ${n}`;

describe('slides file import', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, home;
  before(async () => {
    home = tmpDir('slides-import-home');
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-import-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  async function emptyDeck(t, lang = 'en') {
    const root = tmpDir('slides-import');
    const opened = await run.json(['open', root, '--type', 'slides', '--json']);
    const url = new URL('index.html?lang=' + lang, opened.url).href;
    const tabs = new Set();
    t.after(async () => {
      for (const tab of tabs) await tab.close();
      await run.run(['stop', root]);
    });
    const open = async ready => {
      const tab = await browser.load(url, { ready });
      tabs.add(tab);
      return tab;
    };
    const page = await open(`!!document.querySelector('${picker}')`);
    const read = name => fs.readFileSync(path.join(root, 'project', name), 'utf8');
    return { page, root, open, read, index: () => JSON.parse(read('deck.json')), close: async tab => { tabs.delete(tab); await tab.close(); } };
  }

  it('keeps an empty deck intact on invalid PDF and protected Office files, then lets the reader retry', async t => {
    const { page, index } = await emptyDeck(t);
    const before = index();
    await choose(page, Buffer.from('broken PDF').toString('base64'), 'bad.pdf');
    assert.ok(await page.waitFor(`document.body.innerText.includes('It may be damaged.')`));
    await choose(page, Buffer.from('d0cf11e0a1b11ae1', 'hex').toString('base64'));
    assert.ok(await page.waitFor(`document.body.innerText.includes('That file has a password.')`));
    assert.deepEqual(index(), before);
    await choose(page, await presentation());
    assert.ok(await page.waitFor(loaded(2)));
  });

  async function importDetails(page, label = 'Details') {
    const button = `[...document.querySelectorAll('[data-toast] button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    assert.ok(await page.waitFor(`!!${button}`), 'missing import summary');
    await page.evaluate(`(${button}).click()`);
    assert.ok(await page.waitFor(`!!document.querySelector('[role="dialog"] li')`));
    return page.evaluate(`[...document.querySelectorAll('[role="dialog"] li')].map(li => li.textContent).join('\\n')`);
  }

  it('uses localized loss notes and keeps the original slide text in a Chinese editor', async t => {
    const { page, read, index } = await emptyDeck(t, 'zh-Hans');
    await choose(page, await presentation());
    assert.ok(await page.waitFor(loaded(2)));
    const summary = await importDetails(page, '\u8be6\u60c5');
    assert.ok(summary.includes('\u90e8\u5206\u6f14\u8bb2\u8005\u5907\u6ce8\u88ab\u622a\u77ed\u6216\u7701\u7565'));
    assert.ok(summary.includes('\u6a21\u677f\u7684\u6807\u5fd7\u548c\u5f62\u72b6\u5df2\u590d\u5236\u5230\u5404\u9875'));
    assert.match(read('slides/' + index().order[0] + '.html'), /Budget 1/);
  });

  it('keeps the deck empty if the page image cannot upload, then retries without a secure context', async t => {
    const { page, index } = await emptyDeck(t);
    const { data } = await page.cdp('Page.printToPDF', { printBackground: true });
    await page.evaluate(`(() => {
      const native = window.fetch.bind(window);
      Object.defineProperty(crypto, 'subtle', { value: undefined });
      window.blockUpload = true;
      window.fetch = (input, init) => window.blockUpload && String(input.url ?? input).includes('/_api/assets')
        ? Promise.resolve(new Response('{}', { status: 413 })) : native(input, init);
    })()`);
    await choose(page, data, 'print.pdf');
    assert.ok(await page.waitFor(`document.body.innerText.includes('Couldn\u2019t import that file.')`, 8000));
    assert.deepEqual(index().order, []);
    await page.evaluate('window.blockUpload = false');
    await choose(page, data, 'print.pdf');
    assert.ok(await page.waitFor(loaded(1), 8000));
    assert.equal(index().order.length, 1);
  });

  it('imports a PDF page with its text and picture, then reopens it', async t => {
    const { page, open, index, read } = await emptyDeck(t);
    const { data } = await page.cdp('Page.printToPDF', { printBackground: true });
    await choose(page, data, 'print.pdf');
    assert.ok(await page.waitFor(loaded(1), 12000), await page.evaluate('document.body.innerText.slice(-450)'));
    const html = read('slides/' + index().order[0] + '.html');
    assert.match(html, /<img[^>]+_blob/);
    assert.match(html, /Import PowerPoint or PDF/);
    const reopened = await open(loaded(1));
    assert.ok(await reopened.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"] img')?.naturalWidth > 0`));
    assert.deepEqual(await crashes(reopened), []);
  });

  it('inherits master geometry and decorations, then inserts a slide from the saved layout', async t => {
    const { page, open, index, read, root } = await emptyDeck(t);
    await choose(page, await presentation());
    assert.ok(await page.waitFor(loaded(2), 8000), await page.evaluate('document.body.innerText'));
    const deck = index();
    const html = read('slides/' + deck.order[0] + '.html');
    assert.match(html, /Budget 1/);
    assert.match(html, /Finance team/);
    assert.match(html, /Quarterly update/);
    assert.match(html, /#faeedf/i);
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    assert.doesNotMatch(html, /Master prompt|Your heading/);
    assert.equal(deck.layouts.length, 1);
    assert.equal(deck.layouts[0].name, 'Team update');
    const template = read('layouts/' + deck.layouts[0].id + '.html');
    assert.match(template, /Finance team/);
    assert.doesNotMatch(template, /Budget 1/);
    const tab = await open(loaded(2));
    await tab.evaluate(`document.querySelector('button[aria-label="Add slide"]').click()`);
    const option = `[...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes('Team update'))`;
    assert.ok(await tab.waitFor(`!!${option}`));
    await tab.evaluate(`(${option}).click()`);
    assert.ok(await tab.waitFor(loaded(3)));
    assert.ok(await until(() => index().order.length === 3));
    const added = index().order.find(id => !deck.order.includes(id));
    // The index is written before the slide's own file.
    assert.ok(await until(() => fs.existsSync(path.join(root, 'project/slides', added + '.html'))), 'the new slide has no file');
    assert.match(read('slides/' + added + '.html'), /Quarterly update/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('uses the master\u2019s own theme, scales grouped content and retains text formatting', async t => {
    const { page, index, read, root } = await emptyDeck(t);
    const source = await presentation('Results', 2, parts => {
      const theme = color => `<a:theme ${ns}><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="${color}"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
      parts['ppt/theme/theme1.xml'] = theme('FFFFFF');
      parts['ppt/theme/theme2.xml'] = theme('432AAA');
      parts['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = rels(
        ['layout', 'slideLayout', '../slideLayouts/layout.xml'], ['colors', 'theme', '../theme/theme2.xml']);
      parts['ppt/slideMasters/slideMaster1.xml'] = parts['ppt/slideMasters/slideMaster1.xml']
        .replace('<a:srgbClr val="FAEEDF"/>', '<a:schemeClr val="accent1"/>');
      const grouped = shape(23, 'Growth', '<a:xfrm><a:off x="1000" y="0"/><a:ext cx="3000" cy="1200"/></a:xfrm>')
        .replace('<a:r>', '<a:r><a:rPr baseline="30000" strike="sngStrike"><a:highlight><a:srgbClr val="FFFF00"/></a:highlight></a:rPr>')
        .replace('<a:bodyPr/>', '<a:bodyPr numCol="2" spcCol="152400"/>');
      parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml'].replace('</p:spTree>', `<p:grpSp><p:grpSpPr>
        <a:xfrm><a:off x="635000" y="1270000"/><a:ext cx="6350000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="10000" cy="2000"/></a:xfrm>
        </p:grpSpPr>${grouped}</p:grpSp></p:spTree>`);
    });
    await choose(page, source);
    assert.ok(await page.waitFor(loaded(2)));
    const html = read('slides/' + index().order[0] + '.html');
    assert.match(html, /background:#432aaa/i);
    assert.match(html, /left:200px;top:200px;width:300px;height:120px/);
    assert.match(html, /data-columns="2 24"/);
    assert.match(html, /<sup>/);
    assert.match(html, /line-through/);
    assert.match(html, /#ffff00/i);
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
  });

  it('uses the theme fonts, preserves mixed runs and names unavailable fonts in Details', async t => {
    const { page, index, read, root } = await emptyDeck(t);
    const source = await presentation('Fonts', 1, parts => {
      parts['ppt/theme/theme1.xml'] = `<a:theme ${ns}><a:themeElements><a:fontScheme>
        <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
        <a:minorFont><a:latin typeface="Missing Sans"/></a:minorFont>
      </a:fontScheme></a:themeElements></a:theme>`;
      parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml']
        .replace('<a:r>', '<a:r><a:rPr b="true"><a:latin typeface="+mj-lt"/></a:rPr>')
        .replace('</a:r>', '</a:r><a:r><a:rPr i="true"><a:latin typeface="+mn-lt"/></a:rPr><a:t>Revenue</a:t></a:r>' +
          '<a:r><a:rPr><a:latin typeface="Courier New"/></a:rPr><a:t>123</a:t></a:r>');
    });
    await choose(page, source);
    assert.ok(await page.waitFor(loaded(1)));
    const html = read('slides/' + index().order[0] + '.html');
    assert.match(html, /font-family:Georgia/);
    assert.match(html, /font-family:Arial/);
    assert.match(html, /Courier New/);
    assert.match(html, /<strong>|<b>/);
    assert.match(html, /<em>|<i>/);
    assert.match(await importDetails(page), /The font \u201cMissing Sans\u201d is replaced by Arial$/m);
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
  });

  it('lists review text by page in Details without writing private comments into the deck', async t => {
    const { page, read, index } = await emptyDeck(t);
    const source = await presentation('Results', 2, parts => {
      parts['ppt/commentAuthors.xml'] = `<p:cmAuthorLst ${ns}><p:cmAuthor id="7" name="Sam"/></p:cmAuthorLst>`;
      parts['ppt/_rels/presentation.xml.rels'] = parts['ppt/_rels/presentation.xml.rels'].replace('</Relationships>',
        '<Relationship Id="cmAuthors" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors" Target="commentAuthors.xml"/></Relationships>');
      parts['ppt/comments/comment.xml'] = `<p:cmLst ${ns}>
        <p:cm authorId="7"><p:text>Private review</p:text></p:cm>
        <p:cm authorId="17"><p:txBody><a:p><a:r><a:t>First line</a:t></a:r></a:p>
          <a:p><a:r><a:t>&lt;b&gt;Second&lt;/b&gt;</a:t></a:r></a:p></p:txBody></p:cm></p:cmLst>`;
    });
    await choose(page, source);
    assert.ok(await page.waitFor(loaded(2)));
    const report = await importDetails(page);
    assert.match(report, /Slide 1, Sam: \u201cPrivate review\u201d/);
    assert.match(report, /Slide 1: \u201cFirst line\n<b>Second<\/b>\u201d/);
    const deck = index();
    const paths = ['deck.json', ...deck.order.map(id => 'slides/' + id + '.html'),
      ...deck.layouts.map(item => 'layouts/' + item.id + '.html')];
    for (const path of paths) assert.doesNotMatch(read(path), /Private review|First line|Second/);
    assert.deepEqual(await crashes(page), []);
  });

  it('keeps object steps, transition duration and page timer across a PowerPoint download and reimport', async t => {
    const first = await emptyDeck(t);
    const src = await presentation('Budget', 2, parts => {
      parts['ppt/slides/slide2.xml'] = parts['ppt/slides/slide2.xml'].replace('advTm="4500"',
        'advTm="4500" xmlns:fx="http://schemas.microsoft.com/office/powerpoint/2010/main" fx:dur="1450"');
    });
    await choose(first.page, src);
    assert.ok(await first.page.waitFor(loaded(2)));
    const page = await first.open(loaded(2));
    const dir = path.join(home, 'Downloads');
    fs.mkdirSync(dir, { recursive: true });
    await browser.downloadsTo(dir);
    await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
    const pptx = `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'PowerPoint, basic fonts')`;
    assert.ok(await page.waitFor(`!!${pptx}`));
    await page.evaluate(`(${pptx}).click()`);
    const file = () => fs.readdirSync(dir).find(name => name.endsWith('.pptx'));
    assert.ok(await until(file, 20000));
    const second = await emptyDeck(t);
    await choose(second.page, fs.readFileSync(path.join(dir, file())).toString('base64'));
    assert.ok(await second.page.waitFor(loaded(2)));
    for (const deck of [first, second]) {
      const html = deck.read('slides/' + deck.index().order[0] + '.html');
      assert.match(html, /data-transition-style="uncover left 1450ms"/);
      assert.match(html, /data-advance="4.5s"/);
      assert.match(html, /leaves:2;duration:600ms;delay:150ms/);
      assert.match(html, /with:true;duration:700ms/);
      assert.match(html, /Forecast/);
    }
    const checked = await run.run(['check', second.root]);
    assert.equal(checked.code, 0, checked.stdout);
    assert.deepEqual(await crashes(second.page), []);
  });

  async function showHere(page) {
    await page.evaluate(`document.querySelector('button[aria-label="Ways to present"]').click()`);
    const item = `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.startsWith('This window'))`;
    assert.ok(await page.waitFor(`!!${item}`));
    await page.evaluate(`(${item}).click()`);
  }

  it('resolves object links to later PowerPoint slides and follows them while presenting', async t => {
    const { page, read, index } = await emptyDeck(t);
    await choose(page, await presentation('Review', 3, parts => {
      const file = 'ppt/slides/slide1.xml';
      parts[file] = parts[file].replace('<p:cNvPr id="2" name="Shape 2"/>',
        '<p:cNvPr id="2" name="Shape 2"><a:hlinkClick r:id="jump" action="ppaction://hlinksldjump"/></p:cNvPr>');
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(['layout', 'slideLayout', '../slideLayouts/layout.xml'],
        ['jump', 'slide', 'slide3.xml']);
    }));
    assert.ok(await page.waitFor(loaded(3), 8000));
    const deck = index();
    assert.ok(read('slides/' + deck.order[0] + '.html').includes('data-href="#' + deck.order[2] + '"'));
    await showHere(page);
    const paragraph = text => `[...document.querySelectorAll('[data-open-artifacts-mode="present"] p')].find(p => p.textContent === '${text}')`;
    assert.ok(await page.waitFor(`!!${paragraph('Review 1')}`));
    await page.evaluate(`(${paragraph('Review 1')}).click()`);
    assert.ok(await page.waitFor(`!!${paragraph('Review 3')}`));
    assert.deepEqual(await crashes(page), []);
  });

  it('maps timed objects, preserves slide advance and reports losses by slide', async t => {
    const { page, index, read } = await emptyDeck(t);
    await choose(page, await presentation());
    assert.ok(await page.waitFor(loaded(2), 8000));
    const html = read('slides/' + index().order[0] + '.html');
    assert.match(html, /data-timing="[^"]*step:1[^"]*leaves:2[^"]*duration:600ms[^"]*delay:150ms[^"]*"[^>]*>Forecast/);
    assert.match(html, /data-timing="[^"]*step:1[^"]*with:true[^"]*duration:700ms[^"]*"[^>]*>Revenue/);
    assert.match(html, /data-advance="4.5s"/);
    assert.match(html, /data-transition-style="uncover left"/);
    const summary = await importDetails(page);
    assert.match(summary, /Some speaker notes were cut short or left out \(slide 1\)/);
    assert.match(summary, /Comments weren\u2019t added to the slides/);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[role="dialog"]')`));
    await showHere(page);
    const forecast = `[...document.querySelectorAll('[data-open-artifacts-mode="present"] p')].find(p => p.textContent === 'Forecast')`;
    assert.ok(await page.waitFor(`!!${forecast}`));
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.equal(await page.evaluate(`getComputedStyle(${forecast}).visibility`), 'hidden', 'the first click group ran by itself');
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`(${forecast}).classList.contains('open-artifacts-build-in')`));
    assert.deepEqual(await page.evaluate(`[getComputedStyle(${forecast}).animationDuration, getComputedStyle(${forecast}).animationDelay]`), ['0.6s', '0.15s']);
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`(${forecast}).classList.contains('open-artifacts-build-out')`));
    assert.deepEqual(await crashes(page), []);
  });

  it('reports missing pictures, embedded objects, hidden shapes, broken pages and unsupported effects without losing readable text', async t => {
    const { page, read, index } = await emptyDeck(t);
    const source = await presentation('Sales', 3, parts => {
      parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml']
        .replace('</p:spTree>', `<p:pic><p:blipFill><a:blip r:embed="bad"/></p:blipFill><p:spPr>${position(500000)}</p:spPr></p:pic>
        <p:graphicFrame>${position(1000000)}<a:graphic><a:graphicData><p:oleObj/></a:graphicData></a:graphic></p:graphicFrame>
        ${shape(7, 'Private draft', position(400000)).replace('<p:cNvPr ', '<p:cNvPr hidden="1" ')}
        </p:spTree>`)
        .replace('<p:pull dir="l"/>', '<p:randomBar/>');
      parts['ppt/slides/slide2.xml'] = parts['ppt/slides/slide2.xml'].replace('Forecast', 'North')
        .replace('presetID="10"', 'presetID="77"').replace('filter="fade"', 'filter="ripple"');
      parts['ppt/slides/slide3.xml'] = '<bad';
    });
    await choose(page, source);
    assert.ok(await page.waitFor(loaded(3)));
    const notes = (await importDetails(page)).split('\n');
    for (const message of ['An image couldn\u2019t be read (slide 1)', 'An embedded object was left out (slide 1)',
      'Some hidden objects or text were left out (slide 1)', 'Some transitions play differently (slide 1)',
      'Some animations play differently (slides 1 and 2)', 'A slide couldn\u2019t be read and is blank (slide 3)']) {
      assert.ok(notes.includes(message), JSON.stringify({ message, notes }));
    }
    assert.doesNotMatch(read('slides/' + index().order[0] + '.html'), /Private draft|__import_/);
    assert.match(read('slides/' + index().order[1] + '.html'), /North/);
    assert.deepEqual(await crashes(page), []);
  });

  async function interruptPublish(page) {
    await page.evaluate(`(() => {
      const send = window.fetch.bind(window);
      let published = false;
      window.fetch = (input, init) => {
        if (String(input.url ?? input).includes('/_api/publish')) {
          if (published) return Promise.resolve(new Response('{}', { status: 503 }));
          published = true;
        }
        return send(input, init);
      };
    })()`);
  }

  it('protects a slide written by another editor while the next batch is in flight', async t => {
    const { page, root, index, read } = await emptyDeck(t);
    const source = await presentation('Sales', 12);
    await page.evaluate(`(() => {
      const send = window.fetch.bind(window);
      let saves = 0;
      window.fetch = async (input, init) => {
        if (String(input.url ?? input).includes('/_api/publish') && ++saves === 2) {
          await new Promise(resolve => { window.finishImport = resolve; });
        }
        return send(input, init);
      };
    })()`);
    await choose(page, source);
    assert.ok(await page.waitFor('typeof window.finishImport === "function"', 8500));
    const partial = index();
    assert.equal(partial.importing?.done, 8);
    const id = partial.order[8];
    const pathOnDisk = 'slides/' + id + '.html';
    const inserted = `<section id="${id}"><h1>Independent draft</h1></section>`;
    fs.writeFileSync(path.join(root, 'project', pathOnDisk), inserted);
    await page.evaluate('window.finishImport()');
    assert.ok(await until(() => !index().importing));
    assert.equal(read(pathOnDisk), inserted);
    // One save writes the deck's index and its slides, one file after another.
    assert.ok(await until(() => fs.existsSync(path.join(root, 'project/slides', partial.order[11] + '.html'))), 'the last slide has no file');
    assert.match(read('slides/' + partial.order[11] + '.html'), /Sales 12/);
    assert.match(await importDetails(page), /Slides that were already in the deck weren\u2019t replaced \(slide 9\)/);
    assert.deepEqual(await crashes(page), []);
  });

  it('can resume again after the slide order changes between two interruptions', async t => {
    const { page, root, open, index, read, close } = await emptyDeck(t);
    const source = await presentation('Review', 20);
    await interruptPublish(page);
    await choose(page, source);
    assert.ok(await page.waitFor(`document.body.innerText.includes('Import the rest')`, 20000));
    await close(page);
    const deck = index();
    const last = deck.order.at(-1);
    deck.order.push(deck.order.shift());
    fs.writeFileSync(path.join(root, 'project', 'deck.json'), JSON.stringify(deck));
    const middle = await open(`document.body.innerText.includes('Import the rest')`);
    await interruptPublish(middle);
    await choose(middle, source);
    assert.ok(await middle.waitFor(`document.body.innerText.includes('Couldn\u2019t import that file.')`, 20000));
    await close(middle);
    assert.equal(index().importing.done, 16);
    assert.equal(index().importing.last, last);
    const end = await open(`document.body.innerText.includes('Import the rest')`);
    await choose(end, source);
    assert.ok(await until(() => !index().importing));
    // One save writes the deck's index and its slides, one file after another.
    assert.ok(await until(() => fs.existsSync(path.join(root, 'project', 'slides', last + '.html'))), 'the last slide has no file');
    assert.deepEqual(index().order, deck.order);
    assert.match(read('slides/' + last + '.html'), /Review 20/);
  });

  it('keeps the first PDF batch on disk when a later page upload fails', async t => {
    const { page, root, open, index, read, close } = await emptyDeck(t);
    await page.evaluate(`(() => {
      const section = document.createElement('section');
      section.id = 'print-pages';
      section.innerHTML = '<style>#print-pages{display:none}@media print{body > :not(#print-pages){display:none!important} #print-pages{display:block} #print-pages p{break-after:page}}</style>' +
        Array.from({ length: 10 }, (_, i) => '<p>Section ' + (i + 1) + '</p>').join('');
      document.body.append(section);
    })()`);
    const { data } = await page.cdp('Page.printToPDF', { printBackground: true });
    await page.evaluate(`(() => {
      document.getElementById('print-pages').remove();
      const native = window.fetch.bind(window);
      let count = 0;
      window.fetch = (input, init) => String(input.url ?? input).includes('/_api/assets') &&
        (init?.method ?? input.method) === 'POST' && ++count > 8
        ? Promise.resolve(new Response('{}', { status: 413 })) : native(input, init);
    })()`);
    await choose(page, data, 'report.pdf');
    assert.ok(await page.waitFor(`document.body.innerText.includes('Couldn\u2019t import that file.')`, 12000));
    await close(page);
    const deck = index();
    assert.equal(deck.importing?.done, 8);
    assert.equal(deck.order.length, 10);
    const first = read('slides/' + deck.order[0] + '.html');
    assert.match(first, /Section 1/);
    const tab = await open(`document.body.innerText.includes('Import the rest')`);
    await choose(tab, data, 'report.pdf');
    assert.ok(await until(() => !index().importing));
    assert.equal(read('slides/' + deck.order[0] + '.html'), first);
    assert.ok(await until(() => fs.existsSync(path.join(root, 'project/slides', deck.order[9] + '.html'))), 'the last page has no file');
    assert.match(read('slides/' + deck.order[9] + '.html'), /Section 10/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('resumes only missing files after a failed publish and rejects a different deck with the same name', async t => {
    const { page, root, open, index, read, close } = await emptyDeck(t);
    const source = await presentation('Budget', 12);
    await interruptPublish(page);
    await choose(page, source);
    assert.ok(await page.waitFor(`document.body.innerText.includes('Import the rest')`, 20000), 'no recovery banner');
    await close(page);
    const deck = index();
    assert.ok(deck.importing.mark);
    assert.equal(deck.importing.last, deck.order.at(-1));
    const first = 'slides/' + deck.order[0] + '.html';
    const edited = read(first).replace('Budget 1', 'Retained edit');
    fs.writeFileSync(path.join(root, 'project', first), edited);
    const layout = 'layouts/' + deck.layouts[0].id + '.html';
    fs.rmSync(path.join(root, 'project', layout), { force: true });
    const tab = await open(`document.body.innerText.includes('Import the rest')`);
    await choose(tab, await presentation('Actual', 12));
    assert.ok(await tab.waitFor(`document.body.innerText.includes('Choose the same file.')`));
    assert.deepEqual(index(), deck);
    await choose(tab, source, 'renamed.pptx');
    assert.ok(await tab.waitFor(loaded(12), 10000), await tab.evaluate('document.body.innerText.slice(-450)'));
    assert.ok(await until(() => !index().importing));
    assert.deepEqual(index().order, deck.order);
    assert.equal(read(first), edited);
    assert.match(read(layout), /Quarterly update/);
    assert.match(read('slides/' + deck.order.at(-1) + '.html'), /Budget 12/);
    assert.deepEqual(await crashes(tab), []);
  });
  it('keeps automatic advance with its own page and plays the incoming transition from the preceding page', async t => {
    const { page, index, read } = await emptyDeck(t);
    await choose(page, await presentation('Colors', 3, parts => {
      const looks = ['<p:transition advTm="4500"/>', '<p:transition dur="880"><p:wipe dir="u"/></p:transition>', '<p:transition><p:diamond/></p:transition>'];
      looks.forEach((look, i) => {
        const key = 'ppt/slides/slide' + (i + 1) + '.xml';
        parts[key] = parts[key].replace(/<p:transition[\s\S]*?<\/p:transition>/, look);
      });
    }));
    assert.ok(await page.waitFor(loaded(3), 8000));
    const [first, second, third] = index().order.map(id => read('slides/' + id + '.html'));
    assert.match(first, /data-advance="4.5s"/);
    assert.ok(first.includes('data-transition-style="wipe top 880ms"'));
    assert.ok(second.includes('data-transition-style="diamond"'));
    assert.doesNotMatch(second + third, /data-advance/);
    assert.doesNotMatch(third, /data-transition-style/);
    assert.deepEqual(await crashes(page), []);
  });

  it('preserves a cropped picture and reports content retained beyond the visible slide', async t => {
    const { page, index, read, root } = await emptyDeck(t);
    const source = await presentation('Picture', 1, parts => {
      const key = 'ppt/slides/slide1.xml';
      parts[key] = parts[key].replace('</p:spTree>', `<p:pic>
        <p:nvPicPr><p:cNvPr id="15" name="Cropped photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="logo"/><a:srcRect l="25000" r="25000" t="20000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr>${position(70000)}</p:spPr></p:pic>${shape(16, 'Offscreen', position(8200000))}</p:spTree>`);
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(['logo', 'image', '../media/pic.png']);
      parts['ppt/media/pic.png'] = png([160, 100, 55], { width: 16, height: 16 });
    });
    await choose(page, source);
    assert.ok(await page.waitFor(loaded(1), 8000));
    const html = read('slides/' + index().order[0] + '.html');
    assert.ok(html.includes('data-crop="2 1.25 50% 100%"'));
    assert.doesNotMatch(html, /Offscreen/);
    const summary = await importDetails(page);
    assert.match(summary, /Cropped-out parts of images are still in the deck/);
    assert.match(summary, /Objects off the slide were left out \(slide 1\)/);
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    assert.deepEqual(await crashes(page), []);
  });

  it('identifies copied template decorations only on pages where they appear', async t => {
    const { page, read, index } = await emptyDeck(t);
    await choose(page, await presentation('Logos', 2, parts => {
      const layout = 'ppt/slideLayouts/layout.xml';
      parts[layout] = parts[layout].replace(shape(9, 'Quarterly update', position(4450000)), '');
      const key = 'ppt/slides/slide2.xml';
      parts[key] = parts[key].replace('<p:sld ', '<p:sld showMasterSp="0" ');
    }));
    assert.ok(await page.waitFor(loaded(2)));
    const [first, second] = index().order.map(id => read('slides/' + id + '.html'));
    assert.match(first, /Finance team/);
    assert.doesNotMatch(second, /Finance team/);
    assert.match(await importDetails(page), /logos and shapes are copied onto each slide \(slide 1\)/);
  });

  it('keeps gaps in a chart series aligned with the original categories', async t => {
    const { page, read, index, root } = await emptyDeck(t);
    await choose(page, await presentation('Trends', 3, parts => {
      const file = 'ppt/slides/slide1.xml';
      const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
      parts[file] = parts[file].replace('</p:spTree>', `<p:graphicFrame><p:nvGraphicFramePr>
        <p:cNvPr id="22" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        ${position(4000000)}<a:graphic><a:graphicData uri="${chartNs}">
        <c:chart xmlns:c="${chartNs}" r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree>`);
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(['chart', 'chart', '../charts/sales.xml']);
      parts['ppt/charts/sales.xml'] = `<c:chartSpace xmlns:c="${chartNs}"><c:chart><c:plotArea>
        <c:lineChart><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:cat><c:strLit><c:ptCount val="3"/>
        <c:pt idx="0"><c:v>Jan</c:v></c:pt><c:pt idx="1"><c:v>Feb</c:v></c:pt><c:pt idx="2"><c:v>Mar</c:v></c:pt>
        </c:strLit></c:cat><c:val><c:numLit><c:ptCount val="3"/><c:pt idx="2"><c:v>67</c:v></c:pt>
        <c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart>
        </c:plotArea></c:chart></c:chartSpace>`;
      for (const n of [2, 3]) {
        parts[`ppt/slides/slide${n}.xml`] = parts[file];
        parts[`ppt/slides/_rels/slide${n}.xml.rels`] = rels(['chart', 'chart', `../charts/sales${n}.xml`]);
      }
      parts['ppt/charts/sales2.xml'] = parts['ppt/charts/sales.xml'].replaceAll('lineChart', 'pieChart').replace('>42<', '>-42<');
      parts['ppt/charts/sales3.xml'] = parts['ppt/charts/sales.xml'].replace('idx="2"', 'idx="400000000"');
    }));
    assert.ok(await page.waitFor(loaded(3)));
    const [html, pie, invalid] = index().order.map(id => read('slides/' + id + '.html'));
    assert.match(pie, /<td>Jan<\/td><td>-42<\/td>/);
    assert.doesNotMatch(invalid, /<x-chart/);
    assert.match(invalid, /Revenue/);
    const summary = await importDetails(page);
    assert.match(summary, /The numbers behind charts are still in the deck \(slide 2\)/);
    assert.match(summary, /A chart couldn\u2019t be read \(slide 3\)/);
    assert.match(html, /<td>Jan<\/td><td>42<\/td>.*<td>Feb<\/td><td><\/td>.*<td>Mar<\/td><td>67<\/td>/);
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
  });

  it('keeps imported text readable when its formatting exceeds the inline mark limit', async t => {
    const { page, read, index, root } = await emptyDeck(t);
    await choose(page, await presentation('Runs', 2, parts => {
      const file = 'ppt/slides/slide1.xml';
      const words = Array.from({ length: 2100 }, (_, i) =>
        `<a:r><a:rPr ${i % 2 ? 'b' : 'i'}="1"/><a:t>word${i}</a:t></a:r>`).join('');
      parts[file] = parts[file].replace('<a:r><a:t>Forecast</a:t></a:r>', words +
        '<a:r><a:rPr><a:hlinkClick r:id="read"/></a:rPr><a:t>Reference</a:t></a:r>');
      const links = 'ppt/slides/_rels/slide1.xml.rels';
      parts[links] = parts[links].replace('</Relationships>',
        '<Relationship Id="read" Type="hyperlink" TargetMode="External" Target="https://example.org/review"/></Relationships>');
      const second = 'ppt/slides/slide2.xml';
      parts[second] = parts[second].replace('Forecast', 'x'.repeat(19999) + '\u{1f680}last');
    }));
    assert.ok(await page.waitFor(loaded(2)));
    const long = read('slides/' + index().order[1] + '.html');
    assert.ok(long.includes('x'.repeat(19999)));
    assert.doesNotMatch(long, /\ufffd/);
    const html = read('slides/' + index().order[0] + '.html');
    assert.match(html, /word0/);
    assert.match(html, /word2099/);
    assert.ok(html.includes('href="https://example.org/review"'));
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    const summary = await importDetails(page);
    assert.match(summary, /Very long text lost some styling \(slide 1\)/);
    assert.doesNotMatch(summary, /too much on it/, 'a long text alone is no reason to cut');
  });

  it('keeps a local soundtrack and reports when playback cannot span multiple slides', async t => {
    const { page, read, index, root } = await emptyDeck(t);
    const wave = Buffer.alloc(204);
    wave.write('RIFF');
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(8000, 24);
    wave.writeUInt32LE(16000, 28);
    wave.writeUInt16LE(2, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(wave.length - 44, 40);
    await choose(page, await presentation('Music', 2, parts => {
      const file = 'ppt/slides/slide1.xml';
      parts[file] = parts[file].replace('</p:spTree>', `<p:pic>
        <p:nvPicPr><p:cNvPr id="20" name="Track"/><p:cNvPicPr/><p:nvPr><a:audioFile r:link="track"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="preview"/></p:blipFill><p:spPr>${position(50000)}</p:spPr></p:pic></p:spTree>`)
        .replace('</p:tnLst>', `<p:audio><p:cMediaNode numSld="2"><p:cTn id="15" dur="indefinite"/>
          <p:tgtEl><p:spTgt spid="20"/></p:tgtEl></p:cMediaNode></p:audio></p:tnLst>`);
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(['preview', 'image', '../media/play.png'], ['track', 'audio', '../media/music.wav']);
      parts['ppt/media/play.png'] = png([95, 35, 150], { width: 16, height: 16 });
      parts['ppt/media/music.wav'] = wave;
    }));
    assert.ok(await page.waitFor(loaded(2)));
    const html = read('slides/' + index().order[0] + '.html');
    const sound = html.match(/data-video="(project\/sound\/[\w-]+\.wav)"/)?.[1];
    assert.ok(sound);
    assert.deepEqual(fs.readFileSync(path.join(root, sound)), wave);
    assert.match(await importDetails(page), /Audio stops when its slide ends \(slide 1\)/);
  });

  it('keeps recorded narration, and a long wave made smaller, as wave files', async t => {
    const { page, read, index, root } = await emptyDeck(t);
    // A quarter of a second of 440 Hz, AAC at 16 kHz.
    const narration = Buffer.from(
      'AAAAHGZ0eXBNNEEgAAACAE00QSBpc29taXNvMgAAAAhmcmVlAAACgG1kYXTeAgBMYXZjNjIuMTEuMTAwAAJEnlMYaPVKzx8199QTcSRESIOtdV6t1XauM8e4z2LrPYvger' +
      'ei9a8p4blPQuwz1ZyWgprr0HbP9+fwa/1/j0NNOz0bJUsk+tlKpSqMrsJsMZMZGkaRpJnmeYGBkQMDGzZuVEillNmzcsssssssssssssssssssssssssssssssssssssss' +
      'sssssssssvABBJTaCXUEurJdWU6f/6P/v+PN6mtfn//V/9/1641bjn//J/6/z1riXe//8f/n/jzrUnAS8Z7nnnnngl5Mn9KXVo8pJ0qYqd6ed6ed6ed7mnenUp5M5zqee5' +
      'qs/eo59+ez99CdJ2Qtvc3O9PzvQ873y+j3y+n0Z8jvPJ89lX059I+3RqJAwMDEhzINnwD47yhEOiE8TM/7d4/afjqaua1a5cl1e+pQTWbasqXPPHfzPvCMnw2iCZkQQWPm' +
      'vnyo0FPKjQUHv76B8fGYO+5DJ8GGf30DJ8NjP7wjJ8Zhn99Af+Mwd99CH/iawp/EsH28Lv/D+B5PCLH8U+AA/C8oSEkZUELfy3f/8Wf/nVxcuRJEqePqcis2vEYeCa3cYW' +
      'No/2JwM+nfJi/TfnkHD4mvu492nX+p4tPnR1Vdz1HVPFp19M/HSmjqq7vOj9Txab+nqRi9R1VE8voUjEUToJiwAPPpUjFlHUO56gSicAE0LxklVPtVz9H3q7u5JJJItJA7' +
      'ueWnw8mveKOZKjsSpJjXYAtu/mpBxtVMs9HP3xczW56Lmno53Ms69z0XM1Q8iaejncyzr3PRczW55zLPRz9+Xma3PRcyqOdzLPRz98XM1uei+XrRzuZZ6IHouAAAAuptb2' +
      '92AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAA+gABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAACAAACOXRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAA+gAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAA' +
      'AAAEAAAAAAAAAAAAAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAAPoAAAQAAAEAAAAAAbFtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAD6AAAAToFXEAAAAAAAtaGRs' +
      'cgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAFcbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAA' +
      'EAAAEgc3RibAAAAGpzdHNkAAAAAAAAAAEAAABabXA0YQAAAAAAAAABAAAAAAAAAAAAAQAQAAAAAD6AAAAAAAA2ZXNkcwAAAAADgICAJQABAASAgIAXQBUAAAAAAD7lAAA+' +
      '5QWAgIAFFAhW5QAGgICAAQIAAAAgc3R0cwAAAAAAAAACAAAABAAABAAAAAABAAADoAAAABxzdHNjAAAAAAAAAAEAAAABAAAABQAAAAEAAAAoc3RzegAAAAAAAAAAAAAABQ' +
      'AAAJ8AAACMAAAAbQAAAHEAAABvAAAAFHN0Y28AAAAAAAAAAQAAACwAAAAac2dwZAEAAAByb2xsAAAAAgAAAAH//wAAABxzYmdwAAAAAHJvbGwAAAABAAAABQAAAAEAAAA9' +
      'dWR0YQAAADVtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAAhpbHN0', 'base64');
    const long = Buffer.alloc(44 + 48000 * 4 * 90);
    long.write('RIFF');
    long.writeUInt32LE(long.length - 8, 4);
    long.write('WAVEfmt ', 8);
    long.writeUInt32LE(16, 16);
    long.writeUInt16LE(1, 20);
    long.writeUInt16LE(2, 22);
    long.writeUInt32LE(48000, 24);
    long.writeUInt32LE(48000 * 4, 28);
    long.writeUInt16LE(4, 32);
    long.writeUInt16LE(16, 34);
    long.write('data', 36);
    long.writeUInt32LE(long.length - 44, 40);
    await choose(page, await presentation('Talk', 1, parts => {
      const clip = (id, reference, y) => `<p:pic>
        <p:nvPicPr><p:cNvPr id="${id}" name="Sound ${id}"/><p:cNvPicPr/><p:nvPr>${reference}</p:nvPr></p:nvPicPr>
        <p:blipFill><a:blip r:embed="preview"/></p:blipFill><p:spPr>${position(y)}</p:spPr></p:pic>`;
      const file = 'ppt/slides/slide1.xml';
      parts[file] = parts[file].replace('</p:spTree>',
        clip(20, '<a:audioFile r:link="voice"/>', 50000) + clip(21, '<a:wavAudioFile r:embed="music" name="music.wav"/>', 900000) + '</p:spTree>');
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(
        ['preview', 'image', '../media/play.png'], ['voice', 'audio', '../media/media1.m4a'], ['music', 'audio', '../media/music.wav']);
      parts['ppt/media/play.png'] = png([95, 35, 150], { width: 16, height: 16 });
      parts['ppt/media/media1.m4a'] = narration;
      parts['ppt/media/music.wav'] = long;
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const kept = [...read('slides/' + index().order[0] + '.html').matchAll(/data-video="(project\/sound\/[\w-]+\.wav)"/g)]
      .map(([, sound]) => fs.readFileSync(path.join(root, sound)));
    assert.equal(kept.length, 2);
    for (const wave of kept) {
      assert.deepEqual([wave.readUInt16LE(20), wave.readUInt16LE(22), wave.readUInt32LE(24), wave.readUInt16LE(34)], [1, 1, 24000, 16]);
    }
    const [voice, music] = kept.map(wave => (wave.length - 44) / 2 / 24000);
    assert.ok(voice >= 0.24 && voice < 0.45, `the narration lasts ${voice} s`);
    assert.ok(Math.abs(music - 90) < 0.1, `the music lasts ${music} s`);
    const tone = kept[0].subarray(44 + 24000 / 5);
    assert.ok(Math.max(...Array.from({ length: 1000 }, (_, i) => Math.abs(tone.readInt16LE(i * 2)))) > 1000, 'the narration is heard');
  });

  it('warns about unreadable relationships without losing slide text', async t => {
    const { page, read, index } = await emptyDeck(t);
    await choose(page, await presentation('Record', 2, parts => {
      parts['ppt/slides/_rels/slide2.xml.rels'] = '<Relationships><Relationship';
    }));
    assert.ok(await page.waitFor(loaded(2)));
    assert.match(read('slides/' + index().order[1] + '.html'), /Revenue/);
    assert.match(await importDetails(page), /Part of the file couldn\u2019t be read \(slide 2\)/);
  });

  it('keeps editable table spans, track sizes and cell fonts after reopening', async t => {
    const { page, index, read, root, open } = await emptyDeck(t);
    const cell = (text, attrs = '') => `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:p><a:r>
      <a:rPr sz="1900"><a:latin typeface="Arial"/></a:rPr><a:t>${text}</a:t>
      </a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
    await choose(page, await presentation('Routes', 1, parts => {
      const file = 'ppt/slides/slide1.xml';
      parts[file] = parts[file].replace('</p:spTree>', `<p:graphicFrame><p:nvGraphicFramePr>
        <p:cNvPr id="18" name="Route totals"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="635000" y="3650000"/><a:ext cx="7315200" cy="1905000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="3657600"/><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid>
        <a:tr h="635000">${cell('Route')}${cell('Weeks','gridSpan="2"')}${cell('', 'hMerge="1"')}</a:tr>
        <a:tr h="635000">${cell('East', 'rowSpan="2"')}${cell('21')}${cell('27')}</a:tr>
        <a:tr h="635000">${cell('', 'vMerge="true"')}${cell('38')}${cell('56')}</a:tr>
        </a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree>`);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    assert.doesNotMatch(checked.stdout, /dropped|does not apply|no merged cells/);
    const html = read('slides/' + index().order[0] + '.html');
    assert.ok(html.includes('<table data-cells'));
    assert.ok(html.includes('<tr height="100">'));
    const tab = await open(loaded(1));
    const table = `document.querySelector('[data-open-artifacts-mode="edit"] table[data-cells]')`;
    assert.ok(await tab.waitFor(`!!${table}?.querySelector('td[rowspan="2"]')`, 3000));
    const facts = await tab.evaluate(`(() => {
      const el = ${table}, cell = el.querySelector('td[rowspan="2"]');
      return [el.rows[0].cells[1].colSpan, el.rows[2].cells.length, getComputedStyle(cell).fontSize,
        [...el.querySelectorAll('col')].map(c => c.style.width)];
    })()`);
    assert.deepEqual(facts, [2, 2, '38px', ['50%', '25%', '25%']]);
    assert.deepEqual(await crashes(tab), []);
  });

  /** A box of the given size in EMU, its words set in 24 pt Arial. */
  const textBox = (id, text, [x, y, w, h], { body = '', fill = '', kind = 'rect', align = 'algn="l"', run = '' } = {}) => `<p:sp>
    <p:nvSpPr><p:cNvPr id="${id}" name="Box ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${kind}"/>${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : ''}</p:spPr>
    <p:txBody><a:bodyPr ${body}/><a:p><a:pPr ${align}/><a:r><a:rPr sz="2400" ${run}><a:latin typeface="Arial"/></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const withBoxes = boxes => parts => {
    parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml'].replace('</p:spTree>', boxes.join('') + '</p:spTree>');
  };
  /** The room in px of the slide between some words and each side of what paints them, and its size. */
  const seat = (tab, words, box) => tab.evaluate(`(() => {
    const stage = document.querySelector('[data-open-artifacts-mode="edit"]');
    const text = [...stage.querySelectorAll('p,h1,h2,h3,li,td,th')].find(el => el.textContent === ${JSON.stringify(words)});
    const range = document.createRange();
    range.selectNodeContents(text);
    const line = range.getBoundingClientRect(), scale = stage.getBoundingClientRect().width / 1920;
    const at = (${box ? `text.closest(${JSON.stringify(box)})` : 'text'}).getBoundingClientRect();
    return { size: [at.width / scale, at.height / scale], top: (line.top - at.top) / scale, bottom: (at.bottom - line.bottom) / scale,
      left: (line.left - at.left) / scale, right: (at.right - line.right) / scale };
  })()`);
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 6, `${what}: ${got} px, not ${want}`);

  it('keeps the words of a PowerPoint box at its top, middle or bottom and at the side they are aligned to', async t => {
    const { page, index, read, root, open } = await emptyDeck(t);
    const places = [['Top', 't'], ['Middle', 'ctr'], ['Bottom', 'b']];
    const row = (y, name, more) => places.map(([place, anchor], i) =>
      textBox(60 + y / 1e5 + i, `${place} ${name}`, [635000 + i * 3683000, y, 3365500, 1270000], { body: `anchor="${anchor}"`, ...more }));
    await choose(page, await presentation('Places', 1, withBoxes([
      ...row(100000, 'filled', { fill: 'E2E8F4' }), ...row(1500000, 'plain'),
      ...row(2900000, 'rounded', { fill: 'E2E8F4', kind: 'roundRect' }), ...row(4300000, 'round', { fill: 'E2E8F4', kind: 'ellipse' }),
      textBox(90, 'Set in', [635000, 5600000, 3365500, 1000000], { fill: 'E2E8F4', body: 'lIns="635000" tIns="317500"' }),
      textBox(91, 'To the right', [4318000, 5600000, 3365500, 1000000], { fill: 'E2E8F4', body: 'anchor="b"', align: 'algn="r"' }),
      textBox(92, 'Both ways', [8001000, 5600000, 3365500, 1000000], { fill: 'E2E8F4', body: 'anchor="ctr"', align: 'algn="ctr"' }),
    ])));
    assert.ok(await page.waitFor(loaded(1)));
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    // From the files, as anyone who opens the deck later sees it.
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('Both ways')`));
    // 24 pt words make a line of about 58 px; the box is 200 px high, with PowerPoint's own margins of 14 and 7 px.
    for (const name of ['filled', 'plain', 'rounded']) {
      for (const [place] of places) {
        const at = await seat(tab, `${place} ${name}`);
        const inside = name === 'rounded' ? 10 : 0;
        assert.deepEqual(at.size.map(Math.round), [530, 200], `${place} ${name}`);
        near(at.left, 14 + inside, `${place} ${name} from the left`);
        if (place === 'Top') near(at.top, 8 + inside, `${place} ${name} from the top`);
        if (place === 'Middle') near(at.top, at.bottom, `${place} ${name} above and below`);
        if (place === 'Bottom') near(at.bottom, 8 + inside, `${place} ${name} from the bottom`);
      }
    }
    // An ellipse holds its words in the rectangle that fits inside it.
    const [top, middle, bottom] = await Promise.all(places.map(([place]) => seat(tab, `${place} round`, '[data-open-artifacts-path]')));
    for (const at of [top, middle, bottom]) near(at.left, 530 * 0.1465 + 14, 'the words in an ellipse from the left');
    near(top.top, 200 * 0.1465 + 8, 'the words at the top of an ellipse');
    near(middle.top, middle.bottom, 'the words in the middle of an ellipse');
    near(bottom.bottom, 200 * 0.1465 + 8, 'the words at the bottom of an ellipse');
    const [inset, right, both] = await Promise.all(['Set in', 'To the right', 'Both ways'].map(words => seat(tab, words)));
    near(inset.left, 100, 'its own left margin');
    near(inset.top, 51, 'its own top margin');
    near(right.right, 14, 'right-aligned words from the right');
    near(both.left, both.right, 'centered words');
    assert.match(read('slides/' + index().order[0] + '.html'), /align-content:end/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('takes the place of PowerPoint words from the layout and the master, and keeps it in table cells', async t => {
    const { page, open } = await emptyDeck(t);
    const cell = (text, anchor) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr ${anchor}/></a:tc>`;
    const heading = (text, body, geometry = '') => shape(41, text, geometry, title).replace('<a:bodyPr/>', body);
    await choose(page, await presentation('Inherited', 1, parts => {
      const tall = '<a:xfrm><a:off x="635000" y="635000"/><a:ext cx="10922000" cy="1270000"/></a:xfrm>';
      const master = 'ppt/slideMasters/slideMaster1.xml', layout = 'ppt/slideLayouts/layout.xml', slide = 'ppt/slides/slide1.xml';
      // The master centers its title and sets it in, the layout puts it at the bottom: the slide's own title says neither.
      parts[master] = parts[master].replace(/<p:sp>(?:(?!<\/p:sp>)[^])*Master prompt[^]*?<\/p:sp>/, heading('Master prompt', '<a:bodyPr anchor="ctr" lIns="635000"/>', tall));
      parts[layout] = parts[layout].replace(/<p:sp>(?:(?!<\/p:sp>)[^])*Your heading[^]*?<\/p:sp>/, heading('Your heading', '<a:bodyPr anchor="b"/>'));
      parts[slide] = parts[slide].replace('</p:spTree>', `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="50" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="635000" y="4000000"/><a:ext cx="7620000" cy="1270000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/>
        <a:tblGrid><a:gridCol w="2540000"/><a:gridCol w="2540000"/><a:gridCol w="2540000"/></a:tblGrid>
        <a:tr h="1270000">${cell('High', '')}${cell('Halfway', 'anchor="ctr"')}${cell('Low', 'anchor="b"')}</a:tr>
        </a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree>`);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('Halfway')`));
    const words = await seat(tab, 'Inherited 1');
    near(words.bottom, 8, 'the title from the bottom');
    near(words.left, 100, 'the title from the left');
    const [high, halfway, low] = await Promise.all(['High', 'Halfway', 'Low'].map(text => seat(tab, text)));
    assert.ok(high.top < 30 && high.bottom > 120, JSON.stringify(high));
    near(halfway.top, halfway.bottom, 'the middle cell');
    assert.ok(low.bottom < 30 && low.top > 120, JSON.stringify(low));
  });

  it('leaves large PowerPoint words as light or as bold as they were', async t => {
    const { page, open } = await emptyDeck(t);
    await choose(page, await presentation('Weights', 1, parts => {
      withBoxes([
        textBox(70, 'Light figure', [635000, 100000, 5000000, 1000000]),
        textBox(71, 'Bold figure', [6000000, 100000, 5000000, 1000000], { run: 'b="1"' }),
      ])(parts);
      // The title says nothing about its weight: the master's titles are bold.
      parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml'].replace('<a:r><a:t>Weights 1', '<a:r><a:rPr sz="4000"/><a:t>Weights 1');
      parts['ppt/slideMasters/slideMaster1.xml'] = parts['ppt/slideMasters/slideMaster1.xml'].replace('</p:sldMaster>',
        '<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr b="1"/></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>');
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('Bold figure')`));
    const weight = words => tab.evaluate(`Number(getComputedStyle([...document.querySelectorAll('[data-open-artifacts-mode="edit"] *')]
      .filter(el => el.textContent === ${JSON.stringify(words)}).at(-1)).fontWeight)`);
    assert.equal(await weight('Light figure'), 400);
    assert.ok(await weight('Bold figure') >= 700);
    assert.ok(await weight('Weights 1') >= 700, 'the title');
  });

  it('keeps the font of the words in a PowerPoint shape', async t => {
    const { page, root, open } = await emptyDeck(t);
    await choose(page, await presentation('Faces', 1, withBoxes([
      textBox(80, 'In a circle', [635000, 100000, 2540000, 2540000], { kind: 'ellipse', fill: 'E2E8F4' }).replace('Arial', 'Georgia'),
    ])));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('In a circle')`));
    assert.match(await tab.evaluate(`getComputedStyle([...document.querySelectorAll('[data-open-artifacts-mode="edit"] p')].find(el => el.textContent === 'In a circle')).fontFamily`), /Georgia/);
    const checked = await run.run(['check', root]);
    assert.doesNotMatch(checked.stdout, /dropped|does not apply/);
  });

  /** How some words are set, and how the box they stand in is painted. */
  const looks = (tab, words) => tab.evaluate(`(() => {
    const walk = document.createTreeWalker(document.querySelector('[data-open-artifacts-mode="edit"]'), NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (walk.currentNode.data === ${JSON.stringify(words)}) break;
    const text = walk.currentNode.parentElement;
    const { fontSize: size, color } = getComputedStyle(text), box = getComputedStyle(text.closest('[data-open-artifacts-path]'));
    return { size, color, fill: box.backgroundColor, line: box.borderTopWidth === '0px' ? '' : box.borderTopWidth + ' ' + box.borderTopColor };
  })()`);
  const CLEAR = 'rgba(0, 0, 0, 0)', BLUE = 'rgb(68, 114, 196)', ORANGE = 'rgb(237, 125, 49)';
  /** Gives the master a theme with a blue, an orange and a green, and lines of 0.5, 1 and 1.5 pt. */
  const themed = parts => {
    const color = (name, hex) => `<a:${name}><a:srgbClr val="${hex}"/></a:${name}>`, own = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    parts['ppt/theme/theme1.xml'] = `<a:theme ${ns}><a:themeElements>
      <a:clrScheme>${color('dk1', '000000')}${color('lt1', 'FFFFFF')}${color('accent1', '4472C4')}${color('accent2', 'ED7D31')}${color('accent6', '70AD47')}</a:clrScheme>
      <a:fmtScheme><a:fillStyleLst>${own.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map(w => `<a:ln w="${w}">${own}</a:ln>`).join('')}</a:lnStyleLst></a:fmtScheme>
      </a:themeElements></a:theme>`;
    parts['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = rels(['layout', 'slideLayout', '../slideLayouts/layout.xml'], ['theme', 'theme', '../theme/theme1.xml']);
  };
  /** A box that names the line and the fill of its style by number. `own` is what it says itself. */
  const styledBox = (id, text, [x, y], { line = 0, fill = 0, own = '', kind = 'rect', color = '<a:schemeClr val="accent2"/>' }) =>
    textBox(id, text, [x, y, 3365500, 800000], { kind }).replace('</p:spPr>', `${own}</p:spPr><p:style><a:lnRef idx="${line}">${color}</a:lnRef>
      <a:fillRef idx="${fill}"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef>
      <a:fontRef idx="minor"><a:schemeClr val="dk1"/></a:fontRef></p:style>`);

  it('sets PowerPoint words that state no size in the size of their level, the master or the deck', async t => {
    const { page, index, read, open } = await emptyDeck(t);
    await choose(page, await presentation('Sizes', 1, parts => {
      const levels = (...points) => points.map((size, i) => `<a:lvl${i + 1}pPr><a:defRPr sz="${size}00"/></a:lvl${i + 1}pPr>`).join('');
      const master = 'ppt/slideMasters/slideMaster1.xml', deck = 'ppt/presentation.xml';
      parts[master] = parts[master].replace('</p:sldMaster>',
        `<p:txStyles><p:titleStyle>${levels(40)}</p:titleStyle><p:bodyStyle>${levels(24, 20)}</p:bodyStyle></p:txStyles></p:sldMaster>`);
      parts[deck] = parts[deck].replace('</p:presentation>', `<p:defaultTextStyle>${levels(16)}</p:defaultTextStyle></p:presentation>`);
      withBoxes([
        shape(40, 'First level', position(4000000), '<p:ph type="body" idx="1"/>')
          .replace('</p:txBody>', '<a:p><a:pPr lvl="1"/><a:r><a:t>Second level</a:t></a:r></a:p></p:txBody>'),
        shape(41, 'Plain, ', position(5000000)).replace('</a:p>', '<a:r><a:rPr sz="2800"/><a:t>then large</a:t></a:r></a:p>'),
      ])(parts);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('then large')`));
    const size = async words => (await looks(tab, words)).size;
    assert.equal(await size('Sizes 1'), '80px', 'the title, from the master');
    assert.equal(await size('First level'), '48px', 'the body, from the master');
    assert.equal(await size('Second level'), '40px', 'the second level of the body');
    assert.equal(await size('Forecast'), '32px', 'a text box, from the deck');
    assert.equal(await size('Plain, '), '32px', 'words before others with a size');
    assert.equal(await size('then large'), '56px', 'words with a size');
    // The size of a title does not make a heading of the body.
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('[data-open-artifacts-mode="edit"] h2')].map(el => el.textContent)`), ['Sizes 1']);
    assert.match(read('layouts/' + index().layouts[0].id + '.html'), /<h2[^>]*font-size:80px/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('leaves a PowerPoint shape without a fill unpainted, whatever its style says', async t => {
    const { page, open } = await emptyDeck(t);
    const none = { fill: 1, own: '<a:noFill/>' };
    await choose(page, await presentation('Unpainted', 1, parts => {
      themed(parts);
      withBoxes([styledBox(40, 'Clear box', [635000, 100000], none), styledBox(41, 'Clear circle', [4318000, 100000], { ...none, kind: 'ellipse' })])(parts);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('Clear circle')`));
    assert.equal((await looks(tab, 'Clear box')).fill, CLEAR);
    assert.equal((await looks(tab, 'Clear circle')).fill, CLEAR);
  });

  it('works out the lighter, darker and see-through colors of a PowerPoint theme', async t => {
    const { page, index, read, open } = await emptyDeck(t);
    const shades = [
      ['Lighter 80%', '<a:lumMod val="20000"/><a:lumOff val="80000"/>', 'rgb(218, 227, 243)'],
      ['Darker 25%', '<a:lumMod val="75000"/>', 'rgb(47, 85, 151)'],
      ['Half shade', '<a:shade val="50000"/>', 'rgb(47, 82, 143)'],
      ['See-through', '<a:alpha val="40000"/>', 'rgba(68, 114, 196, 0.4)'],
    ];
    const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
    await choose(page, await presentation('Shades', 1, parts => {
      themed(parts);
      parts['ppt/slides/slide1.xml'] = parts['ppt/slides/slide1.xml'].replace('</p:spTree>', `<p:graphicFrame><p:nvGraphicFramePr>
        <p:cNvPr id="22" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${position(4000000)}
        <a:graphic><a:graphicData uri="${chartNs}"><c:chart xmlns:c="${chartNs}" r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree>`);
      parts['ppt/slides/_rels/slide1.xml.rels'] = rels(['layout', 'slideLayout', '../slideLayouts/layout.xml'], ['chart', 'chart', '../charts/sales.xml']);
      parts['ppt/charts/sales.xml'] = `<c:chartSpace xmlns:c="${chartNs}" ${ns}><c:chart><c:plotArea><c:areaChart><c:ser><c:tx><c:v>Sales</c:v></c:tx>
        <c:spPr><a:solidFill><a:schemeClr val="accent2"><a:alpha val="40000"/></a:schemeClr></a:solidFill></c:spPr>
        <c:cat><c:strLit><c:ptCount val="1"/><c:pt idx="0"><c:v>Jan</c:v></c:pt></c:strLit></c:cat>
        <c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser></c:areaChart></c:plotArea></c:chart></c:chartSpace>`;
      withBoxes(shades.map(([name, change], i) => styledBox(40 + i, name, [635000 + (i % 3) * 3683000, 100000 + Math.floor(i / 3) * 1000000],
        { own: `<a:solidFill><a:schemeClr val="accent1">${change}</a:schemeClr></a:solidFill>` })
        .replace('<a:latin', `<a:solidFill><a:schemeClr val="accent1">${change}</a:schemeClr></a:solidFill><a:latin`)))(parts);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('See-through')`));
    for (const [name, , want] of shades) {
      const got = await looks(tab, name);
      assert.equal(got.fill, want, `the fill of ${name}`);
      assert.equal(got.color, want, `the words of ${name}`);
    }
    assert.match(read('slides/' + index().order[0] + '.html'), /<x-chart[^]*#ed7d3166/, 'the series of a chart');
  });

  it('paints a PowerPoint shape as the numbers of its style say', async t => {
    const { page, index, read, open } = await emptyDeck(t);
    const line = (id, y, own) => `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Line ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
      <p:spPr><a:xfrm><a:off x="8001000" y="${y}"/><a:ext cx="3365500" cy="0"/></a:xfrm><a:prstGeom prst="line"/>${own}</p:spPr>
      <p:style><a:lnRef idx="3"><a:schemeClr val="accent2"/></a:lnRef><a:fillRef idx="0"><a:schemeClr val="accent1"/></a:fillRef></p:style></p:cxnSp>`;
    await choose(page, await presentation('Styles', 1, parts => {
      themed(parts);
      // The third box is a placeholder: the layout says how it is painted.
      parts['ppt/slideLayouts/layout.xml'] = parts['ppt/slideLayouts/layout.xml'].replace('</p:spTree>',
        shape(30, 'Your words', position(5700000), '<p:ph type="body" idx="7"/>').replace('</p:spPr>',
          '<a:solidFill><a:schemeClr val="accent6"/></a:solidFill><a:ln w="25400"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln></p:spPr>') + '</p:spTree>');
      withBoxes([
        styledBox(40, 'Neither', [635000, 100000], {}), styledBox(41, 'Both', [4318000, 100000], { line: 2, fill: 1 }),
        styledBox(42, 'No line', [635000, 1000000], { line: 2, fill: 1, own: '<a:ln w="25400"><a:noFill/></a:ln>' }),
        styledBox(43, 'Thicker', [4318000, 1000000], { line: 1, own: '<a:ln w="38100"/>' }),
        shape(44, 'From the layout', '', '<p:ph type="body" idx="7"/>'),
        line(45, 400000, ''), line(46, 1400000, '<a:ln><a:noFill/></a:ln>'),
      ])(parts);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('From the layout')`));
    const paint = async words => { const { fill, line } = await looks(tab, words); return [fill, line]; };
    assert.deepEqual(await paint('Neither'), [CLEAR, '']);
    assert.deepEqual(await paint('Both'), [BLUE, `2px ${ORANGE}`]);
    assert.deepEqual(await paint('No line'), [BLUE, '']);
    assert.deepEqual(await paint('Thicker'), [CLEAR, `6px ${ORANGE}`]);
    assert.deepEqual(await paint('From the layout'), ['rgb(112, 173, 71)', `4px ${BLUE}`]);
    const connectors = read('slides/' + index().order[0] + '.html').match(/<x-connector[^>]*>/g);
    assert.equal(connectors?.length, 1, 'a line without a color is not there to see');
    assert.match(connectors[0], /color:#ed7d31;border-width:3px/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('colors only the PowerPoint words that have a color of their own', async t => {
    const { page, index, read, open } = await emptyDeck(t);
    const RED = 'rgb(255, 0, 0)', BLACK = 'rgb(0, 0, 0)', WHITE = 'rgb(255, 255, 255)', GREEN = 'rgb(112, 173, 71)';
    const red = '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>';
    const words = (text, color = '') => `<a:r><a:rPr sz="1800">${color}</a:rPr><a:t>${text}</a:t></a:r>`;
    const say = (box, runs) => box.replace(/<a:r>[^]*<\/a:r>/, runs);
    const at = i => [635000 + (i % 3) * 3683000, 100000 + Math.floor(i / 3) * 900000, 3365500, 800000];
    const white = { fill: 1, own: '' };
    await choose(page, await presentation('Colors', 1, parts => {
      themed(parts);
      withBoxes([
        say(textBox(40, '', at(0)), words('Plain, ') + words('then red', red)),
        say(textBox(41, '', at(1)), words('Red first', red) + words(', then plain')),
        say(textBox(42, '', at(2)), words('All ', red) + words('of it', red)),
        say(styledBox(43, '', at(3), white), words('White, ') + words('red on blue', red)).replace('<a:schemeClr val="dk1"/>', '<a:schemeClr val="lt1"/>'),
        say(styledBox(44, '', at(4), { ...white, kind: 'ellipse' }), words('Oval, ') + words('red inside', red)).replace('<a:schemeClr val="dk1"/>', '<a:schemeClr val="lt1"/>'),
        // The second level of this one has a color of its own.
        say(textBox(45, '', at(5)), words('First, ') + words('red level', red) + `</a:p><a:p><a:pPr lvl="1"/>${words('Second level')}`)
          .replace('<a:p>', '<a:lstStyle><a:lvl2pPr><a:defRPr><a:solidFill><a:schemeClr val="accent6"/></a:solidFill></a:defRPr></a:lvl2pPr></a:lstStyle><a:p>'),
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="50" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="635000" y="4000000"/><a:ext cx="7620000" cy="635000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="7620000"/></a:tblGrid>
          <a:tr h="635000"><a:tc><a:txBody><a:bodyPr/><a:p>${words('Cell, ')}${words('red cell', red)}</a:p></a:txBody><a:tcPr/></a:tc></a:tr>
          </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      ])(parts);
    }));
    assert.ok(await page.waitFor(loaded(1)));
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('red cell')`));
    const wanted = [
      ['Plain, ', BLACK], ['then red', RED], ['Red first', RED], [', then plain', BLACK], ['White, ', WHITE], ['red on blue', RED],
      ['Oval, ', WHITE], ['red inside', RED], ['First, ', BLACK], ['red level', RED], ['Second level', GREEN], ['Cell, ', BLACK], ['red cell', RED],
    ];
    const got = [];
    for (const [text] of wanted) got.push([text, (await looks(tab, text)).color]);
    assert.deepEqual(got, wanted);
    // Words that share a color leave it to their box.
    assert.match(read('slides/' + index().order[0] + '.html'), /<p [^>]*color:#ff0000[^>]*>All of it<\/p>/);
    assert.deepEqual(await crashes(tab), []);
  });

  it('takes text and background from the color map of the PowerPoint slide, its layout or its master', async t => {
    const { page, index, read, open } = await emptyDeck(t);
    const map = (background, text) => `bg1="${background}" tx1="${text}" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"`;
    const light = `<p:clrMapOvr><a:overrideClrMapping ${map('lt1', 'dk1')}/></p:clrMapOvr>`, usual = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
    const text = '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>';
    await choose(page, await presentation('Night', 3, parts => {
      themed(parts);
      const master = 'ppt/slideMasters/slideMaster1.xml', layout = 'ppt/slideLayouts/layout.xml';
      // The master is dark. The third slide has a light layout, the second is light itself.
      parts[master] = parts[master].replace('<a:srgbClr val="FAEEDF"/>', '<a:schemeClr val="bg1"/>').replace('<p:sldLayoutIdLst>', `<p:clrMap ${map('dk1', 'lt1')}/><p:sldLayoutIdLst>`)
        .replace('</p:sldMaster>', `<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000">${text}</a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`)
        .replace(position(5500000), position(5500000) + text);
      parts['ppt/slideLayouts/light.xml'] = parts[layout].replace('Team update', 'Light page').replace('</p:sldLayout>', light + '</p:sldLayout>');
      parts['ppt/slideLayouts/_rels/light.xml.rels'] = parts['ppt/slideLayouts/_rels/layout.xml.rels'];
      parts['ppt/slides/_rels/slide3.xml.rels'] = rels(['layout', 'slideLayout', '../slideLayouts/light.xml']);
      for (const [n, own] of [[1, usual], [2, light], [3, usual]]) {
        parts[`ppt/slides/slide${n}.xml`] = parts[`ppt/slides/slide${n}.xml`].replace('</p:cSld>', '</p:cSld>' + own);
      }
      withBoxes([styledBox(40, 'On the text color', [635000, 100000], { own: text }), styledBox(41, 'On the dark one', [4318000, 100000], { own: text.replace('tx1', 'dk1') })])(parts);
    }));
    assert.ok(await page.waitFor(loaded(3)));
    const { order, layouts } = index();
    const paper = file => read(file).match(/<section[^>]*style="background:(#\w+);color:(#\w+)/)?.slice(1);
    const DARK = ['#000000', '#ffffff'], LIGHT = ['#ffffff', '#000000'];
    assert.deepEqual(order.map(id => paper(`slides/${id}.html`)), [DARK, LIGHT, LIGHT]);
    assert.deepEqual(layouts.map(({ name, id }) => [name, paper(`layouts/${id}.html`)]), [['Team update', DARK], ['Light page', LIGHT]]);
    // What the master draws follows the slide it is on.
    const bar = id => read(`slides/${id}.html`).match(/<p [^>]*background:(#\w+)[^>]*>Finance team/)?.[1];
    assert.deepEqual(order.map(bar), ['#ffffff', '#000000', '#000000']);
    const tab = await open(loaded(3));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('On the dark one')`));
    assert.equal((await looks(tab, 'Night 1')).color, 'rgb(255, 255, 255)', 'the title');
    assert.equal((await looks(tab, 'Forecast')).color, 'rgb(255, 255, 255)', 'a text box');
    assert.equal((await looks(tab, 'On the text color')).fill, 'rgb(255, 255, 255)');
    assert.equal((await looks(tab, 'On the dark one')).fill, 'rgb(0, 0, 0)');
    assert.deepEqual(await crashes(tab), []);
  });

  it('keeps the margins of PowerPoint table cells', async t => {
    const { page, root, open } = await emptyDeck(t);
    const cell = (text, margins) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr ${margins}/></a:tc>`;
    await choose(page, await presentation('Margins', 1, withBoxes([`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="50" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="635000" y="4000000"/><a:ext cx="7620000" cy="1270000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/>
      <a:tblGrid><a:gridCol w="2540000"/><a:gridCol w="2540000"/><a:gridCol w="2540000"/></a:tblGrid>
      <a:tr h="1270000">${cell('Usual', '')}${cell('Set in', 'marL="635000" marT="317500"')}${cell('Tight', 'marL="0" marR="0" marT="0" marB="0"')}</a:tr>
      </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`])));
    assert.ok(await page.waitFor(loaded(1)));
    const checked = await run.run(['check', root]);
    assert.equal(checked.code, 0, checked.stdout);
    const tab = await open(loaded(1));
    assert.ok(await tab.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"]')?.textContent.includes('Tight')`));
    const [usual, inset, tight] = await Promise.all(['Usual', 'Set in', 'Tight'].map(words => seat(tab, words)));
    near(usual.left, 14, 'the usual margin from the left');
    near(usual.top, 8, 'the usual margin from the top');
    near(inset.left, 100, 'its own left margin');
    near(inset.top, 51, 'its own top margin');
    near(tight.left, 0, 'no margin from the left');
    near(tight.top, 1, 'no margin from the top');
  });

  it('reports omitted text links without flagging a jump already kept on the entire shape', async t => {
    const { page, read, index } = await emptyDeck(t);
    await choose(page, await presentation('Links', 2, parts => {
      for (const n of [1, 2]) {
        const jump = '<a:hlinkClick action="ppaction://hlinksldjump" r:id="jump"/>';
        const file = `ppt/slides/slide${n}.xml`;
        const key = `ppt/slides/_rels/slide${n}.xml.rels`;
        if (n === 1) parts[file] = parts[file].replace('<p:cNvPr id="3" name="Shape 3"/>',
          `<p:cNvPr id="3" name="Shape 3">${jump}</p:cNvPr>`);
        parts[file] = parts[file].replace('<a:t>Forecast</a:t>', `<a:rPr>${jump}</a:rPr><a:t>Forecast</a:t>`);
        parts[key] = rels(['jump', 'slide', `slide${3 - n}.xml`], ['layout', 'slideLayout', '../slideLayouts/layout.xml']);
      }
    }));
    assert.ok(await page.waitFor(loaded(2)));
    const [first, second] = index().order;
    assert.ok(read('slides/' + first + '.html').includes('data-href="#' + second + '"'));
    assert.match(await importDetails(page), /Some links were left out \(slide 2\)/);
  });
});

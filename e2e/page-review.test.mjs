// End-to-end test of what a page says about itself, in Chrome: what the agent is told of it when it looks (what is on
// screen, text that is cut off), the languages it asks the browser's translator for, and the page saved as Markdown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { openCommentedPage } from './lib/commented-page.mjs';
import { filesIn, nextDownload } from './lib/downloads.mjs';
import { pickExport } from './lib/export-panel.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 60000 };
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
const page = (body, style = '', lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>Test page</title><style>body{margin:0;font:16px/20px system-ui,sans-serif}${style}</style></head><body>${body}</body></html>`;

describe('what a page says about itself', { skip }, () => {
  /** @type {Awaited<ReturnType<typeof openCommentedPage>>} */
  let rig;
  before(async () => {
    rig = await openCommentedPage('page-review');
  });
  after(async () => {
    await rig?.close();
    removeTmp();
  });

  /** Sends the page a message as its shell does, and answers with what `pick` takes from the page's messages. */
  const ask = (message, pick) => rig.inShell(`(() => { window.__heard = []; const pick = ${pick}; addEventListener('message', window.__hear ??= (ev) => { const v = window.__pick(ev.data ?? {}); if (v !== undefined) window.__heard.push(v); }); window.__pick = pick; document.querySelector('#stage iframe').contentWindow.postMessage(${JSON.stringify(message)}, '*'); return 1; })()`)
    .then(() => rig.until(() => rig.inShell('window.__heard.at(-1)')));
  const review = op => ask({ __fr_cmd: { op, n: 9001 } }, '(m) => m.__fr?.op === "answer" && m.__fr.n === 9001 ? { value: m.__fr.value } : undefined').then(heard => heard?.value);
  const cuts = async () => (await review('problems')).filter(line => line.startsWith('text '));

  it('lists what is on screen and not what is there unseen', T, async () => {
    await rig.write(page('<h1>Shown</h1><h2 style="opacity:0">Faded out</h2><h2 style="visibility:hidden">Hidden</h2><h2 style="display:none">Gone</h2><div style="opacity:0"><h3>In a faded box</h3></div><h3>Shown too</h3>'));
    const { outline } = await review('view');
    assert.match(outline, /"Shown"/);
    assert.match(outline, /"Shown too"/);
    assert.doesNotMatch(outline, /Faded out|Hidden|Gone|In a faded box/);
  });

  it('tells the agent of text a box cuts off, also when the text is scaled in it, and of text run into a bottom margin', T, async () => {
    const lines = n => Array.from({ length: n }, (_, i) => `Line ${i + 1}<br>`).join('');
    await rig.write(page(
      `<div class="box" id="plain">${lines(8)}</div><div class="box" id="scaled"><div style="transform:scale(.9)">${lines(8)}</div></div><div class="box" id="margin" style="height:130px;padding-bottom:40px">${lines(6)}</div>`,
      '.box{box-sizing:border-box;margin:10px;width:300px;height:100px;overflow:hidden}',
    ));
    assert.deepEqual(await cuts(), ['text is cut off in #plain', 'text is cut off in #scaled', 'text runs into the bottom margin of #margin']);
  });

  it('says nothing of text that is out of its box on purpose', T, async () => {
    await rig.write(page([
      '<div class="box" id="parked"><p style="position:absolute;top:140px;margin:0">Slides in when the card is pointed at</p></div>',
      '<div class="box" id="clear" style="height:30px;-webkit-text-fill-color:rgba(0,0,0,.1)">Too<br>faint<br>to be<br>read</div>',
      '<span class="box" id="inline" style="height:10px">An inline box<br>clips<br>nothing</span>',
      '<div class="box" id="drawer" style="position:absolute;left:-400px;height:30px">A drawer<br>that waits<br>beside<br>the page</div>',
    ].join(''), 'html{overflow-x:clip}.box{position:relative;margin:10px;width:300px;height:100px;overflow:hidden}'));
    assert.deepEqual(await cuts(), []);
  });

  it('asks the translator by the names it knows, and by the page’s own when it has not that pair', T, async () => {
    const translate = async (target, missing) => {
      await rig.write(page('<p>Dette er en side med litt tekst.</p>', '', 'nb-NO'));
      await rig.inPage(`(window.asked = [], window.Translator = {
        availability: async (pair) => (asked.push(Object.values(pair).join(' > ')), pair.targetLanguage === ${JSON.stringify(missing)} ? 'unavailable' : 'available'),
        create: async ({ monitor, ...pair }) => (asked.push('create ' + Object.values(pair).join(' > ')), { translate: async (text) => '[' + text + ']' }),
      }, 1)`);
      const state = await ask({ __ft_cmd: { action: 'translate', target } }, '(m) => /^(?:translated|error)$/.test(m.__ft_status?.state) ? m.__ft_status : undefined');
      return { state: state?.state, error: state?.error, asked: await rig.inPage('asked'), text: await rig.inPage("document.querySelector('p').textContent") };
    };
    assert.deepEqual(await translate('zh-TW', ''), { state: 'translated', error: undefined, asked: ['no > zh-Hant', 'create no > zh-Hant'], text: '[Dette er en side med litt tekst.]' });
    assert.deepEqual((await translate('zh-HK', 'zh-Hant')).asked, ['no > zh-Hant', 'nb > zh-HK', 'create nb > zh-HK']);
    assert.equal((await translate('no', '')).error, 'no-source-lang', 'Norwegian into Norwegian');
  });

  it('saves the page as Markdown from the Export page: its words as they are now, without what is secret', T, async () => {
    await rig.write(page(`
      <h1>Order <em>form</em></h1><p>Two <strong>kinds</strong> of soil, see <a href="https://example.com/a b_(c)">the list</a>.</p>
      <ul><li>Pots<ul><li>Clay</li></ul></li><li><label><input type="checkbox" id="tick"> Gift wrap</label></li></ul>
      <ol start="3"><li>Third</li></ol>
      <table><tr><th>Item</th><th>Price</th></tr><tr><td>Seeds | mixed</td><td>5</td></tr></table>
      <pre><code class="language-js"><div>const a = 1;</div><div>  a*2</div></code></pre>
      <p>Name: <input id="name"> Card: <input id="card" autocomplete="cc-number"> Pass: <input id="pass" type="password"></p>
      <p><textarea id="note"></textarea></p>
      <div class="stats"><span>42</span><span>orders</span></div>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="A small dot"><script>var hidden = 1;</script>`, '.stats span{margin-right:30px}'));
    await rig.inPage("(document.getElementById('tick').click(), document.getElementById('name').value = 'Ada_L', document.getElementById('card').value = '4242', document.getElementById('pass').value = 'hunter2', document.getElementById('note').value = 'Ring twice', 1)");
    const dir = tmpDir('page-review-downloads');
    await rig.browser.downloadsTo(dir);
    const seen = filesIn(dir);
    await pickExport(rig.page, 'Markdown');
    const file = await nextDownload(dir, seen, 20000);
    assert.ok(file, 'no file was saved');
    assert.equal(file.name, 'Test page.md');
    assert.equal(fs.readFileSync(file.path, 'utf8'), [
      '# Order form', '',
      'Two **kinds** of soil, see [the list](https://example.com/a%20b_%28c%29).', '',
      '- Pots', '  - Clay', '- ● Gift wrap', '',
      '3. Third', '',
      '| Item | Price |', '| --- | --- |', '| Seeds \\| mixed | 5 |', '',
      '```js', 'const a = 1;', '  a*2', '```', '',
      'Name: Ada\\_L Card: Pass:', '',
      'Ring twice', '',
      '42 orders', '',
      'A small dot', '',
    ].join('\n'));
  });
});

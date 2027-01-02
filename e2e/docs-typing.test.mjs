// Writing in a doc, in Chrome with the real keyboard and mouse: addresses that become links, what is pasted, the keys and
// selections beside lists and tables, words from an input method, and what a phone's keyboard is told.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { CARET_SET, chromeSkip, focusTaken } from './lib/editor.mjs';
import { png, until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 60000 };
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));
const MOD = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const SHIFT = { shift: true };
/** An iPhone, as far as the page can tell. */
const IPHONE = `for (const [name, value] of Object.entries({ platform: 'iPhone', maxTouchPoints: 5 })) Object.defineProperty(Navigator.prototype, name, { get: () => value });`;

describe('docs in Chrome: writing', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-typing-state'), 'state'), HOME: tmpDir('docs-typing-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1100, height: 800 });
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** A doc of `markdown`, open, with what a case asks of it. */
  async function open(name, markdown, options = {}) {
    const root = path.join(tmpDir(`docs-typing-${name}`), 'doc');
    const source = path.join(tmpDir(`docs-typing-${name}-src`), 'doc.md');
    fs.writeFileSync(source, markdown);
    const tab = (await docs.json(['import', root, source])).tabs[0].id;
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')?.isContentEditable`, ignore: [/\/favicon\.ico$/], ...options });
    const inDoc = expression => page.evaluate(`((document, window, getSelection) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow, () => frame.contentWindow.getSelection()])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
    /** Where a letter of the text block that reads `text` is, for a script in the page. */
    const spot = (text, offset) => `(() => {
      const block = [...document.querySelectorAll('.doc-text :is(p, h1, h2, h3, pre code)')].find(each => each.textContent.replace(/[\\u200b\\ufeff]/g, '') === ${JSON.stringify(text)});
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let left = ${offset};
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (left <= node.data.length) return [node, left];
        left -= node.data.length;
      }
      return [block, 0];
    })()`;
    const doc = {
      page,
      inDoc,
      onDisk: async () => (await docs.run(['read', root, tab, '--markdown'])).stdout.replace(/^\{.*\}\n/, '').trim(),
      saves: async (expected, message = 'saved') => assert.ok(await until(async () => expected.test(await doc.onDisk()), 8000), `${message}: ${await doc.onDisk()}`),
      /** The blocks of the doc as `tag:words`, a list as its items, links as `[words](address)` and bold words as `**words**`. */
      blocks: () => inDoc(`(() => {
        const read = element => {
          const copy = element.cloneNode(true);
          for (const link of copy.querySelectorAll('a')) link.replaceWith('[' + link.textContent + '](' + link.getAttribute('href') + ')');
          for (const bold of copy.querySelectorAll('strong')) bold.replaceWith('**' + bold.textContent + '**');
          for (const italic of copy.querySelectorAll('em')) italic.replaceWith('_' + italic.textContent + '_');
          return copy.textContent.replace(/[\\u200b\\ufeff]/g, '').replace(/\\u00a0/g, ' ');
        };
        const blocks = [];
        for (const line of document.querySelectorAll('.doc-text :is(p, h1, h2, h3, pre)')) {
          const inside = line.closest('td, th') ? 'cell' : line.closest('li') ? 'li' : line.localName;
          blocks.push(inside + ':' + read(line.querySelector('code') && line.localName === 'pre' ? line.querySelector('code') : line));
        }
        return blocks;
      })()`),
      reads: async (expected, message) => assert.ok(await until(async () => JSON.stringify(await doc.blocks()) === JSON.stringify(expected), 4000), `${message ?? 'the doc'}: ${JSON.stringify(await doc.blocks())}, not ${JSON.stringify(expected)}`),
      sees: async (expression, message) => assert.ok(await until(async () => await inDoc(`!!(${expression})`), 5000), message),
      place: async element => {
        let at = null;
        const middle = `(() => {
          const outer = window.frameElement.getBoundingClientRect();
          const box = (${element})?.getBoundingClientRect();
          return box?.width ? [outer.x + box.x + box.width / 2, outer.y + box.y + box.height / 2] : null;
        })()`;
        assert.ok(await until(async () => (at = await inDoc(middle)) !== null, 5000), `nothing to click: ${element}`);
        return at;
      },
      click: async element => {
        await page.click(...(await doc.place(element)));
        await focusTaken(page);
      },
      /** A click as a hand makes it: the text has the caret by the time the button comes up. */
      slowly: async element => {
        const [x, y] = await doc.place(element);
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
          await page.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
          await focusTaken(page);
        }
      },
      /** The point just before a letter of a line, moved `right` by some pixels. */
      point: async (text, offset, right = 0) => {
        const [x, y] = await inDoc(`(() => {
          const range = document.createRange();
          range.setStart(...${spot(text, offset)});
          const box = range.getBoundingClientRect();
          const outer = window.frameElement.getBoundingClientRect();
          return [outer.x + box.x, outer.y + box.y + box.height / 2];
        })()`);
        return [x + right, y];
      },
      select: async (text, from, to = from) => {
        await inDoc(`(() => {
          document.querySelector('.doc-text').focus();
          getSelection().setBaseAndExtent(...${spot(text, from)}, ...${spot(text, to)});
          ${CARET_SET};
        })()`);
        await focusTaken(page);
      },
      /** What is selected, from the block and letter it starts at to where it ends. */
      selected: () => inDoc(`(() => {
        const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
        const say = (node, offset) => {
          const block = (node.nodeType === 1 ? node : node.parentElement).closest('p, h1, h2, h3, pre');
          if (!block) return 'nowhere';
          const range = document.createRange();
          range.selectNodeContents(block);
          range.setEnd(node, offset);
          return block.textContent.slice(0, 5) + '@' + range.toString().length;
        };
        return say(anchorNode, anchorOffset) + ' to ' + say(focusNode, focusOffset);
      })()`),
      selects: async (expected, message) => assert.ok(await until(async () => (await doc.selected()) === expected, 3000), `${message ?? 'selected'}: ${await doc.selected()}, not ${expected}`),
      paste: async ({ text = '', html = '' }) => {
        await inDoc(`(() => {
          const data = new window.DataTransfer();
          if (${JSON.stringify(html)}) data.setData('text/html', ${JSON.stringify(html)});
          if (${JSON.stringify(text)}) data.setData('text/plain', ${JSON.stringify(text)});
          document.querySelector('.doc-text').dispatchEvent(new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        await focusTaken(page);
      },
      keys: async (...names) => {
        for (const name of names) await page.press(name);
      },
      undo: () => page.press('z', MOD),
      suggesting: async () => {
        await doc.click(`[...document.querySelectorAll('button')].find(button => /^Editing/.test(button.textContent.trim()))`);
        const item = `[...document.querySelectorAll('[role^="menuitem"]')].find(each => each.textContent.trim().startsWith('Suggesting'))`;
        await doc.sees(item, 'no Suggesting');
        await doc.click(item);
      },
      /** Words from an input method, letter by letter, then written as `written`. */
      compose: async (letters, written) => {
        for (let length = 1; length <= letters.length; length++) await page.cdp('Input.imeSetComposition', { text: letters.slice(0, length), selectionStart: length, selectionEnd: length });
        await page.cdp('Input.insertText', { text: written });
      },
    };
    return doc;
  }

  const FIELD = `document.querySelector('input[aria-label="Link URL"]')`;
  const button = name => `document.querySelector('button[aria-label=${JSON.stringify(name)}]')`;
  const menuItem = name => `[...document.querySelectorAll('[role="menuitem"]')].find(each => each.textContent.trim() === ${JSON.stringify(name)})`;
  const paragraph = text => `[...document.querySelectorAll('.doc-text p')].find(each => each.textContent === ${JSON.stringify(text)})`;
  const emoji = `document.querySelector('[role="listbox"][aria-label="Emoji"]')`;

  it('an address half typed in a link’s box is there again after a click elsewhere; Escape and Enter are done with it', T, async () => {
    const doc = await open('link-draft', 'See [the site](https://a.co/x) now.\n\nElsewhere.');
    const edit = async () => {
      await doc.slowly(`document.querySelector('.doc-text a')`);
      await doc.click(button('Edit link'));
      await doc.sees(FIELD, 'the box is not open');
    };
    const holds = async (address, message) => assert.ok(await until(async () => (await doc.inDoc(`${FIELD}?.value`)) === address, 3000), `${message}: ${await doc.inDoc(`${FIELD}?.value`)}`);
    const add = async words => {
      await doc.click(FIELD);
      await doc.page.press('End');
      await doc.page.type(words);
    };
    const leave = async () => {
      await doc.click(paragraph('Elsewhere.'));
      await doc.sees(`!${FIELD}`, 'the box stays open');
    };
    await edit();
    await add('zz');
    await holds('https://a.co/xzz', 'typed');
    await leave();
    assert.match(await doc.onDisk(), /\(https:\/\/a\.co\/x\)/, 'nothing is saved yet');
    await edit();
    await holds('https://a.co/xzz', 'opened again');
    await doc.keys('Escape');
    await doc.sees(`!${FIELD}`, 'Escape leaves it open');
    await doc.click(paragraph('Elsewhere.'));
    await edit();
    await holds('https://a.co/x', 'after Escape');
    await add('yy');
    await leave();
    await edit();
    await holds('https://a.co/xyy', 'opened again');
    await doc.click(FIELD);
    await doc.keys('Enter');
    await doc.saves(/See \[the site\]\(https:\/\/a\.co\/xyy\) now\./);
    await doc.click(paragraph('Elsewhere.'));
    await edit();
    await holds('https://a.co/xyy', 'what was saved');
    assert.deepEqual(doc.page.problems, []);
  });

  it('alt text half typed is there again after a click elsewhere; Escape and Enter are done with it', T, async () => {
    const doc = await open('alt-draft', `![Red square](data:image/png;base64,${png([200, 30, 30], { width: 120, height: 60 }).toString('base64')})\n\nElsewhere.`);
    const box = `document.querySelector('textarea[aria-label="Alt text"]')`;
    const holds = async (text, message) => assert.ok(await until(async () => (await doc.inDoc(`${box}?.value`)) === text, 3000), `${message}: ${await doc.inDoc(`${box}?.value`)}`);
    const edit = async () => {
      await doc.page.rightClick(...(await doc.place(`document.querySelector('.doc-media img')`)));
      await doc.click(menuItem('Edit alt text'));
      await doc.sees(box, 'the box is not open');
      await focusTaken(doc.page);
    };
    const leave = async () => {
      await doc.page.click(300, 500);
      await doc.sees(`!${box}`, 'the box stays open');
    };
    await edit();
    await holds('Red square', 'opened');
    await doc.click(box);
    await doc.page.press('End');
    await doc.page.type(' half');
    await leave();
    await edit();
    await holds('Red square half', 'opened again');
    await doc.page.type(' done');
    await holds('Red square half done', 'the caret is at its end');
    await doc.keys('Escape');
    await doc.sees(`!${box}`, 'Escape leaves it open');
    await edit();
    await holds('Red square', 'after Escape');
    await doc.page.type('A red square');
    await holds('A red square', 'the words the picture has are selected');
    await doc.keys('Enter');
    await doc.saves(/!\[A red square\]/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a typed address becomes a link at the space after it, without the signs around it, and Undo takes back the link alone', T, async () => {
    const doc = await open('typed-links', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.page.type('Go to www.a.com.');
    await doc.reads(['p:Start', 'p:Go to www.a.com.'], 'before the space');
    await doc.page.type(' ');
    await doc.reads(['p:Start', 'p:Go to [www.a.com](https://www.a.com). ']);
    await doc.undo();
    await doc.reads(['p:Start', 'p:Go to www.a.com. '], 'Undo');
    await doc.page.type('then (foo.com/x) or me@a.co, not foo.com nor gone/abc ');
    await doc.reads(['p:Start', 'p:Go to www.a.com. then ([foo.com/x](https://foo.com/x)) or [me@a.co](mailto:me@a.co), not foo.com nor gone/abc ']);
    await doc.page.type('nor $\\text{see www.b.com too}$ and https://c.com/d');
    await doc.keys('Enter');
    await doc.page.type('去看www.d.cn 吧');
    await doc.saves(/then \(\[foo\.com\/x\]\(https:\/\/foo\.com\/x\)\) or \[me@a\.co\]\(mailto:me@a\.co\), not foo\.com nor gone\/abc nor \$\\text\{see www\.b\.com too\}\$ and \[?https:\/\/c\.com\/d/);
    assert.match(await doc.onDisk(), /www\.d\.cn.* 吧$/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('an address pasted over one that shows as its own words takes the place of both; other words only get the address', T, async () => {
    const doc = await open('replace-address', 'Read **https://example.com/a** first.\n\nOr [https://example.com/a](https://example.com/a) then.\n\nOr 看[这里](https://example.com/a)。');
    await doc.select('Or https://example.com/a then.', 3, 24);
    await doc.paste({ text: 'https://example.com/b' });
    await doc.saves(/Or (<https:\/\/example\.com\/b>|\[https:\/\/example\.com\/b\]\(https:\/\/example\.com\/b\)|https:\/\/example\.com\/b) then\./, 'both');
    await doc.page.type('c');
    await doc.sees(`${paragraph('Or https://example.com/bc then.')}`, 'the caret is not at the end of the new address');
    await doc.undo();
    await doc.undo();
    await doc.sees(`${paragraph('Or https://example.com/a then.')}?.querySelector('a')?.getAttribute('href') === 'https://example.com/a'`, 'one Undo does not bring the old one back');
    await doc.select('Or 看这里。', 4, 6);
    await doc.paste({ text: 'https://example.com/b' });
    await doc.sees(`${paragraph('Or 看这里。')}?.querySelector('a')?.getAttribute('href') === 'https://example.com/b'`, 'only the address changes');
    await doc.saves(/看\[这里\]\(https:\/\/example\.com\/b\)。/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('addresses inside pasted words are links, all but the ones in code, and one Undo takes back the paste with them', T, async () => {
    const doc = await open('pasted-links', 'Start end\n\n```\ncode\n```');
    const [before] = await doc.blocks();
    await doc.select('Start end', 6);
    await doc.paste({ text: 'see https://a.co/x and http://b.co?q=1, not c.co or `https://d.co`;' });
    const pasted = 'p:Start see [https://a.co/x](https://a.co/x) and [http://b.co?q=1](http://b.co?q=1), not c.co or https://d.co;end';
    await doc.reads([pasted, 'pre:code']);
    await doc.page.type('more ');
    await doc.reads([pasted.replace('end', 'more end'), 'pre:code'], 'typing on');
    await doc.undo();
    await doc.undo();
    await doc.reads([before, 'pre:code'], 'Undo');
    await doc.select('Start end', 6);
    await doc.paste({ text: 'x', html: '<p>at https://a.co/y <i>now</i></p>' });
    await doc.reads(['p:Start at [https://a.co/y](https://a.co/y) _now_end', 'pre:code'], 'from a page');
    await doc.select('code', 4);
    await doc.paste({ text: ' https://a.co/z' });
    await doc.reads(['p:Start at [https://a.co/y](https://a.co/y) _now_end', 'pre:code https://a.co/z'], 'in code');
    await doc.saves(/^Start at .*https:\/\/a\.co\/y.* [_*]now[_*]end\n\n```\ncode https:\/\/a\.co\/z\n```$/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('code pasted from an editor or a page of code keeps its lines and what they start with; pictures of emoji are text', T, async () => {
    const doc = await open('paste-code', 'Above\n\nEnd');
    await doc.select('End', 3);
    await doc.keys('Enter');
    await doc.paste({ text: 'def f():\n    return 1\n', html: '<pre><div>def f():\n</div><div>    return 1\n</div></pre>' });
    await doc.saves(/```\w*\ndef f\(\):\n {4}return 1\n```/, 'one block of code');
    await doc.select('Above', 5);
    await doc.keys('Enter');
    await doc.paste({ text: 'if (a) {\n  b();\n}', html: '<div class="cm-content" style="white-space: break-spaces"><div class="cm-line">if (a) {</div><div class="cm-line">  b();</div><div class="cm-line">}</div></div>' });
    const lines = async () => (await doc.inDoc(`[...document.querySelectorAll('.doc-text :is(p, pre)')].map(each => each.innerText).join('\\n')`)).replaceAll('\u00a0', ' ');
    assert.ok(await until(async () => /if \(a\) \{\n+ {2}b\(\);\n+\}/.test(await lines()), 4000), `the lines: ${JSON.stringify(await lines())}`);
    await doc.select('Above', 5);
    await doc.paste({ text: ' is 😀 all', html: '<b>,</b> is <img alt="😀" src="https://a.co/s.png" width="20" height="20"> all' });
    await doc.sees(`${paragraph('Above, is 😀 all')}`, `no emoji: ${JSON.stringify(await doc.blocks())}`);
  });

  it('an emoji’s name after a colon opens the menu straight after 你 or ，, not after a letter', T, async () => {
    const doc = await open('emoji', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.page.type('abc:smil');
    await new Promise(done => setTimeout(done, 400));
    assert.equal(await doc.inDoc(`!!${emoji}`), false, 'after a letter');
    await doc.page.type(' 你好:smil');
    await doc.sees(emoji, 'no menu after 你好');
    const [rows, width] = await doc.inDoc(`[${emoji}.querySelectorAll('[role="option"]').length, ${emoji}.getBoundingClientRect().width]`);
    assert.ok(rows > 3 && rows <= 50, `${rows} rows`);
    assert.equal(width, 288);
    await doc.keys('Enter');
    await doc.sees(`!${emoji}`, 'the menu stays');
    await doc.page.type('，:heart');
    await doc.sees(emoji, 'no menu after ，');
    await doc.keys('Escape');
    const [, line] = await doc.blocks();
    assert.match(line, /^p:abc:smil 你好\p{Extended_Pictographic}\S*，:heart$/u);
    await doc.keys('Enter');
    await doc.page.type('abc:smile: and :thinking_face:');
    await doc.reads(['p:Start', line, 'p:abc😄 and 🤔'], 'whole names');
  });

  it('Backspace right after signs turned into a heading, a list, bold words or an arrow gives the signs back', T, async () => {
    const doc = await open('as-typed', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    for (const [typed, turned] of [['# ', 'h1:'], ['- ', 'li:'], ['a **b**', 'p:a **b**'], ['a --> ', 'p:a → '], ['a:smile:', 'p:a😄']]) {
      await doc.page.type(typed);
      await doc.reads(['p:Start', turned], typed);
      await doc.keys('Backspace');
      await doc.sees(`document.querySelectorAll('.doc-text p')[1]?.textContent === ${JSON.stringify(typed)} && !document.querySelector('.doc-text :is(li, strong)')`, `${typed} is not back: ${JSON.stringify(await doc.blocks())}`);
      for (let left = typed.length; left > 0; left--) await doc.keys('Backspace');
      await doc.reads(['p:Start', 'p:'], `${typed} taken out`);
    }
    await doc.page.type('## a');
    await doc.keys('Backspace');
    await doc.reads(['p:Start', 'h2:'], 'a heading with its words taken out');
    await doc.keys('Backspace');
    await doc.reads(['p:Start', 'p:'], 'an empty heading made a plain line');
    await doc.page.type('```js a');
    await doc.keys('Backspace');
    await doc.page.type('b');
    await doc.saves(/^Start\n\n```javascript\nb\n```$/);
    await doc.keys('Backspace', 'Backspace');
    await doc.reads(['p:Start', 'p:'], 'an empty code block taken out');
    await doc.page.type('- ');
    await doc.reads(['p:Start', 'li:']);
    await doc.undo();
    await doc.reads(['p:Start', 'p:- '], 'Undo right after');
    await doc.keys('Backspace');
    await doc.page.type(' ');
    await doc.reads(['p:Start', 'li:']);
    await doc.keys('Backspace');
    await doc.undo();
    await doc.reads(['p:Start', 'li:'], 'Undo');
    await doc.page.type('one');
    await doc.keys('Backspace');
    await doc.reads(['p:Start', 'li:on'], 'after typing on');
    await doc.keys('Enter', 'Enter');
    await doc.page.type('two');
    await doc.select('two', 0);
    await doc.page.type('- ');
    await doc.sees(`document.querySelectorAll('.doc-text ul').length === 1`, 'the item under the list is not one of its own');
    await doc.reads(['p:Start', 'li:on', 'li:two']);
    await doc.select('two', 3);
    await doc.keys('Enter', 'Enter');
    await doc.page.type('> - ');
    await doc.sees(`!!document.querySelector('.doc-text blockquote li')`, 'no list in the quote');
    await doc.keys('Backspace');
    await doc.page.type('words');
    await doc.saves(/^Start\n\n- on\n- two\n\n> \\?- words$/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a date pasted with its numbers first stays text, and other numbers still make a list', T, async () => {
    const doc = await open('dates', 'Start');
    await doc.select('Start', 5);
    for (const text of ['2026. 3. 5. meeting', '3. März 2026', '1. April 2026\n1. Mai 2026']) {
      await doc.keys('Enter');
      await doc.paste({ text });
    }
    const dates = ['p:Start', 'p:2026. 3. 5. meeting', 'p:3. März 2026', 'p:1. April 2026', 'p:1. Mai 2026'];
    await doc.reads(dates);
    await doc.keys('Enter');
    await doc.paste({ text: '1. Buy milk\n1. Buy bread' });
    await doc.reads([...dates, 'li:Buy milk', 'li:Buy bread']);
    await doc.select('Buy bread', 9);
    await doc.keys('Enter', 'Enter');
    await doc.paste({ text: 'In **short**:\n\n5. Mai 2026' });
    await doc.reads([...dates, 'li:Buy milk', 'li:Buy bread', 'p:In **short**:', 'li:Mai 2026'], 'under a line of words');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a numbered list pasted from a page starts where that page did, and one whose numbers are no count is lines', T, async () => {
    const doc = await open('page-numbers', 'Start');
    const numbers = `[...document.querySelectorAll('.doc-text ol')].map(list => (list.getAttribute('start') ?? '1') + ':' + [...list.children].map(item => item.innerText.trim()).join(','))`;
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: 'x', html: '<ol><li>a</li><li value="5">b</li></ol>' });
    const lines = ['p:Start', 'p:1. a', 'p:5. b'];
    await doc.reads(lines);
    await doc.keys('Enter');
    await doc.paste({ text: 'x', html: '<ol start="5"><li>c</li><li>d</li></ol>' });
    await doc.reads([...lines, 'li:c', 'li:d']);
    await doc.keys('Enter', 'Enter');
    await doc.paste({ text: 'x', html: '<p>e</p><ol><li value="1">f</li><li value="2">g</li><li value="1">h</li></ol>' });
    await doc.reads([...lines, 'li:c', 'li:d', 'p:e', 'li:f', 'li:g', 'li:h']);
    assert.deepEqual(await doc.inDoc(numbers), ['5:c,d', '1:f,g', '1:h']);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a numbered list cut in two goes on counting, and one Undo makes it whole again', T, async () => {
    const doc = await open('cut-list', '1. one\n2. two\n3. three\n4. four\n\nafter\n\n5. five');
    const lists = `[...document.querySelectorAll('.doc-text ol')].map(list => (list.getAttribute('start') ?? '1') + ':' + [...list.children].map(item => item.innerText.trim()).join(','))`;
    const count = async (expected, message) => assert.ok(await until(async () => (await doc.inDoc(lists)).join(' ') === expected, 4000), `${message}: ${await doc.inDoc(lists)}`);
    await doc.select('two', 3);
    await doc.keys('Enter', 'Enter');
    await doc.page.type('between');
    await count('1:one,two 3:three,four 5:five', 'cut by an empty item');
    await doc.saves(/^1\. one\n2\. two\n\nbetween\n\n3\. three\n4\. four\n\nafter\n\n5\. five$/);
    await doc.select('three', 0);
    await doc.page.press('Tab', SHIFT);
    await count('1:one,two 3:four 4:five', 'its first item left it');
    await doc.undo();
    await count('1:one,two 3:three,four 5:five', 'Undo');
    await doc.select('one', 3);
    await doc.page.press('Tab', SHIFT);
    await count('1:two 2:three,four 4:five', 'the first item of all left');
    await doc.undo();
    await doc.select('two', 0);
    await doc.page.press('Tab', SHIFT);
    await count('1:one 2:three,four 4:five', 'one item fewer above');
    await doc.undo();
    await count('1:one,two 3:three,four 5:five', 'and Undo');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a heading pasted on an empty line or over a whole one stays a heading, and beside words it is words', T, async () => {
    const doc = await open('pasted-heading', 'Start\n\nwhole\n\n- item\n\n| a | b |\n| --- | --- |\n| c | d |');
    const rest = ['li:item', 'cell:a', 'cell:b', 'cell:c', 'cell:d'];
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: '## Plan\n\nthe steps' });
    await doc.reads(['p:Start', 'h2:Plan', 'p:the steps', 'p:whole', ...rest], 'an empty line');
    await doc.undo();
    await doc.reads(['p:Start', 'p:', 'p:whole', ...rest], 'Undo');
    await doc.paste({ text: 'Plan', html: '<h2>Plan</h2>' });
    await doc.page.type('s');
    await doc.keys('Enter');
    await doc.page.type('next');
    await doc.reads(['p:Start', 'h2:Plans', 'p:next', 'p:whole', ...rest], 'from a page');
    await doc.select('whole', 0, 5);
    await doc.paste({ text: '# All\n\n### Part' });
    await doc.reads(['p:Start', 'h2:Plans', 'p:next', 'h1:All', 'h3:Part', ...rest], 'a whole line');
    await doc.select('next', 4);
    await doc.paste({ text: '## more' });
    await doc.select('item', 4);
    await doc.keys('Enter');
    await doc.paste({ text: '# step' });
    await doc.select('d', 1);
    await doc.paste({ text: 'x', html: '<h2>e</h2><h3>f</h3>' });
    await doc.reads(['p:Start', 'h2:Plans', 'p:nextmore', 'h1:All', 'h3:Part', 'li:item', 'li:# step', 'cell:a', 'cell:b', 'cell:c', 'cell:de', 'cell:f'], 'beside words');
    await doc.saves(/^Start\n\n## Plans\n\nnextmore\n\n# All\n\n### Part\n\n- item\n- \\# step\n/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('in Suggesting, lines pasted are suggested as the blocks they are, and one Undo takes them back', T, async () => {
    const doc = await open('suggested-paste', 'Start\n\nabc def\n\nwhole');
    await doc.suggesting();
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: '## Plan\n\nsteps' });
    await doc.page.type('!');
    await doc.reads(['p:Start', 'h2:Plan', 'p:steps!', 'p:abc def', 'p:whole'], 'an empty line');
    await doc.select('abc def', 3);
    await doc.paste({ text: 'x', html: '<p>x</p><ul><li>y</li></ul><p>z</p>' });
    await doc.reads(['p:Start', 'h2:Plan', 'p:steps!', 'p:abcx', 'li:y', 'p:¶z def', 'p:whole'], 'between words');
    await doc.undo();
    await doc.reads(['p:Start', 'h2:Plan', 'p:steps!', 'p:abc def', 'p:whole'], 'Undo');
    assert.deepEqual(await doc.inDoc(`[getSelection().anchorNode.textContent, getSelection().anchorOffset]`), ['abc def', 3], 'the caret is back where the paste went in');
    await doc.select('whole', 0, 5);
    await doc.paste({ text: '# All\n\nof it' });
    await doc.reads(['p:Start', 'h2:Plan', 'p:steps!', 'p:abc def', 'p:# All', 'p:of it', 'p:whole'], 'a whole line: over words, the signs stay');
    assert.equal(await doc.inDoc(`document.querySelectorAll('.doc-text [data-suggest-op="del"]').length`), 1, 'the line is struck');
    await doc.saves(/^Start\n\nabc def\n\nwhole$/, 'nothing changes until it is accepted');
    assert.deepEqual(doc.page.problems, []);
  });

  it('in Suggesting, a table pasted is suggested as a table, or into the cells of the one it falls in, and a list as items', T, async () => {
    const doc = await open('suggested-table', 'Start\n\n- one\n- two\n\n| q | r |\n| --- | --- |\n| 5 | 6 |');
    const cells = `[...document.querySelectorAll('.doc-text table')].map(table => [...table.querySelectorAll('td, th')].map(cell => cell.textContent.trim()).join('|')).join(' / ')`;
    const holds = async (expected, message) => assert.ok(await until(async () => (await doc.inDoc(cells)) === expected, 4000), `${message}: ${await doc.inDoc(cells)}`);
    await doc.suggesting();
    await doc.select('Start', 5);
    await doc.paste({ text: 'a\tb\nc\td' });
    await holds('a|b|c|d / q|r|5|6', 'after a line');
    await doc.undo();
    await holds('q|r|5|6', 'Undo');
    await doc.select('q', 1);
    await doc.paste({ text: 'a\tb\nc\td' });
    await holds('aq|br|c5|d6', 'in a cell');
    assert.equal(await doc.inDoc(`[...document.querySelectorAll('.doc-text td del, .doc-text th del')].map(each => each.textContent).join('|')`), 'q|r|5|6', 'what was there is struck');
    await doc.undo();
    await holds('q|r|5|6', 'one Undo');
    await doc.select('one', 3);
    await doc.paste({ text: '• x\n• y' });
    assert.ok(await until(async () => (await doc.inDoc(`[...document.querySelectorAll('.doc-text li')].map(item => item.textContent.trim()).join('|')`)) === 'onex|y|two', 4000), 'items of the list');
    await doc.select('Start', 0, 5);
    await doc.paste({ text: '# T\n\n- [x] a\n- b\n\nend' });
    await doc.sees(`[...document.querySelectorAll('.doc-text p')].some(each => each.textContent === '# T')`, 'over words, only a list is read as Markdown');
    assert.equal(await doc.inDoc(`document.querySelectorAll('.doc-text input[type="checkbox"], .doc-text [role="checkbox"]').length`), 2, 'a checklist');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a line of words pasted with a Markdown table right under it keeps the table', T, async () => {
    const doc = await open('table-under-words', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: 'Results\n| a | b |\n| --- | --- |\n| 1 | 2 |\nafter' });
    await doc.reads(['p:Start', 'p:Results', 'cell:a', 'cell:b', 'cell:1', 'cell:2', 'p:after']);
    await doc.page.type('wards');
    await doc.saves(/^Start\n\nResults\n\n\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|\n\nafterwards$/);
    assert.deepEqual(doc.page.problems, []);
  });

  it('words that may be Markdown are pasted as they are, with an offer to format them that goes once the writing goes on', T, async () => {
    const doc = await open('markdown-offer', 'Start\n\n| a |\n| --- |\n| b |');
    const rest = ['cell:a', 'cell:b'];
    const offer = `document.querySelector('[role="dialog"][aria-label="Looks like markdown \u2014 apply formatting?"]')`;
    const choice = name => `[...${offer}.querySelectorAll('button')].find(each => each.textContent === '${name}')`;
    const written = `document.activeElement === document.querySelector('.doc-text')`;
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: '# Title\nbody text' });
    await doc.reads(['p:Start', 'p:# Title', 'p:body text', ...rest], 'pasted');
    await doc.sees(offer, 'no offer');
    assert.equal(await doc.inDoc(written), true, 'the caret stays in the text');
    const [box, line] = await doc.inDoc(`[${offer}, ${paragraph('body text')}].map(each => (({ top, bottom }) => ({ top, bottom }))(each.getBoundingClientRect()))`);
    assert.ok(box.top >= line.bottom - 4 && box.top < line.bottom + 24, `under the words: ${JSON.stringify([box, line])}`);
    await doc.click(choice('Apply'));
    await doc.reads(['p:Start', 'h1:Title', 'p:body text', ...rest], 'Apply');
    await doc.sees(`!${offer} && ${written}`, 'the offer stays, or takes the focus');
    await doc.saves(/^Start\n\n# Title\n\nbody text\n/);
    await doc.undo();
    await doc.reads(['p:Start', 'p:# Title', 'p:body text', ...rest], 'Undo goes back to the words');
    await doc.sees(`!${offer}`, 'offered again');
    await doc.saves(/^Start\n\n\\# Title\n\nbody text\n/, 'written so that it reads as words');
    for (const [how, go] of [
      ['Dismiss', () => doc.click(choice('Dismiss'))],
      ['Escape', () => doc.keys('Escape')],
      ['typing', () => doc.page.type('x')],
    ]) {
      await doc.keys('Enter');
      await doc.paste({ text: '# Title\nbody text' });
      await doc.sees(offer, `no offer before ${how}`);
      await go();
      await doc.sees(`!${offer} && ${written}`, `still there after ${how}`);
    }
    await doc.suggesting();
    await doc.keys('Enter');
    await doc.paste({ text: '# Other\nlast words' });
    await doc.sees(`[...document.querySelectorAll('.doc-text p')].some(each => each.textContent.endsWith('last words'))`, 'not pasted in Suggesting');
    assert.equal(await doc.inDoc(`!${offer}`), true, 'offered in Suggesting');
    assert.deepEqual(doc.page.problems, []);
  });

  it('names with underscores stay as they are when pasted; Markdown around words, and __words__ typed, still turn bold', T, async () => {
    const doc = await open('emphasis', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: 'call __init__ and __foo__(self) and a_b_c' });
    await doc.keys('Enter');
    await doc.paste({ text: 'plain **bold** and _it_ here' });
    await doc.keys('Enter');
    await doc.page.type('now __init__');
    await doc.reads(['p:Start', 'p:call __init__ and __foo__(self) and a_b_c', 'p:plain **bold** and _it_ here', 'p:now **init**']);
  });

  it('bars in a pasted Markdown table that are in code, a link or one cell too many are words', T, async () => {
    const doc = await open('pipes', 'Start');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.paste({ text: '| A | B |\n| --- | --- |\n| p | q | r |\n| `x|y` | 2 |\n| [t|u](https://z.co) | 3 |' });
    await doc.reads(['p:Start', 'cell:A', 'cell:B', 'cell:p', 'cell:q | r', 'cell:x|y', 'cell:2', 'cell:[t|u](https://z.co)', 'cell:3', 'p:']);
    await doc.saves(/\| p \| q \\\\\| r \|\n\| `x\\\|y` \| 2 \|\n\| \[t\\\\\|u\]\(https:\/\/z\.co\) \| 3 \|/);
  });

  it('Backspace at the start of a list item and Delete at the end of one join it to the next, and leave no empty item', T, async () => {
    const doc = await open('list-keys', '- One\n- Two\n- Three\n\nAfter\n\nMore');
    await doc.select('Two', 0);
    await doc.keys('Backspace');
    await doc.reads(['li:OneTwo', 'li:Three', 'p:After', 'p:More'], 'Backspace');
    await doc.undo();
    await doc.reads(['li:One', 'li:Two', 'li:Three', 'p:After', 'p:More'], 'Undo');
    await doc.select('One', 3);
    await doc.keys('Delete');
    await doc.reads(['li:OneTwo', 'li:Three', 'p:After', 'p:More'], 'Delete');
    await doc.select('Three', 5);
    await doc.keys('Delete');
    await doc.reads(['li:OneTwo', 'li:ThreeAfter', 'p:More'], 'Delete at the end of the list');
    await doc.select('More', 0);
    await doc.keys('Backspace');
    await doc.reads(['li:OneTwo', 'li:ThreeAfterMore'], 'a paragraph under a list joins its last item');
    await doc.saves(/^- OneTwo\n- ThreeAfterMore$/);
  });

  it('what is taken out from a line of text into a table goes cell by cell, and one Undo brings it back', T, async () => {
    const markdown = 'Above words.\n\n| A | B |\n| --- | --- |\n| one | two |\n\nBelow words.';
    const doc = await open('into-table', markdown);
    const whole = ['p:Above words.', 'cell:A', 'cell:B', 'cell:one', 'cell:two', 'p:Below words.'];
    const drag = async () => {
      await doc.page.dragMouse(await doc.point('Above words.', 6), await doc.point('two', 2));
      await doc.selects('Above@6 to two@2');
    };
    await drag();
    await doc.keys('Backspace');
    await doc.reads(['p:Above ', 'cell:', 'cell:', 'cell:', 'cell:o', 'p:Below words.'], 'Backspace');
    await doc.saves(/^Above ?\n\n\| +\| +\|\n\| --- \| --- \|\n\| +\| o \|\n\nBelow words\.$/);
    await doc.undo();
    await doc.reads(whole, 'Undo');
    await doc.selects('Above@6 to two@2', 'and what was selected');
    await doc.page.type('X');
    await doc.reads(['p:Above X', 'cell:', 'cell:', 'cell:', 'cell:o', 'p:Below words.'], 'a letter');
    await doc.undo();
    await doc.reads(whole, 'Undo');
    await doc.saves(/^Above words\./);
    await doc.suggesting();
    await doc.click(paragraph('Below words.'));
    await drag();
    await doc.page.type('X');
    const struck = `[...document.querySelectorAll('.doc-text del[data-suggest-id]')].map(each => each.textContent).join('|')`;
    assert.ok(await until(async () => (await doc.inDoc(struck)) === 'words.|A|B|one|tw', 4000), `struck in Suggesting: ${await doc.inDoc(struck)}`);
    assert.equal((await doc.onDisk()).trim(), markdown, 'nothing changes until it is accepted');
    await doc.undo();
    await doc.reads(whole, 'Undo in Suggesting');
    await doc.selects('Above@6 to two@2', 'and what was selected');
    assert.deepEqual(doc.page.problems, []);
  });

  it('Backspace at the start of the line under a table goes into its last cell', T, async () => {
    const doc = await open('under-table', '| A | B |\n| --- | --- |\n| one | two |\n\nBelow words.');
    await doc.select('Below words.', 0);
    await doc.keys('Backspace');
    await doc.selects('two@3 to two@3');
    await doc.reads(['cell:A', 'cell:B', 'cell:one', 'cell:two', 'p:Below words.'], 'nothing is taken out');
    await doc.keys('Backspace');
    await doc.reads(['cell:A', 'cell:B', 'cell:one', 'cell:tw', 'p:Below words.'], 'the next one deletes there');
    assert.deepEqual(doc.page.problems, []);
  });

  it('[ ] typed at the start of an item makes a checklist of its whole list', T, async () => {
    const doc = await open('checklist', 'Start\n\n- one\n- two');
    await doc.select('Start', 5);
    await doc.keys('Enter');
    await doc.page.type('- [ ] milk');
    await doc.keys('Enter');
    await doc.page.type('bread');
    await doc.saves(/^Start\n\n- \[ \] milk\n- \[ \] bread\n/);
    await doc.select('two', 0);
    await doc.page.type('[x] ');
    await doc.saves(/- \[ \] one\n- \[x\] two$/, 'the items above it too');
    await doc.keys('Backspace');
    await doc.saves(/- one\n- \\\[x\\?\] two$/, 'Backspace takes the change back');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a selection from the text to a table’s edge stops before it, and Shift with an arrow takes the table whole', T, async () => {
    const doc = await open('tables', 'Above words.\n\n| A | B |\n| --- | --- |\n| one | two |\n\nBelow words.');
    await doc.page.dragMouse(await doc.point('Above words.', 6), await doc.point('A', 0, 1));
    await doc.selects('Above@6 to Above@12', 'dragged to the start of the first cell');
    await doc.click(paragraph('Below words.'));
    await doc.page.dragMouse(await doc.point('Above words.', 6), await doc.point('two', 2));
    await doc.selects('Above@6 to two@2', 'dragged into a cell');
    await doc.click(paragraph('Below words.'));
    await doc.select('Above words.', 6);
    await doc.page.press('ArrowDown', SHIFT);
    await doc.selects('Above@6 to Below@0', 'Shift and Down');
    await doc.page.press('ArrowUp', SHIFT);
    await doc.selects('Above@6 to Above@12', 'and Up again');
    await doc.select('Below words.', 1);
    await doc.page.press('ArrowLeft', SHIFT);
    await doc.page.press('ArrowLeft', SHIFT);
    await doc.selects('Below@1 to Above@12', 'Shift and Left');
  });

  it('a press on a scroll bar in the text and the first press after leaving it do what they do elsewhere', T, async () => {
    const row = cell => `| ${Array.from({ length: 14 }, (_, index) => cell(index)).join(' | ')} |`;
    const doc = await open('presses', `Above words.\n\n${row(index => `heading${index}`)}\n${row(() => '---')}\n${row(index => `cell${index}`)}\n\nBelow words.`);
    await doc.page.dragMouse(await doc.point('Above words.', 0), await doc.point('Above words.', 5));
    await doc.selects('Above@0 to Above@5');
    const bar = `(() => {
      if (!document.querySelector('#bars')) document.head.append(Object.assign(document.createElement('style'), { id: 'bars', textContent: '.doc-text *::-webkit-scrollbar { height: 14px } .doc-text *::-webkit-scrollbar-thumb { background: #555 }' }));
      const wide = [...document.querySelectorAll('.doc-text *')].find(each => each.scrollWidth > each.clientWidth + 2 && each.offsetHeight > each.clientHeight + 2);
      const outer = window.frameElement.getBoundingClientRect();
      const box = wide.getBoundingClientRect();
      return [outer.x + box.x + 30, outer.y + box.bottom - 6, wide.scrollLeft];
    })()`;
    const [x, y] = await doc.inDoc(bar);
    await doc.page.dragMouse([x, y], [x + 80, y]);
    assert.ok((await doc.inDoc(bar))[2] > 0, 'the bar did not move the table');
    await doc.selects('Above@0 to Above@5', 'after the bar');
    await doc.inDoc(`document.body.append(Object.assign(document.createElement('input'), { id: 'away' })) ?? document.querySelector('#away').focus()`);
    await focusTaken(doc.page);
    await doc.page.click(...(await doc.point('Below words.', 6)));
    await doc.selects('Below@6 to Below@6', 'the first press');
    await doc.page.type('X');
    await doc.sees(paragraph('Below Xwords.'), 'it does not write there');
  });

  it('words from an input method take the place of a selected link or formula, and Undo brings it back', T, async () => {
    const doc = await open('compose', 'Go to [linked words](https://a.co/x) now.\n\nSum $x^2$ of all.');
    await doc.select('Go to linked words now.', 6, 18);
    await doc.compose('nihao', '你好');
    await doc.sees(`${paragraph('Go to 你好 now.')} && !document.querySelector('.doc-text a')`, `over a link: ${JSON.stringify(await doc.blocks())}`);
    await doc.undo();
    await doc.sees(`document.querySelector('.doc-text a')?.textContent === 'linked words'`, 'Undo');
    await doc.click(`document.querySelector('.doc-formula')`);
    await doc.sees(`document.querySelector('.doc-formula-picked')`, 'the formula is not selected');
    await doc.compose('nihao', '你好');
    await doc.saves(/Sum 你好 of all\.$/, 'over a formula');
    await doc.undo();
    await doc.saves(/Sum \$x\^2\$ of all\.$/, 'Undo');
    await doc.select('Go to linked words now.', 22);
    await doc.keys('Enter');
    await doc.compose('hangul', '한글');
    await doc.keys('Enter');
    await doc.compose('kanji', '漢字');
    await doc.saves(/ now\n\n한글\n\n漢字\.\n/, 'each word once');
  });

  it('an item the browser splits itself while a word is composed takes its own list along, as Enter does', T, async () => {
    const doc = await open('split', '- One two\n  - inside\n- Last');
    await doc.select('One two', 4);
    // What Safari does to the page for Enter while a word is composed: the rest of the line in an item of its own.
    await doc.inDoc(`(() => {
      const line = ${paragraph('One two')};
      const item = line.closest('li');
      const text = line.firstChild;
      const next = item.cloneNode(false);
      const rest = line.cloneNode(false);
      rest.append(text.splitText(4));
      next.append(rest);
      item.after(next);
      getSelection().collapse(rest.firstChild, 0);
    })()`);
    await doc.saves(/^- One ?\n- two\n+ +- inside\n- Last$/);
  });

  it('code asks the keyboard for no corrections; on a computer the text around it asks for nothing', T, async () => {
    const doc = await open('keyboard', 'Words\n\n```js\nlet x = 1;\n```');
    const text = `document.querySelector('.doc-text')`;
    const asked = () => doc.inDoc(`['autocorrect', 'autocapitalize'].map(name => ${text}.getAttribute(name))`);
    assert.deepEqual(await doc.inDoc(`(code => [code.getAttribute('autocorrect'), code.getAttribute('autocapitalize'), code.spellcheck])(document.querySelector('.doc-text pre code'))`), ['off', 'off', false]);
    assert.deepEqual(await asked(), [null, null]);
    await doc.select('let x = 1;', 3);
    await doc.page.type('X');
    assert.deepEqual(await asked(), [null, null], 'in the code');
    await doc.page.press('f', MOD);
    const field = `document.querySelector('input[aria-label="Find in document"]')`;
    await doc.sees(field, 'no find bar');
    assert.equal(await doc.inDoc(`${field}.enterKeyHint`), 'go');
    assert.equal(await doc.inDoc(`!!${field}.closest('[data-ui-keyboard-lift]')`), true);
  });

  it('on an iPhone the text asks for no corrections while the caret is in code, and typing goes on through the change', T, async () => {
    const doc = await open('iphone', 'Words\n\n```js\nlet x = 1;\n```', { beforeLoad: IPHONE });
    const asked = () => doc.inDoc(`['autocorrect', 'autocapitalize'].map(name => document.querySelector('.doc-text').getAttribute(name)).join()`);
    const asks = async (expected, message) => assert.ok(await until(async () => (await asked()) === expected, 3000), `${message}: ${await asked()}`);
    await doc.inDoc(`(window.__turns = []) && document.querySelector('.doc-text').addEventListener('focus', () => window.__turns.push(document.querySelector('.doc-text').getAttribute('autocapitalize')))`);
    await doc.select('Words', 5);
    await asks(',', 'in the words');
    await doc.select('let x = 1;', 10);
    await asks('off,none', 'in the code');
    await doc.page.type(' // a');
    await doc.sees(`document.activeElement === document.querySelector('.doc-text')`, 'the text lost the focus');
    await doc.select('Words', 5);
    await asks(',', 'back in the words');
    await new Promise(done => setTimeout(done, 200));
    await doc.page.type(' too');
    await doc.saves(/^Words too\n\n```\w+\nlet x = 1; \/\/ a\n```$/);
  });

  it('on an iPhone a Korean word stays in its cell when the caret goes on to the next', T, async () => {
    const doc = await open('korean', '| 가 | B |\n| --- | --- |\n| one | two |', { beforeLoad: IPHONE });
    await doc.select('가', 1);
    await doc.page.type('나');
    await doc.page.press('a');
    // What ends the word for the keyboard: the text lets the focus go for a moment.
    await doc.inDoc(`(() => { window.__rests = 0; const text = document.querySelector('.doc-text'); text.blur = () => { window.__rests++; HTMLElement.prototype.blur.call(text); }; })()`);
    const rests = async count => {
      await new Promise(done => setTimeout(done, 200));
      assert.equal(await doc.inDoc('window.__rests'), count);
    };
    await doc.page.press('Tab');
    await rests(1);
    await doc.compose('다', '다');
    await doc.reads(['cell:가나', 'cell:다', 'cell:one', 'cell:two']);
    await doc.select('one', 3);
    await doc.page.press('a');
    await doc.page.press('Tab');
    await rests(1);
    await doc.sees(`document.activeElement === document.querySelector('.doc-text')`, 'the text lost the focus');
  });
});

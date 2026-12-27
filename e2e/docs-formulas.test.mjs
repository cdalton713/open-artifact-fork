// Formulas in a line of text, in Chrome with the real keyboard and mouse: made as they are typed and from the slash menu,
// selected, opened and changed, walked through with the arrow keys, suggested, and saved as LaTeX.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { chromeSkip, focusTaken } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 60000 };
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));

describe('docs in Chrome: formulas in a line of text', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-formulas-state'), 'state'), HOME: tmpDir('docs-formulas-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1100, height: 800 });
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** A doc of `markdown`, open, with what a case asks of it. */
  async function open(name, markdown) {
    const root = path.join(tmpDir(`docs-formulas-${name}`), 'doc');
    const source = path.join(tmpDir(`docs-formulas-${name}-src`), 'doc.md');
    fs.writeFileSync(source, markdown);
    const tab = (await docs.json(['create', root, '--markdown', source, '--name', 'Formulas'])).lids.f;
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')`, ignore: [/\/favicon\.ico$/] });
    const inDoc = expression => page.evaluate(`((document, window) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
    /** The last line, its formulas as `⟨LaTeX⟩` and the open one as `⟨LaTeX|⟩`. */
    const line = () => inDoc(`(() => {
      const copy = [...document.querySelectorAll('.doc-text > p')].at(-1).cloneNode(true);
      for (const code of copy.querySelectorAll('code[data-language="latex"]')) {
        const drawn = code.querySelector('.doc-formula');
        for (const drawing of code.querySelectorAll('.doc-formula')) drawing.remove();
        code.textContent = '⟨' + code.textContent + (drawn ? '' : '|') + '⟩';
      }
      return copy.textContent;
    })()`);
    return {
      page,
      inDoc,
      onDisk: async () => (await docs.run(['read', root, tab, '--markdown'])).stdout.trim().split('\n').at(-1),
      view: async () => (await docs.run(['read', root, tab, '--view'])).stdout,
      reads: async (expected, message) => assert.ok(await until(async () => (await line()) === expected, 4000), `${message ?? 'the line'}: ${JSON.stringify(await line())}, not ${JSON.stringify(expected)}`),
      /** The formula selected as a whole. */
      picks: async (tex, how) => assert.ok(await until(async () => await inDoc(`document.querySelector('.doc-text .doc-formula-picked')?.textContent ?? null`) === tex, 3000), `${how} does not select ${tex}`),
      saves: async (read, expected) => assert.ok(await until(async () => expected.test(await read()), 8000), `saved: ${await read()}`),
      async click(element, times = 1) {
        const at = await inDoc(`(() => {
          const outer = window.frameElement.getBoundingClientRect();
          const box = (${element}).getBoundingClientRect();
          return [outer.x + box.x + box.width / 2, outer.y + box.y + box.height / 2];
        })()`);
        if (times === 1) await page.click(...at);
        else await page.clickTimes(...at, times);
        await focusTaken(page);
      },
      toEnd: async () => {
        await inDoc(`(() => {
          document.querySelector('.doc-text').focus();
          const range = document.createRange();
          range.selectNodeContents([...document.querySelectorAll('.doc-text > p')].at(-1));
          range.collapse(false);
          window.getSelection().removeAllRanges();
          window.getSelection().addRange(range);
        })()`);
        await focusTaken(page);
      },
      keys: async (...names) => {
        for (const name of names) await page.press(name);
      },
    };
  }

  const FORMULA = `document.querySelector('.doc-text .doc-formula')`;

  it('dollar signs around LaTeX become a formula as the typing goes on; Backspace takes it back; money stays', T, async () => {
    const doc = await open('typed', 'Start');
    await doc.toEnd();
    await doc.page.type(' $5 to $10, $HOME, so $E = mc^2$');
    await doc.reads('Start $5 to $10, $HOME, so $E = mc^2$', 'it waits for what comes after the last sign');
    await doc.page.type(' ');
    await doc.reads('Start $5 to $10, $HOME, so ⟨E = mc^2⟩ ');
    assert.ok(await until(async () => await doc.inDoc(`!!${FORMULA}?.querySelector('.katex-html')`), 8000), 'not drawn');
    await doc.keys('Backspace');
    await doc.reads('Start $5 to $10, $HOME, so $E = mc^2$ ', 'Backspace');
    await doc.page.type('and $x_1$.');
    await doc.reads('Start $5 to $10, $HOME, so $E = mc^2$ and ⟨x_1⟩.');
    await doc.saves(doc.onDisk, /so \\\$E \S* ?mc\^2\$ and \$x_1\$\.$/);
    assert.match(await doc.view(), /<t id='[^']+' marks='code' language='latex'>x_1<\/t>/);
  });

  it('the dollar signs a doc already had stay as they are, also when typing beside them', T, async () => {
    const doc = await open('kept', 'Write \\$x$ for');
    await doc.reads('Write $x$ for');
    await doc.toEnd();
    await doc.page.type(' this. ');
    await doc.reads('Write $x$ for this. ');
    await doc.saves(doc.onDisk, /^Write \\\$x\$ for this\.$/);
  });

  it('Inline formula in the slash menu starts one: its LaTeX, then Enter', T, async () => {
    const doc = await open('slash', 'Let');
    await doc.toEnd();
    await doc.page.type(' /inline f');
    assert.ok(await until(async () => await doc.inDoc(`[...document.querySelectorAll('[role="option"]')].some(row => row.textContent.includes('Inline formula'))`), 4000), 'not in the menu');
    await doc.keys('Enter');
    assert.ok(await until(async () => await doc.inDoc(`!!document.querySelector('.doc-formula-empty')`), 3000), 'no empty formula');
    await doc.page.type('y^2');
    await doc.keys('Enter');
    await doc.page.type(' be');
    await doc.reads('Let ⟨y^2⟩ be');
    await doc.saves(doc.onDisk, /^Let \$y\^2\$ be$/);
  });

  it('a click selects a formula, Enter opens its LaTeX, Escape draws it again; a double-click opens it too', T, async () => {
    const doc = await open('opened', 'Above\n\nHere $a + b$ stands.');
    await doc.reads('Here ⟨a + b⟩ stands.');
    await doc.click(FORMULA);
    await doc.picks('a + b', 'a click');
    await doc.keys('Enter');
    await doc.reads('Here ⟨a + b|⟩ stands.', 'Enter');
    await doc.keys('Escape');
    await doc.reads('Here ⟨a + b⟩ stands.', 'Escape');
    await doc.click(FORMULA, 2);
    await doc.reads('Here ⟨a + b|⟩ stands.', 'a double-click');
    await doc.click(`document.querySelector('.doc-text > p')`);
    await doc.reads('Here ⟨a + b⟩ stands.', 'a click elsewhere');
    await doc.click(FORMULA);
    await doc.keys('Enter');
    await doc.page.type(' + c');
    await doc.keys('Escape');
    await doc.reads('Here ⟨a + b + c⟩ stands.', 'typed into');
    await doc.saves(doc.onDisk, /^Here \$a \+ b \+ c\$ stands\.$/);
  });

  it('the arrow keys go to a formula, through it and out on the other side', T, async () => {
    const doc = await open('walked', 'ab $x^2$ c');
    await doc.toEnd();
    await doc.keys('ArrowLeft', 'ArrowLeft', 'ArrowLeft');
    await doc.picks('x^2', 'the left arrow from its right');
    await doc.keys('ArrowLeft');
    await doc.page.type('-');
    await doc.reads('ab -⟨x^2⟩ c');
    await doc.keys('ArrowRight', 'ArrowRight');
    await doc.page.type('+');
    await doc.reads('ab -⟨x^2⟩+ c');
    await doc.keys('Backspace');
    await doc.reads('ab -⟨x^2⟩ c', 'Backspace takes the letter after it');
    await doc.keys('Backspace');
    await doc.picks('x^2', 'Backspace after it');
    await doc.keys('Backspace');
    await doc.reads('ab - c');
  });

  it('what cannot be drawn shows as its source; pasted Markdown brings formulas', T, async () => {
    const doc = await open('pasted', 'Bad $\\nope{x}$ here');
    assert.ok(await until(async () => await doc.inDoc(`${FORMULA}?.dataset.formula === 'error' && ${FORMULA}.textContent === '\\\\nope{x}' && !!${FORMULA}.title`), 8000), 'its source does not stand in');
    await doc.toEnd();
    await doc.inDoc(`(() => {
      const data = new window.DataTransfer();
      data.setData('text/plain', ', **so** $\\\\frac{1}{2}$ for $5');
      document.querySelector('.doc-text').dispatchEvent(new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await doc.reads('Bad ⟨\\nope{x}⟩ here, so ⟨\\frac{1}{2}⟩ for $5');
    await doc.saves(doc.onDisk, /\*\*so\*\* \$\\frac\{1\}\{2\}\$ for \$5$/);
  });

  it('in Suggesting a formula is added and changed as a suggestion', T, async () => {
    const doc = await open('suggested', 'Base $k$ end');
    await doc.click(`[...document.querySelectorAll('button')].find(button => /^Editing/.test(button.textContent.trim()))`);
    const suggesting = `[...document.querySelectorAll('[role^="menuitem"]')].find(item => item.textContent.trim().startsWith('Suggesting'))`;
    assert.ok(await until(async () => await doc.inDoc(`!!${suggesting}`), 4000), 'no Suggesting');
    await doc.click(suggesting);
    await doc.toEnd();
    await doc.page.type(' $n^2$ ok');
    await doc.reads('Base ⟨k⟩ end ⟨n^2⟩ ok');
    await doc.saves(doc.view, /<ins s='sg_[^']+'>.*language='latex'>n\^2</s);
    await doc.saves(doc.onDisk, /^Base \$k\$ end$/);
  });
});

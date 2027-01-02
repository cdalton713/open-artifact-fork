// Going over a doc, in Chrome with the real keyboard and mouse: the boxes for comments and links take what is typed as
// they come up, the list of comments answers its key, the typos of a tab are listed and decided there, a reply on a
// suggestion that was decided meanwhile keeps its words, and the agent's names say whom it worked for. Last, with a fake
// model behind the page's grant: the typos it finds, the lines it takes out and the reasons it gives.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { CARET_SET, buttonNamed, chromeSkip, clickOn, focusTaken } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { byText, clickOn as clickOnHost } from './lib/host-page.mjs';
import { install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const shot = screenshots();
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));

/** What a case does with the editor in `page`. Expressions are read in the editor's own frame. */
function hands(page) {
  const inDoc = expression => page.evaluate(`((document, window) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
  const shows = async (expression, message, ms = 6000) => assert.ok(await until(async () => await inDoc(expression).catch(() => null), ms), `${message}\n${await inDoc('document.body.innerText').catch(String)}`);
  /** The middle of `element`, once it holds still there. */
  const place = async element => {
    let at = null;
    assert.ok(await until(async () => {
      const was = at;
      at = await inDoc(`(() => {
        const target = (${element});
        const box = target?.getBoundingClientRect();
        if (!box?.width) return null;
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        const hit = document.elementFromPoint(x, y);
        const outer = window.frameElement.getBoundingClientRect();
        return hit && target.contains(hit) ? [outer.x + x, outer.y + y] : null;
      })()`);
      return at && was && at[0] === was[0] && at[1] === was[1];
    }, 8000, 60), `not there to press: ${element}\n${await inDoc('document.body.innerText')}`);
    return at;
  };
  const click = async element => {
    await page.click(...await place(element));
    await focusTaken(page);
  };
  return {
    page,
    inDoc,
    shows,
    click,
    async openList() {
      await clickOn(page, `document.querySelector('[data-comments-button] button[aria-label="More comment options"]')`);
      await clickOn(page, `[...document.querySelectorAll('[role^="menuitem"]')].find(item => item.textContent.trim().startsWith('Show all comments'))`);
      await shows(`!!${list}`, 'the list of comments did not open');
    },
    /** Selects `words`, as a mouse would. */
    async select(words) {
      assert.ok(await inDoc(`(() => {
        const walker = document.createTreeWalker(document.querySelector('.doc-text'), 4);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(${JSON.stringify(words)});
          if (at < 0) continue;
          document.querySelector('.doc-text').focus();
          window.getSelection().setBaseAndExtent(node, at, node, at + ${words.length});
          ${CARET_SET};
          return true;
        }
        return false;
      })()`), `no “${words}” in the text`);
      await focusTaken(page);
    },
    text: () => inDoc(`[...document.querySelectorAll('.doc-text > *')].map(line => line.textContent).join('\\n')`),
    said: words => `[...document.querySelectorAll('[aria-live]')].some(region => region.textContent.includes(${JSON.stringify(words)}))`,
  };
}

const list = `document.querySelector('aside[aria-label="Comments"]')`;
const typos = `document.querySelector('aside[aria-label="Comments"] [data-typos]')`;
const labels = selector => `[...(${typos})?.querySelectorAll('${selector}') ?? []].map(row => row.textContent.trim())`;

describe('docs in Chrome: going over a doc', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-review-state'), 'state'), HOME: tmpDir('docs-review-home'), OPEN_ARTIFACTS_USER: 'Ann Lee' });
    browser = await launch({ width: 1360, height: 860 });
    await browser.downloadsTo(tmpDir('docs-review-downloads'));
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  async function make(name, markdown) {
    const root = path.join(tmpDir(`docs-review-${name}`), 'doc');
    const source = path.join(tmpDir(`docs-review-${name}-src`), 'doc.md');
    fs.writeFileSync(source, markdown);
    const tab = (await docs.json(['create', root, '--markdown', source, '--name', 'Review'])).lids.f;
    return { root, tab, onDisk: async () => (await docs.run(['read', root, tab, '--markdown'])).stdout, view: async () => (await docs.run(['read', root, tab, '--view'])).stdout };
  }

  async function open(root) {
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')`, settle: 400, ignore: [/\/favicon\.ico$/] });
    return hands(page);
  }

  // The box is drawn a few frames after it is asked for. Letters typed in between went into the text, over the words the
  // comment was about.
  it('letters typed while a comment or link box comes up go into the box, not over the selected words', T, async () => {
    const { root, onDisk } = await make('keys', '# Dates\n\nDelivery date and review date are both open\n');
    const doc = await open(root);
    const { page } = doc;
    const words = await doc.text();
    // A slow machine: the page's frames come late.
    await doc.inDoc(`(() => { window.requestAnimationFrame = done => window.setTimeout(() => done(window.performance.now()), 400); })()`);
    const box = `document.querySelector('[data-comment-card="new"] textarea')`;

    await doc.select('Delivery');
    await page.press('m', { ...mod, alt: true });
    await page.type('abc');
    await page.press('Backspace');
    await page.type('d e');
    await doc.shows(`[...document.querySelectorAll('[role="status"].sr-only')].some(e => e.textContent === 'Loading…')`, 'nothing said that the box is coming');
    await doc.shows(`${box}?.value === 'abd e' && document.activeElement === ${box}`, 'the box does not have what was typed');
    assert.equal(await doc.text(), words, 'the letters went into the text');
    await page.type('f');
    await page.press('Enter');
    assert.ok(await until(async () => (await docs.json(['comments', root, '--json'])).threads[0]?.messages[0].text === 'abd ef', 8000), 'the comment is not on disk');

    // Escape before it is up: the words are shown, to copy, and the text has the keyboard.
    await doc.select('review');
    await page.press('m', { ...mod, alt: true });
    await page.type('lost?');
    await page.press('b', mod);
    await page.press('Escape');
    const toast = words => `[...document.querySelectorAll('[data-toast]')].some(toast => ${JSON.stringify(words)}.every(part => toast.textContent.includes(part)))`;
    await doc.shows(toast(['Not sent', 'lost?', 'Copy']), 'the words given up are not shown');
    await doc.shows(toast(['Formatting wasn’t applied.']), 'nothing said that ⌘B did nothing');
    assert.equal(await doc.text(), words, 'the letters went into the text');
    assert.equal(await doc.inDoc(`!!${box}`), false, 'the box came up after Escape');

    // A picture pasted meanwhile.
    await doc.select('review');
    await page.press('m', { ...mod, alt: true });
    await doc.inDoc(`(() => {
      const data = new window.DataTransfer();
      data.items.add(new window.File(['x'], 'x.png', { type: 'image/png' }));
      document.activeElement.dispatchEvent(new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await doc.shows(toast(['Only text can be pasted into comments and links.']), 'nothing said that a picture can’t be pasted');
    await doc.shows(`document.activeElement === ${box}`, 'the box did not come up');
    await page.press('Escape');

    // The same for a link, sent with Enter before its box was there.
    await doc.select('Delivery');
    await page.press('k', mod);
    await page.type('example.com/plan');
    await page.press('Enter');
    assert.ok(await until(async () => (await onDisk()).includes('[Delivery](https://example.com/plan)'), 8000), `no link on the words: ${await onDisk()}`);
    assert.equal(await doc.text(), words, 'the address went into the text');
    assert.deepEqual(page.problems, []);
  });

  it('a thread on a whole block names it, and a press on the name goes to the block', T, async () => {
    const { root, tab, view } = await make('block', `# Plan\n\n${'Setup words.\n\n'.repeat(60)}| Owner | Task |\n| --- | --- |\n| Ana | Design |\n\nThe end.\n`);
    assert.equal((await docs.run(['comment-add', root, 'Is this all of them?', '--on', 'The end'])).code, 0);
    const table = /<table [^>]*id='([^']+)'/.exec(await view())?.[1];
    assert.ok(table, `no table in ${await view()}`);
    const file = path.join(root, 'comments.json');
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    kept.threads[0].anchor = JSON.stringify({ tab, block: table });
    kept.threads[0].label = 'Table';
    fs.writeFileSync(file, JSON.stringify(kept));
    const doc = await open(root);
    await doc.openList();
    const name = `${list}?.querySelector('[data-thread-block]')`;
    await doc.shows(`${name}?.textContent === 'Table'`, 'the thread does not name its block');
    const inSight = `(box => box.top >= 0 && box.bottom <= window.innerHeight)(document.querySelector('.doc-text table').getBoundingClientRect())`;
    assert.equal(await doc.inDoc(inSight), false, 'the table is in sight from the start');
    await doc.click(name);
    await doc.shows(inSight, 'the table did not come into sight');
    assert.deepEqual(doc.page.problems, []);
  });

  it('a comment is answered, reacted to and deleted on its card, and the list shows the same card', T, async () => {
    const { root } = await make('card', '# Plan\n\nThe end.\n');
    assert.equal((await docs.run(['comment-add', root, 'Is this all?', '--on', 'The end'])).code, 0);
    const messages = async () => (await docs.json(['comments', root, '--json', '--all'])).threads.flatMap(thread => thread.messages);
    const doc = await open(root);
    const card = `document.querySelector('[data-comment-card]:not([data-comment-card="new"])')`;
    await doc.click(card);
    const box = `${card}.querySelector('[data-comment-composer] textarea')`;
    await doc.click(box);
    await doc.page.cdp('Input.insertText', { text: 'One more page.' });
    await doc.page.press('Enter');
    assert.ok(await until(async () => (await messages()).some(message => message.text === 'One more page.'), 8000), 'the reply is not on disk');
    await doc.click(`${card}.querySelector('button[aria-label="Add a reaction"]')`);
    await doc.click(`document.querySelector('[data-emoji="👍"]')`);
    await doc.shows(`!!${card}.querySelector('button[aria-label^="👍 1:"]')`, 'the reaction is not on the card');

    await doc.openList();
    await doc.shows(`!!${list}.querySelector('[data-comment-card]') && ${list}.innerText.includes('One more page.')`, 'the list does not have the open card');
    const menus = `[...${list}.querySelectorAll('button[aria-label="More options"]')]`;
    await doc.click(`${menus}.at(-1)`);
    await doc.click(`[...document.querySelectorAll('[role^="menuitem"]')].find(item => item.textContent.trim() === 'Delete comment')`);
    const asked = `[...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].filter(dialog => dialog.textContent.includes('Delete this comment?'))`;
    await doc.shows(`${asked}.length === 1`, 'it does not ask once before it deletes');
    assert.equal((await messages()).length, 2, 'it was deleted before the answer');
    await doc.click(`${asked}[0] && [...${asked}[0].querySelectorAll('button')].find(button => button.textContent.trim() === 'Delete')`);
    assert.ok(await until(async () => (await messages()).length === 1, 8000), 'the reply is still on disk');
    await doc.shows(`!${list}.innerText.includes('One more page.') && ${list}.innerText.includes('Is this all?')`, 'the reply is still on the card');
    assert.deepEqual(doc.page.problems, []);
  });

  it('Alt+C opens the list of comments with the keyboard in it and closes it again, and writes no letter', T, async () => {
    const { root } = await make('list-key', '# Plan\n\nWords here.\n');
    const doc = await open(root);
    const { page } = doc;
    // Off a Mac, where the key is Alt+C.
    await page.cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', platform: 'Win32' });
    assert.ok(await page.reload({ ready: `document.querySelector('.doc-text')` }));
    const words = await doc.text();
    await doc.select('Words');
    const key = (type, repeat = false) => page.cdp('Input.dispatchKeyEvent', { type, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 1, autoRepeat: repeat });
    await key('rawKeyDown');
    for (let held = 0; held < 4; held++) await key('rawKeyDown', true);
    await key('keyUp');
    await doc.shows(`!!${list} && ${list}.contains(document.activeElement)`, 'the list did not open with the keyboard in it');
    await key('rawKeyDown');
    await key('keyUp');
    await doc.shows(`!${list} && document.querySelector('.doc-text').contains(document.activeElement)`, 'the list did not close back to the text');
    await doc.shows(doc.said('List of comments closed'), 'nothing said the list closed');
    assert.equal(await doc.text(), words);
    assert.deepEqual(page.problems, []);
  });

  it('versions and suggestions by the agent say whom it worked for, unless that is the viewer', T, async () => {
    const { root, tab } = await make('for', '# Plan\n\nWe meet on Monday.\n');
    await docs.json(['update', root, JSON.stringify({ tab, ops: [{ op: 'replace', target: { kind: 'find', text: 'meet' }, source: { text: 'gather' } }] })]);
    await docs.json(['update', root, JSON.stringify({ tab, suggest: true, ops: [{ op: 'replace', target: { kind: 'find', text: 'Monday' }, source: { text: 'Tuesday' } }] })]);
    const read = async () => {
      const doc = await open(root);
      const card = `document.querySelector('[data-suggest-card]')`;
      await doc.shows(`!!${card}`, 'no card for the suggestion');
      const inCard = await doc.inDoc(`${card}.querySelector('[data-for-whom]')?.textContent ?? null`);
      await clickOn(doc.page, buttonNamed('Version history'));
      await doc.shows(`!!document.querySelector('[data-testid="history-version"]')`, 'no versions');
      const rows = await doc.inDoc(`[...document.querySelectorAll('[data-testid="history-version"]')].map(row => row.querySelector('[data-for-whom]')?.textContent ?? null)`);
      assert.deepEqual(doc.page.problems, []);
      return { inCard, rows };
    };
    const alone = await read();
    assert.equal(alone.inCard, null, 'the agent’s suggestion names the viewer');
    assert.deepEqual([...new Set(alone.rows)], [null], 'the agent’s versions name the viewer');

    // The same doc, worked on for Ben: what the agent wrote names its person by id, and that id becomes Ben's.
    await docs.run(['stop']);
    const edit = (file, change) => {
      const at = path.join(root, 'doc', file);
      const kept = JSON.parse(fs.readFileSync(at, 'utf8'));
      change(kept);
      fs.writeFileSync(at, JSON.stringify(kept));
    };
    const forBenNow = (writer, key) => {
      assert.equal(writer[key], 'owner', `it does not say whom the agent worked for: ${JSON.stringify(writer)}`);
      writer[key] = 'u_ben';
    };
    edit('.people.json', people => {
      assert.equal(people.owner, 'Ann Lee');
      people.u_ben = 'Ben Okri';
    });
    edit(`history/${tab}/index.json`, history => {
      const byAgent = history.versions.filter(version => version.by === 'agent');
      assert.ok(byAgent.length > 1, `the agent's versions are not there: ${JSON.stringify(history.versions)}`);
      byAgent.forEach(version => forBenNow(version, 'user'));
    });
    edit(`tabs/${tab}.json`, body => Object.values(body.suggestions).forEach(suggestion => forBenNow(suggestion, 'by')));
    const forBen = await read();
    assert.equal(forBen.inCard, 'for Ben Okri');
    assert.ok(forBen.rows.includes('for Ben Okri'), `no version says for whom: ${JSON.stringify(forBen.rows)}`);
  });

  it('a reply being written on a suggestion that is accepted or taken back keeps its words and says why it can’t be sent', T, async () => {
    const box = `document.querySelector('[data-comment-card="new"] textarea')`;
    const blocked = `document.querySelector('[data-comment-blocked]')?.textContent.trim()`;
    const { root, tab } = await make('reply', '# Plan\n\nWe meet on Monday.\n\nBring nine chairs.\n');
    const suggest = async (from, to) => (await docs.json(['update', root, JSON.stringify({ tab, suggest: true, ops: [{ op: 'replace', target: { kind: 'find', text: from }, source: { text: to } }] })])).suggestId;
    const day = await suggest('Monday', 'Tuesday');
    const chairs = await suggest('nine', 'ten');
    const doc = await open(root);
    const card = id => `document.querySelector('[data-suggest-card="${id}"]')`;
    const reply = async (id, words) => {
      await doc.shows(`!!${card(id)}`, 'no card for the suggestion');
      await doc.click(`${card(id)}.querySelector('p, div')`);
      await doc.click(`[...${card(id)}.querySelectorAll('button')].find(button => button.textContent.trim() === 'Reply')`);
      await doc.shows(`!!${box}`, 'Reply opened no box');
      await doc.click(box);
      await doc.page.cdp('Input.insertText', { text: words });
      await doc.shows(`${box}.value === ${JSON.stringify(words)}`, 'the box did not take the words');
    };
    const keeps = async (words, why) => {
      await doc.shows(`${blocked} === ${JSON.stringify(why)}`, `the box does not say: ${why}`, 10000);
      assert.equal(await doc.inDoc(`${box}.value`), words, 'the words are gone');
      await doc.page.press('Enter');
      assert.equal(await doc.inDoc(`[...document.querySelectorAll('[data-comment-card="new"] button')].find(button => button.textContent.trim() === 'Comment' || button.type === 'submit')?.disabled ?? true`), true, 'it can still be sent');
      await doc.shows(doc.said(`This suggestion is no longer pending. ${why}`), 'it was not read out');
    };
    await reply(day, 'Tuesday is a holiday.');
    const decide = `${card(day)}.querySelector('button[aria-label^="Accept suggestion:"]')`;
    await doc.inDoc(`${decide}.click()`);
    await keeps('Tuesday is a holiday.', 'This suggestion was accepted; a reply can no longer be sent from here.');
    await doc.click(`[...document.querySelectorAll('[data-comment-card="new"] button')].find(button => button.textContent.trim() === 'Cancel')`);
    await doc.click(buttonNamed('Discard'));
    await doc.shows(`!${box}`, 'the box did not close');

    await reply(chairs, 'Ten is too many.');
    const listed = JSON.parse((await docs.run(['read', root, tab, '--suggestions'])).stdout);
    const asOf = (Array.isArray(listed) ? listed : (listed.suggestions ?? [])).find(one => one.id === chairs || one.suggestId === chairs)?.asOf;
    await docs.json(['update', root, JSON.stringify({ tab, ops: [{ op: 'decide', suggestId: chairs, verdict: 'withdraw', asOf }] })]);
    await keeps('Ten is too many.', 'A reply can no longer be sent from here.');
    assert.deepEqual((await docs.json(['comments', root, '--json'])).threads, []);
    assert.deepEqual(doc.page.problems, []);
  });

  it('the typos of a tab, listed with the comments: accept all and undo as one, reject all, and still so after a reload', T, async () => {
    const { root, onDisk } = await make('typos', '# Notes\n\nPlease send teh report.\n\nWe will recieve it on Friday.\n');
    const doc = await open(root);
    const { page } = doc;
    const words = await doc.text();
    await doc.shows(`document.querySelectorAll('.doc-text [data-spelling-issue]').length === 2`, 'the typos are not marked');
    await doc.click(`document.querySelector('.doc-text [data-spelling-issue]')`);
    await doc.click(`document.querySelector('[data-testid="spelling-review-all"]')`);
    await doc.shows(`${typos}?.querySelectorAll('[data-typo]').length === 2`, 'the list does not have both typos');
    assert.deepEqual(await doc.inDoc(labels('[data-typo] del')), ['teh', 'recieve']);
    assert.equal(await doc.inDoc(`${list}.innerText.includes('No open comments')`), false, 'an empty list is said beside the typos');
    await shot(page, 'docs-typos.png');

    await doc.click(`${typos}.querySelector('[data-typos-all="accept"]')`);
    await doc.shows(`[...document.querySelectorAll('.doc-text p')].map(p => p.textContent).join('|') === 'Please send the report.|We will receive it on Friday.'`, 'not both were fixed');
    await doc.shows(`${typos}.querySelector('[data-typos-decided]').textContent === '2 quick fixes made' && ${typos}.querySelectorAll('[data-typo-decided="made"]').length === 2`, 'the fixes are not listed as made');
    await shot(page, 'docs-typos-made.png');
    await doc.click(`${typos}.querySelector('[data-typos-undo]')`);
    await doc.shows(`${typos}.querySelectorAll('[data-typo]').length === 2 && !${typos}.querySelector('[data-typo-decided]')`, 'Undo all did not bring both back');
    assert.equal(await doc.text(), words);
    await doc.shows(doc.said('Quick fixes undone'), 'the undo was not read out');

    // One by one, with the keyboard going on to the next.
    await doc.inDoc(`${typos}.querySelector('[data-typo="teh"] [data-typo-do="accept"]').focus()`);
    await page.press('Enter');
    await doc.shows(`document.activeElement.matches('[data-typo="recieve"] [data-typo-do="accept"]')`, 'the keyboard did not go on to the next');
    await page.press('Enter');
    await doc.shows(`${typos}.querySelectorAll('[data-typo-decided="made"]').length === 2`, 'the second was not accepted');
    await doc.inDoc(`document.querySelector('.doc-text').focus()`);
    await page.press('z', mod);
    await doc.shows(`${typos}.querySelectorAll('[data-typo]').length === 1`, 'the undo key did not open the last one again');
    await doc.click(`${typos}.querySelector('[data-typos-undo]')`);
    await doc.shows(`${typos}.querySelectorAll('[data-typo]').length === 2`, 'they are not both open again');

    // Left as they are: no longer marked, folded away once the list closes, and all that after a reload too.
    await doc.click(`${typos}.querySelector('[data-typos-all="reject"]')`);
    await doc.shows(`!document.querySelector('.doc-text [data-spelling-issue]') && ${typos}.querySelectorAll('[data-typo-decided="passed"]').length === 2`, 'they are still open');
    assert.equal(await doc.text(), words);
    const folded = `${typos}?.querySelector('[data-typos-decided]')?.getAttribute('aria-expanded') === 'false' && !${typos}.querySelector('[data-typo-decided]')`;
    await doc.click(`${list}.querySelector('button[aria-label="Close comments"]')`);
    await doc.openList();
    await doc.shows(folded, 'what was decided is not folded away');
    assert.ok(await page.reload({ ready: `document.querySelector('.doc-text')` }));
    await doc.openList();
    await doc.shows(folded, 'what was decided did not come back folded');
    assert.equal(await doc.inDoc(`!!document.querySelector('.doc-text [data-spelling-issue]')`), false, 'they are marked again after the reload');
    await doc.click(`${typos}.querySelector('[data-typos-decided]')`);
    await doc.shows(`${typos}.querySelectorAll('[data-typo-decided="passed"]').length === 2`, 'they do not unfold');
    await doc.click(`${typos}.querySelector('[data-typo-decided] [data-typo-do="undo"]')`);
    await doc.shows(`document.querySelectorAll('.doc-text [data-spelling-issue]').length === 1`, 'the one taken back is not marked');
    assert.match(await onDisk(), /send teh report[\s\S]*will recieve it/);
    assert.deepEqual(page.problems, []);
  });
});

async function availablePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

const shell = fs.existsSync(path.join(repoRoot, 'dist/daemon/shell/index.html'));

it('the agent’s check of a tab lists what it finds, and its edits can take a line out or say why they change nothing', { skip: chromeSkip() || (!(built && shell) && 'docs or the shell is not built (npm run build)'), timeout: 150000 }, async t => {
  const tmp = tmpDir('docs-review-agent');
  const workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace);
  for (const name of ['EXTRA_TYPES', 'REMOTE', 'REMOTE_TOKEN', 'HARNESS', 'SESSION', 'SHELL_DIR', 'HOME_DIR']) delete process.env['OPEN_ARTIFACTS_' + name];
  Object.assign(process.env, {
    HOME: path.join(tmp, 'user'),
    OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
    OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    OPEN_ARTIFACTS_BROWSER: 'none',
  });
  const { startFakeModel } = await import('../packages/model-gateway/testing/fake-model.ts');
  const fake = await startFakeModel();
  let daemon, browser;
  t.after(async () => {
    await browser?.close();
    await daemon?.close();
    await fake.close();
    removeTmp();
  });
  const { modelsFile, writeModels } = await import('../packages/daemon/src/models/config.ts');
  writeModels({ default: 'test', providers: { test: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: 'test-docs-model', models: { default: 'test-default' } } } }, modelsFile());
  const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
  daemon = await startDaemon({ port: await availablePort(), idleMs: 0, quiet: true, browse: null, builtinTypesDir: path.dirname(typePath('docs')), harnessCli: async () => [] });
  const call = args => daemon.tools.call('Artifact', args, { harness: 'dsh', session: 'docs-review', workspace });
  const { url } = await call({ action: 'publish', type_url: 'open-artifacts://type/docs', title: 'Notes', open: 'never' });
  const created = await call({ action: 'call', url, name: 'create', args: { call: { name: 'Notes', batch: [], doc: { markdown: '# Notes\n\nThe team have went home.\n\nPlease send teh report.\n\nKeep this line.\n\nDrop this line.' } } } });
  assert.equal(created.ok, true, JSON.stringify(created));

  browser = await launch({ width: 1440, height: 900 });
  await browser.downloadsTo(path.join(tmp, 'downloads'));
  const page = await browser.load(`${daemon.origin}/a/${daemon.store.require(url).id}`, { ready: `document.querySelector('.doc-text p')`, settle: 400, ignore: [/favicon\.ico/, /Failed to fetch|net::ERR_|ERR_INTERNET_DISCONNECTED|Failed to load resource/] });
  const network = offline => page.cdpFrames('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  // The editor is two frames down here: what is asked of it goes to the frame that has the text.
  const read = async expression => (await page.evaluateAll(`document.querySelector('.doc-text') ? (${expression}) : null`)).find(value => value != null);
  const shows = async (expression, message, ms = 8000) => assert.ok(await until(async () => await read(`(${expression}) || null`), ms), `${message}\n${await read('document.body.innerText')}`);
  const press = async element => {
    let at = null;
    assert.ok(await until(async () => {
      const was = at;
      const local = await read(`(() => { const box = (${element})?.getBoundingClientRect(); return box?.width ? [box.x + box.width / 2, box.y + box.height / 2] : null; })()`);
      const outer = await page.evaluate(`(box => box && [box.x, box.y])(document.querySelector('iframe[name="open-artifacts-shell"]')?.getBoundingClientRect())`);
      at = local && outer && [outer[0] + local[0], outer[1] + local[1]];
      if (!at || !was || at[0] !== was[0] || at[1] !== was[1]) return false;
      // A dialog of the Shell that is closing still takes the click.
      return page.evaluate(`document.elementFromPoint(${at.join()})?.name === 'open-artifacts-shell'`);
    }, 8000, 60), `not there to press: ${element}\n${await read('document.body.innerText')}`);
    await page.click(...at);
    await focusTaken(page);
  };
  const review = async label => {
    await press(`document.querySelector('[data-testid="doc-foot-more"]')`);
    await press(`[...document.querySelectorAll('[role=menuitem][aria-haspopup=menu]')].find(item => item.textContent.trim() === 'Review')`);
    await press(`[...document.querySelectorAll('[role^=menuitem]:not([aria-haspopup=menu])')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`);
  };
  const text = `[...document.querySelectorAll('.doc-text p')].map(p => p.textContent).join('|')`;
  const asked = () => fake.requests.filter(request => request.protocol === 'openai').length;
  const reply = value => fake.handle(() => ({ text: JSON.stringify(value) }));

  // ---- the typos of the tab
  reply({ fixes: [{ line: 2, was: 'have went', now: 'have gone', kind: 'form' }, { line: 9, was: 'no', now: 'such line', kind: 'word' }] });
  await review('Fix spelling and grammar');
  assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-ask] input:checked')`, 12000), 'the page did not ask to use the model');
  assert.equal(asked(), 0);
  await clickOnHost(page, byText('Allow this page'));
  await shows(`${typos}?.querySelectorAll('[data-typo]').length === 2`, 'the agent’s find is not listed with the rule’s');
  assert.deepEqual(await read(labels('[data-typo] del')), ['have went', 'teh']);
  assert.ok((await read(`${typos}.textContent`)).includes('Wrong form'));
  await shot(page, 'docs-typos-agent.png');
  await press(`${typos}.querySelector('[data-typos-all="accept"]')`);
  await shows(`${text} === 'The team have gone home.|Please send the report.|Keep this line.|Drop this line.'`, 'not both were fixed');
  await press(`${typos}.querySelector('[data-typos-undo]')`);
  await shows(`${text} === 'The team have went home.|Please send teh report.|Keep this line.|Drop this line.' && ${typos}.querySelectorAll('[data-typo]').length === 2`, 'Undo all did not bring both back');
  await press(`${typos}.querySelector('[data-typos-all="accept"]')`);
  await shows(`${text}.startsWith('The team have gone home.|Please send the report.')`, 'not both were fixed again');

  reply({ fixes: [] });
  await review('Fix spelling and grammar');
  await shows(`${typos}?.querySelector('[data-typos-said]')?.textContent === 'Found nothing to fix.'`, 'nothing says there was nothing to fix');
  await shows(`${typos}.querySelector('[data-typos-decided]').getAttribute('aria-expanded') === 'false'`, 'a new check did not fold away what was decided');

  const select = (from, to) => read(`(() => {
    const all = [...document.querySelectorAll('.doc-text p')];
    document.querySelector('.doc-text').focus();
    const last = all[${to}].firstChild;
    window.getSelection().setBaseAndExtent(all[${from}].firstChild, 0, last, last.data.length);
    ${CARET_SET};
    return true;
  })()`);

  // Under way: stopped, with Wi-Fi off (the server on this computer still answers), and with the server out of reach.
  fake.handle(() => ({ text: ['{"fixes":', '[]}'], chunkDelayMs: 9000, dropAfterChunks: 1 }));
  await review('Fix spelling and grammar');
  await shows(`!!${typos}?.querySelector('[data-progress="running"]')`, 'nothing says it is checking');
  await press(`[...${typos}.querySelectorAll('button')].find(button => button.textContent.trim() === 'Stop')`);
  await shows(`!${typos}.querySelector('[data-progress]') && ${typos}.querySelector('[data-typos-said]')?.textContent === 'That didn’t finish. Nothing was changed.'`, 'Stop did not stop it');
  await review('Fix spelling and grammar');
  await shows(`${typos}?.querySelector('[data-progress="running"]')?.textContent.includes('Checking spelling…')`, 'nothing says it is checking');
  const wifi = on => read(`(Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => ${on} }), window.dispatchEvent(new Event('${on ? 'online' : 'offline'}')), true)`);
  await wifi(false);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(await read(`${typos}.querySelector('[data-progress]')?.dataset.progress`), 'running', 'with Wi-Fi off, the page takes its own server for gone');
  await wifi(true);
  await network(true);
  await select(3, 3);
  await page.press('ArrowRight');
  await page.type('!');
  await page.press('Backspace');
  await shows(`${typos}.querySelector('[data-progress="offline"]')?.textContent.includes('Reconnect to see progress')`, 'offline, the row still says it is checking');
  await shows(`!${typos}.querySelector('[data-progress]') && ${typos}.querySelector('[data-typos-said]')?.textContent === 'This needs a connection.'`, 'it broke off offline, and does not say what it needs', 12000);
  await network(false);
  await read(`delete window.navigator.onLine`);
  await press(`${list}.querySelector('button[aria-label="Close comments"]')`);

  // ---- an edit of a passage
  const panel = `document.querySelector('[data-writing-panel]')`;
  const run = () => press(`${panel}.querySelector('button[type=submit]')`);

  await select(0, 0);
  reply({ versions: [{ title: 'Fixed', lines: ['The team have gone home.'] }] });
  await review('Fix spelling');
  await run();
  await shows(`${panel}?.textContent.includes('Found nothing to fix.')`, 'it does not say there was nothing to fix');
  await press(`${panel}.querySelector('[aria-label=Close]')`);

  await select(0, 1);
  reply({ say: 'These are notes about the past; there is nothing to do.' });
  await review('Make tasks');
  await run();
  await shows(`${panel}?.querySelector('[data-writing-said="say"]')?.textContent.includes('there is nothing to do.')`, 'the reason is not shown');
  await shows(`${panel}.textContent.includes('Nothing was changed.')`, 'it does not say that nothing was changed');
  await shot(page, 'docs-writing-reason.png');
  await press(`${panel}.querySelector('[aria-label=Close]')`);

  await select(2, 3);
  reply({ versions: [{ title: 'Shorter', lines: ['Keep this line.', ''] }] });
  await review('Shorten');
  await read(`(() => { const box = ${panel}.querySelector('textarea, input'); box?.focus(); return !!box; })()`);
  await page.cdp('Input.insertText', { text: 'Delete the second line' });
  await run();
  await shows(`${panel}?.querySelector('del')?.textContent.includes('Drop this line.')`, 'the line that goes is not shown struck');
  await shot(page, 'docs-writing-removed.png');
  await press(`${panel}.querySelector('section button')`);
  await shows(`${text} === 'The team have gone home.|Please send the report.|Keep this line.'`, 'the line did not go');
  await page.press('z', mod);
  await shows(`${text}.endsWith('Keep this line.|Drop this line.')`, 'one undo did not bring the line back');
  assert.deepEqual(page.problems, []);
});

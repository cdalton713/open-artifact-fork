// End-to-end tests of the docs type's command line and editor: create a doc from markdown, read its tabs
// and outline, edit a tab and suggest an edit, add and remove tabs and a dropdown list in one batch, export markdown,
// Word and a page to print (and PDF when Chrome is here), import them back as tabs, archive the folder; open, wait
// and stop.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { png, until } from './lib/http.mjs';
import { buttonNamed, chromeSkip, clickOn, startWait, textIn } from './lib/editor.mjs';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const TYPE = 'docs';
/** The bar's Comments button: it only shows and hides the comments list. */
const COMMENTS_BUTTON = `document.querySelector('[data-comments-button] button[aria-label="Comments"]')`;
const SOURCE = ['# Plan', '', 'Intro words with a [link](https://example.com).', '', '## Goals', '', '- One', '- Two', '', '| Owner | Task |', '| --- | --- |', '| Ana | Design |', ''].join('\n');

async function clickInEditor(page, element) {
  let point;
  assert.ok(await until(async () => (point = await page.evaluate(`(() => {
    const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
    const rect = (document => (${element})?.getBoundingClientRect())(frame.contentDocument);
    const outer = frame.getBoundingClientRect();
    return rect?.width ? [outer.x + rect.x + rect.width / 2, outer.y + rect.y + rect.height / 2] : null;
  })()`))), 'Missing editor control: ' + element);
  await page.click(...point);
}

function skip() {
  const dir = typePath(TYPE);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return `${TYPE} is not in ${dir}`;
  const missing = ['scripts/cli.mjs', 'scripts/editors/docs/index.html', 'scripts/pdf-reader.mjs'].filter(f => !fs.existsSync(path.join(dir, f)));
  return missing.length ? `${TYPE} is not built (npm run build): no ${missing.join(', ')}` : false;
}

describe(TYPE, { skip: skip() }, () => {
  const ctx = {};
  const tabs = async root => (await ctx.cli.json(['read', root])).files;
  const call = (verb, root, body) => ctx.cli.json([verb, root, JSON.stringify(body)]);

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.home = tmpDir('docs-home');
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-state'), 'state'), HOME: ctx.home, OPEN_ARTIFACTS_USER: 'E2E' });
    ctx.root = path.join(tmpDir('docs-root'), 'plan');
    const source = path.join(tmpDir('docs-src'), 'plan.md');
    fs.writeFileSync(source, SOURCE);
    const created = await ctx.cli.json(['create', ctx.root, '--markdown', source, '--name', 'Plan']);
    assert.equal(created.created.name, 'Plan');
    ctx.tab = created.lids.f;
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('create writes doc/doc.json and a tab, check passes it, read gives the outline', T, async () => {
    assert.ok(fs.existsSync(path.join(ctx.root, 'doc', 'doc.json')));
    const check = await ctx.cli.run(['check', ctx.root, '--json']);
    assert.equal(check.code, 0, check.stdout);
    assert.equal(check.json.type, TYPE);
    assert.deepEqual((await tabs(ctx.root)).map(file => file.id), [ctx.tab]);
    const outline = await ctx.cli.run(['read', ctx.root, ctx.tab]);
    assert.equal(outline.code, 0, outline.stderr);
    assert.match(outline.stdout, /heading='1'>Plan</);
    assert.match(outline.stdout, /<list [^>]*kind='bullet'/);
    const markdown = await ctx.cli.run(['read', ctx.root, ctx.tab, '--markdown']);
    assert.match(markdown.stdout, /\| Ana \| Design \|/);
  });

  it('update writes blocks from markdown; a suggested edit stays out of exports until it is accepted', T, async () => {
    const plain = await call('update', ctx.root, { tab: ctx.tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: '## Risks\n\nNone yet, **so far**.' } }] });
    assert.match(plain.xml, /heading='2'>Risks</);
    const suggested = await call('update', ctx.root, { tab: ctx.tab, suggest: true, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: 'A suggested line.' } }] });
    assert.match(suggested.suggestId, /^sg_/);
    const open = await ctx.cli.json(['read', ctx.root, ctx.tab, '--suggestions']);
    assert.deepEqual(open.suggestions.map(s => [s.id, s.via]), [[suggested.suggestId, 'agent']]);
    const exported = await ctx.cli.run(['export', ctx.root, '--tab', ctx.tab]);
    assert.match(exported.stdout, /None yet, \*\*so far\*\*\./);
    assert.doesNotMatch(exported.stdout, /A suggested line/);
    const refused = await ctx.cli.run(['update', ctx.root, JSON.stringify({ tab: ctx.tab, ops: [{ op: 'delete', target: { kind: 'blocks', ids: ['nope.1'] } }] })]);
    assert.equal(refused.code, 1, refused.stdout);
  });

  it('batch adds a tab and a dropdown list at once; delete removes a tab but never the last', T, async () => {
    const out = await call('batch', ctx.root, {
      batch: [
        { verb: 'create', object: 'file', payload: { birthName: 'Notes' } },
        { verb: 'create', object: 'enum', payload: { name: 'Status', options: [{ name: 'Open' }, { name: 'Done' }] } },
      ],
    });
    assert.equal(out.acks.length, 2);
    const notes = out.acks[0].minted;
    assert.match(notes, /^[0-9a-f]{8}-[0-9a-f]{4}$/);
    assert.deepEqual((await tabs(ctx.root)).map(file => file.name), ['Tab 1', 'Notes']);
    await call('delete', ctx.root, { ref: { object: 'file', id: notes } });
    assert.deepEqual((await tabs(ctx.root)).map(file => file.id), [ctx.tab]);
    const last = await ctx.cli.run(['delete', ctx.root, JSON.stringify({ ref: { object: 'file', id: ctx.tab } })]);
    assert.equal(last.code, 1);
  });

  it('export writes Word and a page to print; import brings markdown and Word back as new tabs', T, async () => {
    const out = tmpDir('docs-out');
    const docx = path.join(out, 'plan.docx');
    const html = path.join(out, 'plan.html');
    assert.equal((await ctx.cli.run(['export', ctx.root, '--format', 'docx', '--out', docx])).code, 0);
    assert.equal(fs.readFileSync(docx).subarray(0, 2).toString(), 'PK');
    assert.equal((await ctx.cli.run(['export', ctx.root, '--format', 'html', '--out', html])).code, 0);
    assert.match(fs.readFileSync(html, 'utf8'), /<h1[^>]*>Plan<\/h1>/);
    const md = path.join(out, 'extra.md');
    fs.writeFileSync(md, '# Extra\n\n- [ ] A task\n- [x] Done\n');
    const fromMarkdown = await ctx.cli.json(['import', ctx.root, md, '--name', 'Extra']);
    assert.equal(fromMarkdown.format, 'markdown');
    const fromWord = await ctx.cli.json(['import', ctx.root, docx, '--name', 'From Word']);
    assert.equal(fromWord.format, 'docx');
    const names = (await tabs(ctx.root)).map(file => file.name);
    assert.deepEqual(names, ['Tab 1', 'Extra', 'From Word']);
    const word = (await tabs(ctx.root)).find(file => file.name === 'From Word');
    const back = await ctx.cli.run(['export', ctx.root, '--tab', word.id]);
    assert.match(back.stdout, /None yet, \*\*so far\*\*\./);
  });

  it('export prints a PDF with Chrome, and import reads its words back', { ...T, skip: browserOff ? 'E2E_BROWSER=0' : findChrome() ? false : 'no Chrome found' }, async () => {
    const pdf = path.join(tmpDir('docs-pdf'), 'plan.pdf');
    const out = await ctx.cli.run(['export', ctx.root, '--tab', ctx.tab, '--format', 'pdf', '--paper', 'a4', '--out', pdf], { env: { CHROME_PATH: findChrome() } });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(fs.readFileSync(pdf).subarray(0, 4).toString(), '%PDF');
    const imported = await ctx.cli.json(['import', ctx.root, pdf, '--name', 'From PDF']);
    assert.equal(imported.format, 'pdf');
    const tab = (await tabs(ctx.root)).find(file => file.name === 'From PDF');
    const words = await ctx.cli.run(['export', ctx.root, '--tab', tab.id]);
    assert.match(words.stdout, /Intro words/);
  });

  it('a selection comment can be written and posted with the comments list open', { ...T, skip: chromeSkip() }, async () => {
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Intro words'), ignore: [/\/favicon\.ico$/] });
      await clickOn(page, COMMENTS_BUTTON);
      await clickInEditor(page, "document.querySelector('.doc-text h1')");
      await page.press('Home');
      await page.press('End', { shift: true });
      await clickInEditor(page, buttonNamed('Comment'));
      const field = 'aside[aria-label="Comments"] textarea[aria-label="Add a comment"]';
      assert.ok(await page.waitFor(`document.activeElement.matches('${field}')`, 5000), 'the list did not focus the new comment');
      await page.type('Ready for review');
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.querySelector('aside')?.innerText.includes('Ready for review') && !document.querySelector('${field}')`, 5000));
      const { threads } = await ctx.cli.json(['comments', ctx.root, '--json']);
      assert.equal(threads[0].messages[0].text, 'Ready for review');
      assert.equal((await page.evaluateAll(`document.querySelector('.doc-text h1')?.textContent`)).find(Boolean), 'Plan');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  describe('a new comment on the selection', () => {
    const WORDS = `(document.querySelector('iframe[name="open-artifacts-shell"]')?.contentDocument)`;
    const marked = `[...(${WORDS}?.querySelectorAll('[data-comment="__new"]') ?? [])].map(el => el.textContent).join('')`;
    const composerBox = `${WORDS}?.querySelector('[data-comment-composer] textarea')`;

    /** Double-clicks `word` in the doc (selects it). */
    async function pickWord(page, word) {
      let point;
      assert.ok(await until(async () => (point = await page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const doc = frame.contentDocument;
        const walk = doc.createTreeWalker(doc.querySelector('.doc-text'), NodeFilter.SHOW_TEXT);
        for (let node; (node = walk.nextNode());) {
          const at = node.data.indexOf(${JSON.stringify(word)});
          if (at < 0) continue;
          const range = doc.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + ${word.length});
          const rect = range.getBoundingClientRect(), outer = frame.getBoundingClientRect();
          return [outer.x + rect.x + rect.width / 2, outer.y + rect.y + rect.height / 2];
        }
        return null;
      })()`))), `no "${word}" in the doc`);
      await page.clickTimes(...point, 2);
      assert.ok(await page.waitFor(`String(${WORDS}?.getSelection()) === ${JSON.stringify(word)}`, 3000), `"${word}" is not selected`);
      // The editor takes the selection a moment after the page shows it.
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    async function openDoc(name) {
      const root = path.join(tmpDir('docs-pick'), name);
      const source = path.join(tmpDir('docs-pick-src'), `${name}.md`);
      fs.writeFileSync(source, '# Dates\n\nDelivery date and review date are both open\n');
      const created = await ctx.cli.json(['create', root, '--markdown', source, '--name', name]);
      const { url } = await ctx.cli.json(['open', root, '--json']);
      const browser = await launch();
      const page = await browser.load(url, { ready: textIn('review date'), ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(`${WORDS}?.querySelector('.doc-text')?.innerText.includes('review date')`, 10000), 'the doc is not shown');
      return { root, tab: created.lids.f, browser, page };
    }

    // 2026-11-30: the composer waited for the page's writes to land before it read the selection, so a click
    // elsewhere meanwhile (a slow or unreachable server) put the comment on other words.
    it('takes the words selected when Comment is pressed, while the page’s writes have not landed', { ...T, skip: chromeSkip() }, async () => {
      const { root, tab, browser, page } = await openDoc('Held');
      try {
        // The page's writes wait until let go: a server that is slow to answer.
        await page.evaluateAll(`(() => {
          if (window.__held) return;
          window.__held = [];
          window.__hold = true;
          const send = window.fetch;
          window.fetch = function (input, init) {
            const where = typeof input === 'string' ? input : input?.url ?? String(input);
            if (window.__hold && where.includes('_api/doc/call')) return new Promise(go => window.__held.push(go)).then(() => send.call(this, input, init));
            return send.call(this, input, init);
          };
        })()`);
        await pickWord(page, 'open');
        await page.press('End');
        await page.type('!');
        assert.ok(await until(async () => (await page.evaluateAll('window.__held?.length ?? 0')).some(n => n > 0), 5000), 'no write is waiting');
        await pickWord(page, 'Delivery');
        await page.press('m', { ...(process.platform === 'darwin' ? { meta: true } : { ctrl: true }), alt: true });
        assert.ok(await page.waitFor(`!!${composerBox}`, 3000), 'the comment did not open while a write was waiting');
        assert.equal(await page.evaluate(marked), 'Delivery');
        await pickWord(page, 'review');
        assert.equal(await page.evaluate(marked), 'Delivery', 'the new comment moved with the selection');
        await page.evaluateAll(`(() => { window.__hold = false; (window.__held ?? []).splice(0).forEach(go => go()); })()`);
        await clickInEditor(page, `document.querySelector('[data-comment-composer] textarea')`);
        await page.type('Is this the final date?');
        await page.press('Enter');
        assert.ok(await until(async () => (await ctx.cli.json(['comments', root, '--json'])).threads.length === 1, 8000), 'the comment was not posted');
        const [thread] = (await ctx.cli.json(['comments', root, '--json'])).threads;
        assert.equal(thread.where, 'Delivery');
        assert.match((await ctx.cli.run(['read', root, tab, '--markdown'])).stdout, /both open!/);
        assert.deepEqual(page.problems, []);
      } finally {
        await browser.close();
      }
    });

    it('does not post a comment whose words were deleted while it was written, and keeps the words typed', { ...T, skip: chromeSkip() }, async () => {
      const { root, tab, browser, page } = await openDoc('Gone');
      try {
        await pickWord(page, 'review');
        assert.ok(await page.waitFor(`document.querySelector('[role="toolbar"][aria-label="Formatting"]') && ${buttonNamed('Comment')}`, 5000), 'no selection toolbar');
        await clickInEditor(page, buttonNamed('Comment'));
        assert.ok(await page.waitFor(`!!${composerBox}`, 3000), 'no new comment');
        await clickInEditor(page, `document.querySelector('[data-comment-composer] textarea')`);
        await page.type('Who reviews it?');
        // Meanwhile the agent takes the line out.
        const line = (await ctx.cli.run(['read', root, tab])).stdout.match(/<paragraph id='([^']+)'[^>]*>Delivery/)?.[1];
        assert.ok(line, 'no id for the line');
        await call('update', root, { tab, ops: [{ op: 'delete', target: { kind: 'blocks', ids: [line] }, force: true }] });
        assert.ok(await page.waitFor(`!${WORDS}?.querySelector('.doc-text')?.innerText.includes('review date')`, 8000), 'the line is still shown');
        await page.press('Enter');
        assert.ok(await page.waitFor(`(${WORDS}?.body?.innerText || '').includes('The text you were commenting on was deleted.')`, 8000), 'no word that the text went');
        assert.ok(await page.waitFor(`${composerBox}?.value === 'Who reviews it?'`, 2000), 'the words typed were lost');
        assert.deepEqual((await ctx.cli.json(['comments', root, '--json'])).threads, []);
        assert.deepEqual(page.problems, []);
      } finally {
        await browser.close();
      }
    });
  });

  it('exports from the shell and duplicates the live document under an independent identity', { ...T, skip: chromeSkip() }, async () => {
    const { putDocBlob } = await import('../packages/type-server/src/docs/blobs.ts');
    const picture = png();
    const ref = putDocBlob(ctx.root, picture);
    await call('update', ctx.root, { tab: ctx.tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: '![Review diagram](' + ref + ')' } }] });
    // Word and PDF ask which tabs only in a doc of several.
    if ((await tabs(ctx.root)).length < 2) await call('batch', ctx.root, { batch: [{ verb: 'create', object: 'file', payload: { name: 'Notes' } }] });
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Intro words'), ignore: [/\/favicon\.ico$/] });
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Export'));
      const rows = await page.evaluate("[...document.querySelectorAll('[data-export-row]')].map(b => b.dataset.exportRow)");
      assert.ok(rows.includes('PDF (.pdf) · US Letter'));
      assert.ok(rows.includes('PDF (.pdf) · A4'));
      assert.ok(!rows.some(row => /\btab\b|Whole document/.test(row)), `the rows still name a scope: ${rows.join(', ')}`);
      const exportRow = label => `[...document.querySelectorAll('[data-export-row]')].find(b => b.dataset.exportRow === ${JSON.stringify(label)})`;
      const dir = path.join(ctx.home, 'Downloads');
      const saved = ext => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(file => file.endsWith(ext));
      // In a doc of several tabs, Word asks in the page which to export; closing the question exports nothing.
      const question = `[...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent.includes('What would you like to include in the export?'))`;
      await clickOn(page, exportRow('Word (.docx)'));
      assert.ok(await until(async () => (await page.evaluateAll(`!!(${question})?.contains(document.activeElement)`)).includes(true), 8000), 'Word did not ask which tabs, with the keyboard in the question');
      await page.press('Escape');
      assert.ok(await until(async () => !(await page.evaluateAll(`!!(${question})`)).includes(true), 5000), 'Escape did not close the question');
      await new Promise(resolve => setTimeout(resolve, 1000));
      assert.deepEqual(saved('.docx'), [], 'closing the question exported');
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Export'));
      await clickOn(page, exportRow('Word (.docx)'));
      await clickInEditor(page, `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Export all tabs')`);
      assert.ok(await until(() => saved('.docx').length === 1), `no .docx in ${dir}: ${saved('')}`);
      // Markdown asks nothing: it is the open tab.
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Export'));
      await clickOn(page, exportRow('Markdown (.md)'));
      assert.ok(await until(() => saved('.md').length > 0), `no .md in ${dir}: ${saved('')}`);
      const file = saved('.md')[0];
      assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /None yet, \*\*so far/);
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Duplicate'));
      assert.ok(await page.waitFor("document.activeElement.getAttribute('aria-label') === 'Name of the copy'"));
      await page.type('Independent review');
      await page.press('Enter');
      assert.ok(await page.waitFor("document.querySelector('header')?.innerText.includes('Independent review')"));
      const copy = path.join(path.dirname(ctx.root), 'Independent review');
      const manifest = root => JSON.parse(fs.readFileSync(path.join(root, 'doc/doc.json')));
      assert.notEqual(manifest(copy).id, manifest(ctx.root).id);
      assert.deepEqual(await tabs(copy), await tabs(ctx.root));
      assert.deepEqual((await ctx.cli.json(['read', copy, ctx.tab, '--suggestions'])).suggestions,
        (await ctx.cli.json(['read', ctx.root, ctx.tab, '--suggestions'])).suggestions);
      assert.deepEqual((await ctx.cli.json(['comments', copy, '--json'])).threads, []);
      assert.equal(fs.existsSync(path.join(copy, 'doc/tabs/.deleted')), false);
      assert.deepEqual(fs.readFileSync(path.join(copy, '_blobs', ref.slice(5) + '.png')), picture);
      await call('update', copy, { tab: ctx.tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: 'Only in the copy' } }] });
      assert.doesNotMatch((await ctx.cli.run(['export', ctx.root])).stdout, /Only in the copy/);
      assert.deepEqual(page.problems, []);
    } finally { await browser.close(); }
  });

  it('opens a linked tab through each guest role, and enforces its editing and commenting permissions', { ...T, skip: chromeSkip() }, async () => {
    const { createTypeServer } = await import('../packages/type-server/src/index.ts');
    const server = createTypeServer({
      secret: 'docs-roles', idleMs: 0, assetsDir: path.join(typePath('docs'), 'scripts'),
      lanAddresses: () => [], isLocal: req => !req.headers['x-test-guest'],
    });
    const browser = await launch();
    let threadId;
    try {
      const root = tmpDir('docs-guests');
      fs.cpSync(path.join(ctx.root, 'doc'), path.join(root, 'doc'), { recursive: true });
      await server.listen();
      const { url } = await server.open({ root, type: 'docs', title: 'Guest review' });
      const tab = (await tabs(ctx.root)).find(file => file.name === 'Extra');
      const owner = await browser.load(url + '#' + tab.id, { ready: "document.querySelector('.doc-text h1')?.textContent === 'Extra'" });
      assert.ok(await until(() => {
        try { return JSON.parse(fs.readFileSync(path.join(root, '_agent/view-context.json'))).context.tab === tab.id; } catch { return false; }
      }), 'active tab was not published to the agent');
      await clickOn(owner, buttonNamed('Share'));
      await owner.evaluate("Object.defineProperty(navigator.clipboard, 'writeText', {configurable:true,value:async text=>{window.invite=text}})");
      const guest = await browser.load('about:blank');
      await guest.cdp('Network.setExtraHTTPHeaders', { headers: { 'x-test-guest': '1' } });
      for (const role of ['commenter', 'viewer', 'editor']) {
        const link = `document.querySelector('[data-share-link=${role}]')`;
        assert.ok(await owner.waitFor(link));
        if (!(await owner.evaluate(link + '.title'))) {
          await owner.evaluate(link + ".querySelector('button').click()");
          assert.ok(await owner.waitFor(link + '.title'));
        }
        await owner.evaluate(link + ".querySelector('button').click()");
        assert.ok(await owner.waitFor(`window.invite?.startsWith(${link}.title) && document.querySelector('[data-share-security]')`));
        const invite = new URL(await owner.evaluate('window.invite'));
        invite.host = new URL(url).host;
        assert.equal(invite.hash, '#' + tab.id);
        if (role === 'viewer') {
          invite.hash = '';
          invite.searchParams.set('tab', tab.id);
          invite.searchParams.set('comment', threadId);
        }
        await guest.cdp('Page.navigate', { url: invite.href });
        assert.ok(await guest.waitFor("document.querySelector('input[name=name]')"));
        await guest.evaluate("document.querySelector('[name=name]').value = 'Guest'; document.querySelector('form').requestSubmit()");
        assert.ok(await guest.waitFor("document.querySelector('.doc-text h1')?.textContent === 'Extra'"), role + ' failed to open the linked tab');
        assert.equal(await guest.evaluate('window.__OPEN_ARTIFACTS_BOOT__.typeServer.role'), role);
        if (role === 'viewer') {
          const card = `document.querySelector('[data-comment-card="${threadId}"][data-open]')`;
          assert.ok(await guest.waitFor(card + "?.innerText.includes('Guest feedback on Extra')", 5000), 'linked comment did not open');
        }
        const editor = "document.querySelector('iframe').contentDocument.querySelector('.doc-text')";
        assert.equal(await guest.evaluate(editor + '.isContentEditable'), role === 'editor');
        await clickOn(guest, buttonNamed('Share'));
        assert.equal(await guest.evaluate(`!!(${buttonNamed('Export')})`), false);
        await clickOn(guest, buttonNamed('Close'));
        assert.ok(await until(() => guest.evaluate("document.querySelector('[role=dialog]') === null")));
        assert.equal(await guest.evaluate("fetch('_api/doc/export?format=markdown').then(r=>r.status)"), 403);
        assert.equal(await guest.evaluate("fetch('_api/frame/duplicate', {method:'POST'}).then(r=>r.status)"), 403);
        if (role === 'editor') {
          await clickInEditor(guest, "document.querySelector('.doc-text h1')");
          await guest.press('End');
          await guest.type(' reviewed');
          assert.ok(await until(() => fs.readFileSync(path.join(root, 'doc/tabs', tab.id + '.json'), 'utf8').includes('reviewed')));
        } else {
          assert.equal(await guest.evaluate("fetch('_api/doc/import', {method:'POST'}).then(r=>r.status)"), 403);
          const session = await guest.evaluate("fetch('_api/doc/session', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client:'guest-permissions'})}).then(r=>r.json())");
          if (role === 'commenter') {
            const [x, y, end] = await guest.evaluate(`(() => {
              const frame = document.querySelector('iframe'), doc = frame.contentDocument;
              const heading = doc.querySelector('.doc-text h1');
              const range = doc.createRange();
              range.selectNodeContents([...heading.childNodes].find(n => n.nodeType === Node.TEXT_NODE));
              const r = range.getBoundingClientRect(), f = frame.getBoundingClientRect();
              return [f.x + r.left + 1, f.y + r.top + r.height / 2, f.x + r.right - 1];
            })()`);
            const point = { x: (x + end) / 2, y, button: 'left', clickCount: 2 };
            await guest.cdp('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
            await guest.cdp('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
            assert.ok(await guest.waitFor("document.getSelection()?.toString().includes('Extra')", 3000));
            await clickInEditor(guest, buttonNamed('Comment'));
            assert.ok(await guest.waitFor("document.activeElement.matches('textarea')"));
            await guest.type('Guest feedback on Extra');
            await guest.press('Enter');
            assert.ok(await until(async () => {
              const { threads } = await (await fetch(new URL('_api/comments', url))).json();
              threadId = threads.find(t => t.messages.some(m => m.text === 'Guest feedback on Extra'))?.id;
              return threadId;
            }));
          } else {
            await clickOn(guest, buttonNamed('Comments'));
            assert.ok(await guest.waitFor("document.querySelector('aside')?.innerText.includes('Guest feedback on Extra')"));
          }
          assert.equal(session.commentable, role === 'commenter');
          assert.equal(session.writable, false);
        }
      }
    } finally { await browser.close(); await server.stop(); }
  });

  it('keeps the daemon library, editor title and tab links in sync when renaming and copying', { ...T, skip: chromeSkip() }, async () => {
    const overrides = {
      OPEN_ARTIFACTS_HOME: tmpDir('docs-daemon'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('docs-daemon-state'),
      OPEN_ARTIFACTS_USER_TYPES: tmpDir('docs-user-types'), OPEN_ARTIFACTS_BROWSER: 'none',
    };
    const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    Object.assign(process.env, overrides);
    let daemon, browser;
    try {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const { api, readDaemon } = await import('../packages/daemon/src/client.ts');
      daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, builtinTypesDir: path.dirname(typePath('docs')) });
      const state = await readDaemon();
      const made = await api(state, 'tools.call', {
        name: 'Artifact', arguments: { action: 'publish', type_url: 'open-artifacts://type/docs', title: 'Library review' },
        caller: { harness: 'e2e', session: 'docs-library', workspace: tmpDir('docs-workspace') },
      });
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const id = made.url.split('/').at(-1);
      const source = daemon.store.require(id).root;
      fs.cpSync(path.join(ctx.root, 'doc'), path.join(source, 'doc'), { recursive: true });
      const tab = (await tabs(ctx.root)).find(file => file.name === 'Extra');
      browser = await launch();
      const page = await browser.load(state.url + '/a/' + id + '#' + tab.id, { ready: "document.querySelector('.doc-text h1')?.textContent === 'Extra'" });
      await page.evaluate("location.hash = " + JSON.stringify('#' + ctx.tab));
      assert.ok(await page.waitFor("document.querySelector('.doc-text h1')?.textContent === 'Plan'"));
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Rename'));
      assert.ok(await page.waitFor("document.activeElement.getAttribute('aria-label') === 'Document name'"));
      await page.type('Renamed review');
      // Safari's Enter that picks an input method candidate (key code 229, isComposing false) keeps the field open.
      // The name fields are in the docs frame, so focus is looked for in every frame.
      const imeEnter = async () => {
        for (const type of ['rawKeyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
      };
      await imeEnter();
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.equal(daemon.store.require(id).title, 'Library review', 'the input method Enter renamed the document');
      assert.ok((await page.evaluateAll("document.activeElement.getAttribute('aria-label') === 'Document name'")).includes(true), 'the input method Enter closed the name field');
      await page.press('Enter');
      assert.ok(await until(() => daemon.store.require(id).title === 'Renamed review'));
      await clickOn(page, buttonNamed('Version history'));
      assert.ok(await page.waitFor("document.querySelector('[data-testid=history-panel]')"));
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Duplicate'));
      assert.ok(await page.waitFor("document.activeElement.getAttribute('aria-label') === 'Name of the copy'"));
      await page.type('Library copy');
      await imeEnter();
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.ok((await page.evaluateAll("document.activeElement.getAttribute('aria-label') === 'Name of the copy'")).includes(true), 'the input method Enter made the copy');
      await page.press('Enter');
      assert.ok(await page.waitFor("document.querySelector('header')?.innerText.includes('Library copy')"));
      const copyId = new URL(await page.evaluate('location.href')).pathname.split('/').at(-1);
      assert.notEqual(copyId, id);
      assert.equal(daemon.store.require(copyId).title, 'Library copy');
      assert.ok(await page.waitFor("document.querySelector('.doc-text h1')?.textContent === 'Plan'"));
    } finally {
      await browser?.close();
      await daemon?.close();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('restoring a deleted tab says so in a toast marked as done, with a check mark', { ...T, skip: chromeSkip() }, async () => {
    const root = path.join(tmpDir('docs-restore'), 'plan');
    const source = path.join(tmpDir('docs-restore-src'), 'plan.md');
    fs.writeFileSync(source, SOURCE);
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Plan']);
    const made = await call('batch', root, { batch: [{ verb: 'create', object: 'file', payload: { birthName: 'Spare' } }] });
    await call('delete', root, { ref: { object: 'file', id: made.acks[0].minted } });
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const toast = `[...document.querySelector('iframe[name="open-artifacts-shell"]').contentDocument.querySelectorAll('[data-toast]')].find(toast => toast.textContent.includes('Tab restored'))`;
    try {
      const page = await browser.load(url, { ready: textIn('Intro words'), ignore: [/\/favicon\.ico$/] });
      await clickInEditor(page, `document.querySelector('button[title="Document tabs"]')`);
      await clickInEditor(page, `document.querySelector('[data-testid="tabs-deleted-row"]')`);
      await clickInEditor(page, `document.querySelector('[data-testid="deleted-tab-row"]')`);
      await clickInEditor(page, `document.querySelector('[data-testid="deleted-tab-restore"]:not([disabled])')`);
      assert.ok(await page.waitFor(`!!${toast}`, 10000), 'no toast said the tab was restored');
      assert.equal(await page.evaluate(`!!${toast}.querySelector('svg.lucide-circle-check')`), true, 'the toast has no check mark');
      assert.ok((await tabs(root)).some(file => file.name === 'Spare'), 'the tab did not come back');
      assert.deepEqual(page.problems, []);
    } finally { await browser.close(); }
  });

  it('opens the tab picker from the phone toolbar and navigates without losing the public address', { ...T, skip: chromeSkip() }, async () => {
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Intro words') });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      assert.ok(await page.waitFor("document.querySelector('[data-doc-phone-bar]')"));
      await clickOn(page, buttonNamed('Document tabs'));
      assert.ok(await page.waitFor("document.querySelector('[role=tree]')?.offsetWidth > 0"));
      await clickInEditor(page, "[...document.querySelectorAll('[role=treeitem]')].find(row => row.innerText.trim() === 'Extra')");
      const tab = (await tabs(ctx.root)).find(file => file.name === 'Extra');
      assert.ok(await page.waitFor("document.querySelector('.doc-text h1')?.textContent === 'Extra'"));
      assert.equal(await page.evaluate('location.hash'), '#' + tab.id);
    } finally { await browser.close(); }
  });

  // GitHub issue #25: every tab's sync counted its calls from 1 under the page's one session, so the first writes in a
  // second tab went out under the opIds of the first tab's writes; the server answered them as replays, landed nothing,
  // and the page read the tab back over what was typed.
  it('edits typed in a second tab after edits in the first land on disk and stay in the editor', { ...T, skip: chromeSkip() }, async () => {
    const root = path.join(tmpDir('docs-two-tabs'), 'two-tabs');
    const born = await ctx.cli.json(['create', root, JSON.stringify({
      name: 'Two tabs',
      doc: { markdown: 'Alpha words' },
      batch: [
        { $lid: 'second', verb: 'create', object: 'file', payload: { name: 'Second' } },
        { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:second' }, markdown: 'Bravo words' } },
      ],
    })]);
    const { f: first, second } = born.lids;
    const onDisk = async tab => (await ctx.cli.run(['export', root, '--tab', tab])).stdout;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const editorHas = text => `document.querySelector('iframe[name="open-artifacts-shell"]').contentDocument.querySelector('.doc-text')?.innerText.includes(${JSON.stringify(text)})`;
    const typeAndLand = async (page, tab, line, key) => {
      await page.type(key);
      const want = line + key;
      assert.ok(await until(async () => (await onDisk(tab)).includes(want), 10000), `"${want}" reaches the disk: ${await onDisk(tab)}`);
      return want;
    };
    const browser = await launch();
    try {
      const page = await browser.load(url + '#' + first, { ready: textIn('Alpha words'), ignore: [/\/favicon\.ico$/] });
      await clickInEditor(page, "document.querySelector('.doc-text p')");
      await page.press('End');
      let line = 'Alpha words';
      for (const key of ['1', '2', '3']) line = await typeAndLand(page, first, line, key);

      await clickInEditor(page, `document.querySelector('button[title="Document tabs"]')`);
      await clickInEditor(page, `document.querySelector('[role=tree] [data-tab-row="${second}"]')`);
      assert.ok(await page.waitFor(textIn('Bravo words')));
      await clickInEditor(page, "document.querySelector('.doc-text p')");
      await page.press('End');
      line = 'Bravo words';
      for (const key of ['x', 'y', 'z', 'w']) {
        line = await typeAndLand(page, second, line, key);
        // The editor is not read back over what was typed (that came ~150 ms after a replayed answer).
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.ok(await page.evaluate(editorHas(line)), `the editor still shows "${line}"`);
      }
      assert.match(await onDisk(first), /Alpha words123/);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('archive zips the folder beside it', T, async () => {
    const out = await ctx.cli.json(['archive', ctx.root, '--json']);
    assert.ok(fs.existsSync(out.file), JSON.stringify(out));
    const zip = fs.readFileSync(out.file);
    assert.equal(zip.subarray(0, 2).toString(), 'PK');
    for (const name of ['doc/.sessions.json', 'doc/.people.json', 'doc/tabs/.deleted/']) assert.ok(zip.includes(Buffer.from(name)), name);
  });

  it('open serves the doc, its calls go through the server, wait ends quietly with nothing sent, stop ends it', T, async () => {
    const opened = await ctx.cli.json(['open', ctx.root, '--json']);
    assert.equal(opened.type, TYPE);
    const page = await fetch(opened.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    const viaServer = await call('update', ctx.root, { tab: ctx.tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: 'Written while open.' } }] });
    assert.ok(viaServer.rev > 0);
    assert.match((await ctx.cli.run(['export', ctx.root, '--tab', ctx.tab])).stdout, /Written while open\./);
    const wait = await ctx.cli.run(['wait', ctx.root, '--timeout', '1']);
    assert.equal(wait.code, 2, wait.stdout);
    const comments = await ctx.cli.run(['comments', ctx.root]);
    assert.equal(comments.code, 0, comments.stderr);
    const stop = await ctx.cli.run(['stop']);
    assert.equal(stop.code, 0, stop.stderr);
  });

  it('find counts dropdown chips here and in other tabs, Replace all leaves them, and a renamed option is found by its new name', { ...T, skip: chromeSkip() }, async () => {
    const root = path.join(tmpDir('docs-chips'), 'orchard');
    const born = await ctx.cli.json(['create', root, JSON.stringify({
      name: 'Orchard',
      doc: {
        markdown: '# Orchard\n\nPruning waits for a dry week. Stage: <?oa block stage?>',
        blocks: { stage: { type: 'dropdown', enum: '$lid:stages', index: 0 } },
      },
      batch: [
        { $lid: 'stages', verb: 'create', object: 'enum', payload: { name: 'Stage', options: [{ name: 'Pruning' }, { name: 'Picking' }] } },
        { $lid: 'rows', verb: 'create', object: 'file', payload: { name: 'Rows' } },
        { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:rows' }, markdown: 'East row: <?oa block east?>', blocks: { east: { type: 'dropdown', enum: '$lid:stages', index: 0 } } } },
      ],
    })]);
    const { f: tab, stages } = born.lids;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    const bar = "document.querySelector('[aria-label=\"Find and replace\"]')";
    const shows = (status, others) =>
      `document.querySelector('#doc-find-query')?.nextElementSibling?.textContent === ${JSON.stringify(status)} && ${bar}.querySelector(${JSON.stringify(`[aria-label="${others}"]`)})`;
    const nowhereElse = `${bar}?.innerText.includes('No matches in other tabs')`;
    const search = async text => {
      await clickInEditor(page, "document.querySelector('#doc-find-query')");
      await page.press('a', { ...mod, commands: ['selectAll'] });
      await page.type(text);
    };
    const browser = await launch();
    let page;
    try {
      page = await browser.load(url + '#' + tab, { ready: textIn('dry week'), ignore: [/\/favicon\.ico$/] });
      await clickInEditor(page, "document.querySelector('.doc-text p')");
      await page.press('h', { ...mod, shift: true });
      assert.ok(await page.waitFor(bar));
      await search('pruning');
      assert.ok(await page.waitFor(shows('1 of 2', '1 tab with matches')), 'the chip here and the one in Rows are counted');
      assert.ok(await page.waitFor("document.querySelector('.doc-dropdown.doc-find-match')"));

      await clickInEditor(page, "document.querySelector('#doc-find-replacement')");
      await page.type('Thinning');
      await clickInEditor(page, buttonNamed('Replace all'));
      assert.ok(await page.waitFor(`${shows('1 of 1', '1 tab with matches')} && (${buttonNamed('Replace all')})?.disabled`), 'only the chip is left, and it cannot be replaced');
      const text = (await ctx.cli.run(['export', root, '--tab', tab])).stdout;
      assert.match(text, /Thinning waits for a dry week/);
      assert.match(text, /Stage: Pruning/);

      await call('batch', root, { batch: [{ verb: 'update', ref: { object: 'enum', id: stages }, payload: { kind: 'value', value: { name: 'Stage', options: [{ name: 'Shaping' }, { name: 'Picking' }] } } }] });
      assert.ok(await page.waitFor(`document.querySelector('#doc-find-query')?.nextElementSibling?.textContent === 'No matches' && ${nowhereElse}`), 'the old name is gone here and in Rows');
      await search('shaping');
      assert.ok(await page.waitFor(shows('1 of 1', '1 tab with matches')), 'the new name is found here and in Rows');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  // Last in this suite: it stops the server under the open page.
  it('a dropdown template pressed in "Insert dropdown" becomes a chip; with the server gone, its row says the list was not made', { ...T, skip: chromeSkip() }, async () => {
    const root = path.join(tmpDir('docs-templates'), 'pantry');
    const source = path.join(tmpDir('docs-templates-src'), 'pantry.md');
    fs.writeFileSync(source, '# Pantry\n\nFlour is low.\n');
    const { lids } = await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Pantry']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const picker = `document.querySelector('[role="dialog"][aria-label="Insert dropdown"]')`;
    const row = name => `[...(${picker}?.querySelectorAll('button') ?? [])].find(b => b.querySelector('span.truncate')?.textContent === ${JSON.stringify(name)})`;
    const openPicker = async () => {
      await clickInEditor(page, "[...document.querySelectorAll('.doc-text p')].at(-1)");
      await page.press('End');
      await page.press('Enter');
      await page.type('/drop');
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="option"]')].some(o => o.textContent.trim() === 'Dropdown')`), 'the slash menu offers Dropdown');
      await page.press('Enter');
      assert.ok(await page.waitFor(picker), 'Insert dropdown opens');
    };
    const browser = await launch();
    let page;
    try {
      // The page keeps asking the server it lost: those requests fail, as they should.
      page = await browser.load(url + '#' + lids.f, { ready: textIn('Flour is low'), ignore: [/Failed to fetch|net::ERR_|ERR_CONNECTION_REFUSED|\/_api\/|\/api\//] });
      await openPicker();
      await clickInEditor(page, row('Status'));
      assert.ok(await page.waitFor("document.querySelector('.doc-dropdown')"), 'the template became a chip');
      assert.deepEqual((await ctx.cli.json(['read', root])).enums.map(list => list.name), ['Status'], 'the doc has a Status list');
      await page.press('Escape');

      assert.equal((await ctx.cli.run(['stop'])).code, 0);
      await openPicker();
      await clickInEditor(page, row('Priority'));
      assert.ok(await page.waitFor(`${row('Create failed — retry')} && !${row('Create failed — retry')}.disabled`), 'the row says the list was not made, and can be pressed again');
      assert.ok(await page.waitFor(picker), 'the menu stays open');
    } finally {
      await browser.close();
    }
  });
});

describe(`${TYPE} in Chrome: wide tables and folded sections`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  /** The first non-null answer of `expression` among the page's frames (the editor is in the Shell's frame). */
  const inEditor = async (page, expression) => (await page.evaluateAll(expression)).find(value => value !== null && value !== undefined) ?? null;
  /** Click `element` in the editor once it holds still: the page moves its lines while its fonts and cards come in. */
  const clickStill = async (page, element) => {
    const middle = `(() => {
      const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
      const rect = (document => (${element})?.getBoundingClientRect())(frame.contentDocument);
      const outer = frame.getBoundingClientRect();
      return rect?.width ? [outer.x + rect.x + rect.width / 2, outer.y + rect.y + rect.height / 2] : null;
    })()`;
    let at = null;
    const still = async () => {
      const was = at;
      at = await page.evaluate(middle);
      return at && was && at[0] === was[0] && at[1] === was[1];
    };
    assert.ok(await until(still, 10000), `nothing to click: ${element}`);
    await page.click(...at);
  };

  before(() => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-dock-state'), 'state'), HOME: tmpDir('docs-dock-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('a tall table too wide for the page keeps a scrollbar at the foot of the window, in step with the table', T, async () => {
    const root = path.join(tmpDir('docs-dock'), 'wide');
    const columns = Array.from({ length: 16 }, (_, i) => i + 1);
    const row = cells => `| ${cells.join(' | ')} |`;
    const markdown = ['# Wide', '', 'Above the table.', '', row(columns.map(c => `Heading ${c}`)), row(columns.map(() => '---')),
      ...Array.from({ length: 40 }, (_, r) => row(columns.map(c => `Cell ${r + 1}.${c}`))), '', 'After the table.', ''].join('\n');
    const source = path.join(tmpDir('docs-dock-src'), 'wide.md');
    fs.writeFileSync(source, markdown);
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Wide']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const scrolls = `(() => {
      const bar = document.querySelector('[data-table-dock]');
      const wrapper = document.querySelector('.doc-text > .tableWrapper');
      return bar && wrapper ? { bar: bar.scrollLeft, table: wrapper.scrollLeft, clip: wrapper.dataset.clip ?? null } : null;
    })()`;
    try {
      const page = await browser.load(url, { ready: textIn('Above the table.'), ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor("document.querySelector('[data-table-dock]')", 10000), 'no scrollbar docked under the wide table');
      const placed = await inEditor(page, `(() => {
        const bar = document.querySelector('[data-table-dock]').getBoundingClientRect();
        const scroller = document.querySelector('[data-doc-scroll]').getBoundingClientRect();
        const wrapper = document.querySelector('.doc-text > .tableWrapper').getBoundingClientRect();
        return { bottomGap: Math.round(scroller.bottom - bar.bottom), inside: bar.left >= wrapper.left - 1 && bar.right <= wrapper.right + 1, fromWrapperLeft: Math.abs(bar.left - wrapper.left) < 1.5 };
      })()`);
      // The bar lies under all the table may be scrolled across: from its wrapper's left edge, left of the text.
      assert.deepEqual(placed, { bottomGap: 0, inside: true, fromWrapperLeft: true });

      await inEditor(page, "(() => { document.querySelector('[data-table-dock]').scrollLeft = 150; return true; })()");
      assert.ok(await until(async () => {
        const now = await inEditor(page, scrolls);
        return now?.bar === 150 && now.table === 150;
      }, 5000), `the docked scrollbar did not move the table: ${JSON.stringify(await inEditor(page, scrolls))}`);

      // The table scrolled by itself (as the caret or a trackpad does) takes the docked bar along, and at its right end
      // nothing is cut off on the right any more.
      await inEditor(page, "(() => { const w = document.querySelector('.doc-text > .tableWrapper'); w.scrollLeft = w.scrollWidth; return true; })()");
      assert.ok(await until(async () => {
        const now = await inEditor(page, scrolls);
        return now && now.table > 150 && now.bar === now.table && !(now.clip ?? '').includes('right');
      }, 5000), `the docked scrollbar did not follow the table: ${JSON.stringify(await inEditor(page, scrolls))}`);

      await inEditor(page, "(() => { [...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'After the table.').scrollIntoView({ block: 'center' }); return true; })()");
      assert.ok(await until(async () => !(await inEditor(page, "document.querySelector('[data-table-dock]') ? true : null")), 5000),
        'the docked scrollbar stayed once the foot of the table was in sight');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  // GitHub issue #26: a table too wide for the room beside the text was cut off 48 px left of the text when scrolled, so
  // the space left of the centred text was never used. It starts at the text's left edge, and scrolls into that space.
  it('a picture in a centered table cell keeps its side handles under the pointer while it widens', T, async () => {
    // 2026-11-27: a centered picture grows on both sides, so its handles moved half as far as the pointer.
    const root = path.join(tmpDir('docs-picture'), 'pictures');
    const source = path.join(tmpDir('docs-picture-src'), 'pictures.md');
    fs.writeFileSync(source, '# Pictures\n\nAbove the table.\n');
    const tab = (await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Pictures'])).lids.f;
    const picture = path.join(path.dirname(source), 'red.png');
    fs.writeFileSync(picture, png([200, 30, 30], { width: 120, height: 60 }));
    const blob = /\/_blob\/([0-9a-f]+)/.exec((await ctx.cli.run(['upload', root, picture])).stdout)?.[1];
    assert.ok(blob, 'the picture is uploaded');
    await ctx.cli.json(['update', root, JSON.stringify({ tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: `| Left | A centered column, wide enough to give the picture room to grow |\n| :--- | :---: |\n| a | ![Red](blob/${blob}) |` } }] })]);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    // Points on the page from boxes in the editor's frame.
    const onPage = selector => `(() => {
      const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
      const box = frame?.contentDocument?.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      const outer = frame?.getBoundingClientRect();
      return box?.width ? { x: outer.x + box.x + box.width / 2, y: outer.y + box.y + box.height / 2 } : null;
    })()`;
    const pointer = (page, type, x, y, buttons) => page.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    try {
      const page = await browser.load(url, { ready: textIn('Above the table.'), ignore: [/\/favicon\.ico$/] });
      const image = 'td[data-align="center"] .doc-media';
      assert.ok(await page.waitFor(`!!${onPage(image)}`, 10000), 'the picture shows in the centered cell');
      const at = await page.evaluate(onPage(image));
      await page.click(at.x, at.y);
      for (const [side, step] of [['e', 12], ['w', -10], ['e', -8]]) {
        const handle = `.doc-image-handle-${side}`;
        assert.ok(await page.waitFor(`!!${onPage(handle)}`, 5000), `the ${side} handle shows`);
        const grab = await page.evaluate(onPage(handle));
        await pointer(page, 'mousePressed', grab.x, grab.y, 1);
        let x = grab.x;
        for (let i = 1; i <= 3; i++) {
          x = grab.x + step * i;
          await pointer(page, 'mouseMoved', x, grab.y, 1);
          assert.ok(await until(async () => Math.abs((await page.evaluate(onPage(handle)))?.x - x) <= 1.5, 3000),
            `the ${side} handle stays under the pointer: ${JSON.stringify({ pointer: x, handle: await page.evaluate(onPage(handle)) })}`);
        }
        await pointer(page, 'mouseReleased', x, grab.y, 0);
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      await ctx.cli.run(['stop', root]);
    }
  });

  it('a table wider than the page starts at the text and scrolls into the space left of it; one that fits does not move', T, async () => {
    const root = path.join(tmpDir('docs-lead'), 'lead');
    const row = cells => `| ${cells.join(' | ')} |`;
    const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
    const fits = ['Owner', 'Area', 'Status', 'Due date', 'Budget', 'Risk level', 'Next review', 'Notes'];
    const markdown = ['# Lead', '', 'Above the tables.', '',
      row(fits), row(fits.map(() => '---')), row(['Ana', 'Platform work', 'In progress', '2026-12-01', '$12,000', 'Medium', 'Weekly sync', 'Watch closely']), '',
      row(letters.map(l => `Column ${l}`)), row(letters.map(() => '---')), ...[1, 2, 3].map(r => row(letters.map(l => `Value ${r}${l}`))), '',
      'After the tables.', ''].join('\n');
    const source = path.join(tmpDir('docs-lead-src'), 'lead.md');
    fs.writeFileSync(source, markdown);
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Lead']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    // Where table `i` is, against the text's left edge and the left edge of the page's scrolling box.
    const where = i => `(() => {
      const wrapper = document.querySelectorAll('.doc-text > .tableWrapper')[${i}];
      const text = document.querySelector('.doc-text');
      const scroller = document.querySelector('[data-doc-scroll]');
      if (!wrapper || !text || !scroller) return null;
      const table = wrapper.querySelector(':scope > table').getBoundingClientRect();
      const box = wrapper.getBoundingClientRect();
      const textLeft = text.getBoundingClientRect().left + text.clientLeft;
      const pageLeft = scroller.getBoundingClientRect().left + scroller.clientLeft;
      const style = getComputedStyle(wrapper);
      const hit = document.elementFromPoint(pageLeft + 40, table.top + table.height / 2);
      return {
        fromText: Math.round(table.left - textLeft),
        wrapperFromPage: Math.round(box.left - pageLeft),
        rightGap: Math.round(box.left + wrapper.clientLeft + wrapper.clientWidth - table.right),
        textLeftOfPage: Math.round(textLeft - pageLeft),
        overflow: wrapper.scrollWidth - wrapper.clientWidth,
        scrollLeft: Math.round(wrapper.scrollLeft),
        clip: wrapper.dataset.clip ?? null,
        leftEdge: style.borderLeftWidth === '1px' && style.backgroundImage.includes('gradient'),
        cellAtLeft: !!hit?.closest('td, th') && wrapper.contains(hit),
      };
    })()`;
    const scrollTo = (i, x) => inEditor(page, `(() => { const w = document.querySelectorAll('.doc-text > .tableWrapper')[${i}]; w.scrollIntoView({ block: 'center' }); w.scrollLeft = ${x}; return true; })()`);
    let page;
    try {
      page = await browser.load(url, { ready: "document.querySelectorAll('.doc-text > .tableWrapper').length === 2", settle: 1500, ignore: [/\/favicon\.ico$/] });
      await scrollTo(1, 0);
      assert.ok(await until(async () => (await inEditor(page, where(1)))?.clip === 'right', 5000), `the wide table is not cut off on the right: ${JSON.stringify(await inEditor(page, where(1)))}`);
      const start = await inEditor(page, where(1));
      // Unscrolled, it starts at the text's left edge, while its wrapper reaches to 24 px (rounded up to a whole pixel of
      // the text's left edge) from the page's left edge.
      assert.ok(start.textLeftOfPage > 200, `the window is too narrow to leave room left of the text: ${JSON.stringify(start)}`);
      assert.deepEqual([start.fromText, start.leftEdge, start.cellAtLeft], [0, false, false], JSON.stringify(start));
      assert.ok(start.wrapperFromPage >= 24 && start.wrapperFromPage <= 25, `the wrapper does not reach the page's gutter: ${JSON.stringify(start)}`);

      // Part way: it is drawn left of the text, out to the page's gutter, and cut off on both sides.
      await scrollTo(1, start.textLeftOfPage);
      assert.ok(await until(async () => (await inEditor(page, where(1)))?.clip === 'left right', 5000), `not cut off on both sides: ${JSON.stringify(await inEditor(page, where(1)))}`);
      const middle = await inEditor(page, where(1));
      assert.ok(middle.fromText < -48, `the table did not move past 48 px left of the text: ${JSON.stringify(middle)}`);
      assert.deepEqual([middle.leftEdge, middle.cellAtLeft], [true, true], `nothing drawn in the space left of the text: ${JSON.stringify(middle)}`);

      // At its right end its last column meets the wrapper's right edge, and only its left side is cut off.
      await scrollTo(1, 100000);
      assert.ok(await until(async () => (await inEditor(page, where(1)))?.clip === 'left', 5000), `not cut off on the left only: ${JSON.stringify(await inEditor(page, where(1)))}`);
      const end = await inEditor(page, where(1));
      assert.equal(end.scrollLeft, end.overflow);
      assert.ok(end.rightGap >= 0 && end.rightGap <= 3, JSON.stringify(end));

      // A table wider than the text that fits the room beside it starts at the text and does not scroll.
      const fitting = await inEditor(page, where(0));
      assert.deepEqual([fitting.fromText, fitting.overflow, fitting.clip], [0, 0, null], JSON.stringify(fitting));
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  it('suggestions in a folded section gather at its heading, and choosing them unfolds it', T, async () => {
    const root = path.join(tmpDir('docs-fold'), 'notes');
    const source = path.join(tmpDir('docs-fold-src'), 'notes.md');
    fs.writeFileSync(source, ['# Notes', '', 'An opening line.', '', '## Plan', '', 'Save the draft every hour.', '', 'Comment on the open questions.', '', '## Later', '', 'Words after the plan.', ''].join('\n'));
    const made = await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Notes']);
    const tab = made.lids.f;
    for (const [text, by] of [['Save', 'Store'], ['Comment', 'Review']])
      await ctx.cli.json(['update', root, JSON.stringify({ tab, suggest: true, ops: [{ op: 'replace', target: { kind: 'find', text }, source: { text: by } }] })]);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const folded = "document.querySelector('[aria-label=\"Expand section, Plan\"]')";
    const group = '[data-folded-suggestions]';
    const atHeading = selector => `(() => {
      const item = document.querySelector(${JSON.stringify(selector)});
      const heading = document.querySelector('.doc-heading-folded');
      if (!item || !heading) return null;
      return { ids: item.dataset.foldedSuggestions ?? item.dataset.marginMarker, gap: Math.round(Math.abs(item.getBoundingClientRect().top - heading.getBoundingClientRect().top)) };
    })()`;
    try {
      const page = await browser.load(url, { ready: textIn('An opening line.'), settle: 1500, ignore: [/\/favicon\.ico$/] });
      // The heading's own button folds it (folding is not what's tested here).
      const fold = name => inEditor(page, `(() => { const button = ${buttonNamed(`Collapse section, ${name}`)}; button?.click(); return button ? true : null; })()`);
      assert.ok(await page.waitFor("document.querySelectorAll('[data-suggest-card]').length === 2", 10000), 'no cards for the two suggestions');

      // Wide: the column holds one card for the folded section, level with its heading.
      assert.ok(await until(() => fold('Plan'), 5000), 'no button folds Plan');
      assert.ok(await page.waitFor(folded, 5000), 'the section did not fold');
      assert.ok(await until(async () => (await inEditor(page, atHeading(group)))?.gap <= 24, 5000),
        `the folded section's suggestions are not at its heading: ${JSON.stringify(await inEditor(page, atHeading(group)))}`);
      assert.equal((await inEditor(page, atHeading(group))).ids.split(' ').length, 2);
      assert.equal(await inEditor(page, "document.querySelectorAll('[data-suggest-card]').length"), 0);
      assert.equal(await inEditor(page, `document.querySelector('${group}').getAttribute('aria-label')`), '2 suggestions in the section “Plan”: show them');
      await clickStill(page, `document.querySelector('${group}')`);
      assert.ok(await page.waitFor(`!${folded} && document.querySelector('[aria-label="Collapse section, Plan"]')`, 5000), 'the card did not unfold the section');
      assert.ok(await page.waitFor("document.querySelectorAll('[data-suggest-card]').length === 2", 5000), 'the two cards did not come back');

      // Narrow (no room for the column's cards): one marker by the heading counts both and unfolds the section.
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1050, height: 800, deviceScaleFactor: 1, mobile: false });
      assert.ok(await until(() => fold('Plan'), 5000), 'no button folds Plan');
      assert.ok(await page.waitFor(folded, 5000), 'the section did not fold in the narrow window');
      const marker = '[data-margin-marker^="folded:"]';
      assert.ok(await until(async () => (await inEditor(page, atHeading(marker)))?.gap <= 24, 5000),
        `no marker by the folded heading: ${JSON.stringify(await inEditor(page, "[...document.querySelectorAll('[data-margin-marker]')].map(m => m.outerHTML)"))}`);
      assert.deepEqual(await inEditor(page, `(button => button && [button.getAttribute('aria-label'), button.textContent.trim()])(document.querySelector('${marker} button'))`), ['2 suggestions in the section “Plan”', '2']);
      await clickStill(page, `document.querySelector('${marker} button')`);
      assert.ok(await page.waitFor(`!${folded} && document.querySelector('[aria-label="Collapse section, Plan"]')`, 5000), 'the marker did not unfold the section');
      await page.cdp('Emulation.clearDeviceMetricsOverride', {});
      assert.deepEqual(page.problems, []);
      const { suggestions } = await ctx.cli.json(['read', root, tab, '--suggestions']);
      assert.equal(suggestions.length, 2, 'folding and unfolding changed the suggestions in the file');
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  it('a suggestion only partly in a folded section keeps its own card, by its words still in sight', T, async () => {
    const root = path.join(tmpDir('docs-part'), 'part');
    const source = path.join(tmpDir('docs-part-src'), 'part.md');
    fs.writeFileSync(source, ['# Notes', '', 'An opening line.', '', '## Plan', '', 'Save the draft every hour.', '', '## Later', '', 'Save the notes at the end.', ''].join('\n'));
    const made = await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Part']);
    const tab = made.lids.f;
    const ops = ['Save the draft', 'Save the notes'].map(text => ({ op: 'replace', target: { kind: 'find', text }, source: { text: text.replace('Save', 'Store') } }));
    await ctx.cli.json(['update', root, JSON.stringify({ tab, suggest: true, ops })]);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const placed = `(() => {
      const card = document.querySelector('[data-suggest-card]');
      const line = [...document.querySelectorAll('.doc-text p')].find(p => p.textContent.includes('at the end'));
      return card && line ? { cards: document.querySelectorAll('[data-suggest-card]').length, gap: Math.round(Math.abs(card.getBoundingClientRect().top - line.getBoundingClientRect().top)) } : null;
    })()`;
    try {
      const page = await browser.load(url, { ready: textIn('An opening line.'), settle: 1500, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor("document.querySelectorAll('[data-suggest-card]').length === 1", 10000), 'no card for the suggestion');
      assert.ok(await inEditor(page, `(() => { const button = ${buttonNamed('Collapse section, Plan')}; button?.click(); return button ? true : null; })()`));
      assert.ok(await page.waitFor("document.querySelector('[aria-label=\"Expand section, Plan\"]')", 5000), 'the section did not fold');
      assert.ok(await until(async () => (await inEditor(page, placed))?.gap <= 24, 5000), `the card is not by the words in sight: ${JSON.stringify(await inEditor(page, placed))}`);
      assert.equal((await inEditor(page, placed)).cards, 1);
      assert.equal(await inEditor(page, "document.querySelector('[data-folded-suggestions]') ? true : null"), null);
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  /** Where `element` (in the editor's frame) is in the top page: its left edge plus `dx` (its middle when null), and its middle. */
  const placeOf = (element, dx = null) => `(() => {
    const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
    const rect = (document => (${element})?.getBoundingClientRect())(frame.contentDocument);
    const outer = frame.getBoundingClientRect();
    return rect?.width ? [outer.x + rect.x + ${dx ?? 'rect.width / 2'}, outer.y + rect.y + rect.height / 2] : null;
  })()`;

  it("a heading has no block handle and its fold chevron is in the middle of its first line; a check item's box is level with its first line", T, async () => {
    // 2026-12-03: every block had a handle, which covered a heading's fold button; the fold chevron sat on the text's
    // baseline; and a check item's text sat a paragraph margin below its box.
    const root = path.join(tmpDir('docs-gutter'), 'gutter');
    const source = path.join(tmpDir('docs-gutter-src'), 'gutter.md');
    fs.writeFileSync(source, ['# Meeting notes', '', 'An opening line.', '', '## Action items', '',
      '- [ ] Check the roast date with the roastery before the launch, and tell support what to say when people ask about it', '- [x] Book the room', ''].join('\n'));
    const tab = (await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Gutter'])).lids.f;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const heading = "[...document.querySelectorAll('.doc-text h2')].find(h => h.textContent === 'Action items')";
    try {
      const page = await browser.load(url, { ready: textIn('An opening line.'), settle: 1500, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(`document.querySelectorAll('.doc-check-item').length === 2`, 10000), 'no check items');

      // Each box is in the middle of its item's first line, and the item's text starts at the item's top.
      const level = await inEditor(page, `(items => items.length ? items.map(item => {
        const box = item.querySelector('.doc-check').getBoundingClientRect();
        const text = item.querySelector('.doc-check-body > p');
        const top = text.getBoundingClientRect().top;
        return { middles: Math.abs(box.top + box.height / 2 - (top + parseFloat(getComputedStyle(text).lineHeight) / 2)) < 1, textAtTop: Math.abs(top - item.getBoundingClientRect().top) < 1 };
      }) : null)([...document.querySelectorAll('.doc-check-item')])`);
      assert.deepEqual(level, [{ middles: true, textAtTop: true }, { middles: true, textAtTop: true }]);

      // Over the heading and over the list: no handle (only tables have one). The heading's fold button shows, one
      // line high, in the middle of the heading's first line.
      for (const over of [placeOf(heading, '20'), placeOf("document.querySelector('.doc-check-item')", '40')]) {
        await page.hover(...await page.evaluate(over));
        await sleep(300);
        assert.equal(await inEditor(page, "document.querySelector('[data-table-handle], [data-block-handle]') ? true : null"), null, 'a handle beside a block that is not a table');
      }
      await page.hover(...await page.evaluate(placeOf(heading, '20')));
      const fold = await inEditor(page, `(() => {
        const button = (${heading})?.querySelector('.doc-fold-button');
        if (!button) return null;
        const box = button.getBoundingClientRect();
        const head = (${heading}).getBoundingClientRect();
        const line = parseFloat(getComputedStyle(${heading}).lineHeight);
        return { onFirstLine: Math.abs(box.top + box.height / 2 - (head.top + line / 2)) < 1 && Math.abs(box.height - line) < 1, besideText: Math.abs(box.right - head.left) < 1 };
      })()`);
      assert.deepEqual(fold, { onFirstLine: true, besideText: true });
      // The chevron as drawn: the rows it inks are centered in the button (before, it sat on the text's baseline).
      const clip = await page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const rect = (${heading.replaceAll('document', 'frame.contentDocument')}).querySelector('.doc-fold-button').getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        return { x: outer.x + rect.x, y: outer.y + rect.y, width: rect.width, height: rect.height, scale: 1 };
      })()`);
      const { data } = await page.cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip });
      const rows = await page.evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${data}';
        await image.decode();
        const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height);
        const inked = [];
        for (let y = 0; y < image.height; y++)
          for (let x = 0; x < image.width; x++) {
            const i = (y * image.width + x) * 4;
            if (rgba[i] + rgba[i + 1] + rgba[i + 2] < 600) { inked.push(y); break; }
          }
        return { height: image.height, top: inked[0] ?? null, bottom: inked.at(-1) ?? null };
      })()`);
      assert.ok(rows.top !== null, 'the fold button draws no chevron');
      assert.ok(Math.abs((rows.top + rows.bottom) / 2 - (rows.height - 1) / 2) <= 1.5, `the chevron is not in the middle of its line: ${JSON.stringify(rows)}`);

      // Hovered, the heading shows a button 8 px after its last word, level with its line, that copies a link to it.
      const link = "document.querySelector('[data-heading-link]')";
      await page.hover(...await page.evaluate(placeOf(heading, '20')));
      assert.ok(await page.waitFor(link, 5000), 'no link button beside the heading');
      const linked = await inEditor(page, `(() => {
        const button = ${link}?.getBoundingClientRect();
        if (!button) return null;
        const range = document.createRange();
        range.selectNodeContents(${heading});
        const words = [...range.getClientRects()].at(-1);
        return { label: ${link}.getAttribute('aria-label'), gap: Math.round(button.left - words.right), level: Math.abs(button.top + button.height / 2 - (words.top + words.height / 2)) <= 1, size: button.width };
      })()`);
      assert.deepEqual(linked, { label: 'Copy link to heading, Action items', gap: 8, level: true, size: 24 });
      await page.cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await page.click(...await page.evaluate(placeOf(link)));
      assert.ok(await page.waitFor(textIn('Link copied'), 5000), 'the heading link was not copied');
      const copied = (await page.evaluateAll(`document.querySelector('.doc-text') ? navigator.clipboard.readText() : null`)).find(text => typeof text === 'string');
      assert.match(copied, new RegExp(`#${tab}\\.\\S+~[^~]*action`, 'i'), copied);
      // Away from a heading, no button.
      await page.hover(...await page.evaluate(placeOf("document.querySelector('.doc-check-item')", '40')));
      assert.ok(await until(async () => (await inEditor(page, `${link} ? true : null`)) === null, 5000), 'the link button stayed beside a list item');

      // The real mouse on the fold button folds the section, and no menu opens.
      await page.click(...await page.evaluate(placeOf(`(${heading})?.querySelector('.doc-fold-button')`)));
      assert.ok(await page.waitFor("document.querySelector('[aria-label=\"Expand section, Action items\"]')", 5000), 'the fold button did not fold the section');
      assert.equal(await inEditor(page, "document.querySelector('[role=menu]') ? true : null"), null, 'a menu opened');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  it("a table's handle, left of its top edge, selects the table when clicked and moves it when dragged, never into a table", T, async () => {
    // 2026-12-03: every block had a handle that opened a menu (copy, duplicate, delete) and did not drag. Now only a
    // table has one: a click selects its cells, a drag moves it.
    const root = path.join(tmpDir('docs-handle'), 'handle');
    const source = path.join(tmpDir('docs-handle-src'), 'handle.md');
    fs.writeFileSync(source, ['# Tables', '', 'Above the table.', '', '| Layer | From |', '| --- | --- |', '| Rules | The prompt |', '| Types | The list |', '',
      'Below the table.', '', 'The last line of the doc.', ''].join('\n'));
    const tab = (await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Handle'])).lids.f;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const handle = "document.querySelector('[data-table-handle] button')";
    const paragraph = text => `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === ${JSON.stringify(text)})`;
    const cell = text => `[...document.querySelectorAll('.doc-text td p, .doc-text th p')].find(p => p.textContent === ${JSON.stringify(text)})`;
    const order = `(blocks => blocks.length ? blocks.map(block => block.querySelector('table') || block.matches('table') ? 'table' : block.textContent) : null)([...document.querySelectorAll('.doc-text > *')].filter(block => block.offsetHeight))`;
    try {
      const page = await browser.load(url, { ready: textIn('Above the table.'), settle: 1500, ignore: [/\/favicon\.ico$/] });
      const before = ['Tables', 'Above the table.', 'table', 'Below the table.', 'The last line of the doc.'];
      assert.deepEqual(await inEditor(page, order), before);

      // Over a paragraph: no handle. Over the table: one, its top level with the table's, 18 px left of the table.
      await page.hover(...await page.evaluate(placeOf(paragraph('Above the table.'))));
      await sleep(300);
      assert.equal(await inEditor(page, `${handle} ? true : null`), null, 'a handle beside a paragraph');
      await page.hover(...await page.evaluate(placeOf(cell('The prompt'))));
      assert.ok(await page.waitFor(handle, 5000), 'no handle beside the table');
      const placed = await inEditor(page, `(() => {
        const grip = ${handle}?.getBoundingClientRect();
        const table = document.querySelector('.doc-text table').getBoundingClientRect();
        const page = document.querySelector('.doc-page').getBoundingClientRect();
        return grip ? { label: ${handle}.getAttribute('aria-label'), gap: Math.round(table.left - grip.right), top: Math.round(grip.top - table.top), inPage: grip.left >= page.left } : null;
      })()`);
      assert.deepEqual(placed, { label: 'Drag to move table', gap: 18, top: 0, inPage: true });

      // A click selects every cell of the table, and opens no menu.
      await page.click(...await page.evaluate(placeOf(handle)));
      assert.ok(await page.waitFor("document.querySelectorAll('.doc-text .selectedCell').length === 6", 5000),
        `the click did not select the table: ${await inEditor(page, "document.querySelectorAll('.doc-text .selectedCell').length")} cells selected`);
      assert.equal(await inEditor(page, "document.querySelector('[role=menu]') ? true : null"), null, 'a menu opened');

      // Dropped into the table: refused, nothing moves.
      await page.hover(...await page.evaluate(placeOf(cell('The prompt'))));
      assert.ok(await page.waitFor(handle, 5000), 'no handle beside the table');
      await page.dragDrop(await page.evaluate(placeOf(handle)), await page.evaluate(placeOf(cell('The list'))));
      await sleep(300);
      assert.deepEqual(await inEditor(page, order), before);

      // Dropped at the end of the last line: the table moves there, once.
      await page.hover(...await page.evaluate(placeOf(cell('The prompt'))));
      assert.ok(await page.waitFor(handle, 5000), 'no handle beside the table');
      const end = await page.evaluate(placeOf(paragraph('The last line of the doc.')));
      // Over the drop point, before the drop: a 4 px rounded bar, the accent at half strength, marks where it lands.
      let bar = null;
      await page.dragDrop(await page.evaluate(placeOf(handle)), [end[0] + 150, end[1]], {
        over: async () => {
          await sleep(100);
          bar = await inEditor(page, `(bar => bar ? (style => ({ height: bar.getBoundingClientRect().height, radius: parseFloat(style.borderTopLeftRadius) >= 2,
            color: style.backgroundColor, below: bar.getBoundingClientRect().top >= ${paragraph('The last line of the doc.')}.getBoundingClientRect().bottom - 4 }))(getComputedStyle(bar)) : null)(document.querySelector('.prosemirror-dropcursor-block'))`);
        },
      });
      assert.ok(bar, 'no bar where the table would land');
      assert.equal(bar.height, 4);
      assert.ok(bar.radius, 'the bar has square ends');
      assert.ok(bar.below, 'the bar is not after the last line');
      assert.match(bar.color, /^(color\(srgb 0\.14\d* 0\.49\d* 0\.87\d* \/ 0\.5\)|rgba\(37, 125, 224, 0\.5\))$/);
      const after = ['Tables', 'Above the table.', 'Below the table.', 'The last line of the doc.', 'table'];
      assert.ok(await until(async () => JSON.stringify(await inEditor(page, order)) === JSON.stringify(after), 5000),
        `the table did not move to the end: ${JSON.stringify(await inEditor(page, order))}`);
      assert.equal(await inEditor(page, "document.querySelectorAll('.doc-text table').length || null"), 1);
      // Saved so: the file has the table once, after the last line.
      const saved = async () => (await ctx.cli.run(['read', root, tab, '--markdown'])).stdout;
      assert.ok(await until(async () => /The last line of the doc\.\s*\n\s*\| Layer \| From \|/.test(await saved()), 10000), `the move was not saved: ${await saved()}`);
      assert.equal((await saved()).match(/\| Layer \|/g).length, 1);

      // Dragged up beside the text, where the pointer is when the table hangs from its handle: the bar shows between
      // the blocks level with it, and the table lands there.
      await page.hover(...await page.evaluate(placeOf(cell('The prompt'))));
      assert.ok(await page.waitFor(handle, 5000), 'no handle beside the moved table');
      const [gutter] = await page.evaluate(placeOf(handle));
      const above = await page.evaluate(placeOf(paragraph('Above the table.'), '2'));
      let between = null;
      await page.dragDrop(await page.evaluate(placeOf(handle)), [gutter, above[1]], {
        over: async () => {
          await sleep(100);
          between = await inEditor(page, `(bar => bar ? Math.abs(bar.getBoundingClientRect().top + 2 - (${paragraph('Tables')} ?? document.querySelector('.doc-text h1')).getBoundingClientRect().bottom) < 40 : null)(document.querySelector('.prosemirror-dropcursor-block'))`);
        },
      });
      assert.equal(between, true, 'no bar between the heading and the paragraph beside the text');
      const back = ['Tables', 'table', 'Above the table.', 'Below the table.', 'The last line of the doc.'];
      assert.ok(await until(async () => JSON.stringify(await inEditor(page, order)) === JSON.stringify(back), 5000),
        `the table did not move up: ${JSON.stringify(await inEditor(page, order))}`);
      assert.equal(await inEditor(page, "document.querySelectorAll('.doc-text table').length || null"), 1);
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  it("a table's grips are thin pills that fill out and show their dots on hover, and its corner handle resizes every column in proportion", T, async () => {
    // 2026-12-03: the grips were always drawn full with an icon, and a table had no handle at its corner: its width
    // could only be changed one column at a time.
    const root = path.join(tmpDir('docs-resize'), 'resize');
    const source = path.join(tmpDir('docs-resize-src'), 'resize.md');
    fs.writeFileSync(source, ['# Widths', '', 'Above the table.', '', '| Layer | Where it comes from | Decides |', '| --- | --- | --- |',
      '| Rules | The system prompt and the tool guide | Whether to make an artifact |', '| Types | The list the tool gives back | Which type fits |', '',
      'Below the table.', ''].join('\n'));
    const tab = (await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Resize'])).lids.f;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const grip = kind => `document.querySelector('[data-table-grip][data-kind=${kind}]')`;
    const corner = "document.querySelector('[data-table-resize]')";
    const cell = text => `[...document.querySelectorAll('.doc-text td p, .doc-text th p')].find(p => p.textContent === ${JSON.stringify(text)})`;
    const paragraph = text => `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === ${JSON.stringify(text)})`;
    const pseudo = (element, which) => `(el => el ? (style => ({ width: style.width, height: style.height, shown: style.display !== 'none' }))(getComputedStyle(el, '${which}')) : null)(${element})`;
    // The table's width, the room beside the text, and the width each column is set to (none: null).
    const sizes = `(table => table ? (wrapper => (style => ({
      width: Math.round(table.getBoundingClientRect().width),
      room: Math.floor(wrapper.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
      set: [...table.rows[0].cells].map(c => c.getAttribute('data-colwidth') && Number(c.getAttribute('data-colwidth'))),
      drawn: [...table.rows[0].cells].map(c => Math.round(c.getBoundingClientRect().width)),
    }))(getComputedStyle(wrapper)))(table.parentElement) : null)(document.querySelector('.doc-text table'))`;
    const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    try {
      const page = await browser.load(url, { ready: textIn('Above the table.'), settle: 1500, ignore: [/\/favicon\.ico$/] });

      // At rest, a grip is a thin pill with no dots, and the table's handle shows its dots.
      await page.hover(...await page.evaluate(placeOf(cell('Rules'))));
      assert.ok(await page.waitFor(`${grip('col')} && ${grip('row')} && ${corner}`, 5000), 'no grips or corner handle over the table');
      await sleep(300);
      assert.deepEqual(await inEditor(page, pseudo(grip('col'), '::before')), { width: '24px', height: '8px', shown: true });
      assert.equal((await inEditor(page, pseudo(grip('col'), '::after'))).shown, false, 'a resting grip shows its dots');
      assert.deepEqual(await inEditor(page, pseudo(grip('row'), '::before')), { width: '8px', height: '24px', shown: true });
      assert.deepEqual(await inEditor(page, pseudo("document.querySelector('[data-table-handle] button')", '::after')), { width: '8px', height: '12px', shown: true });

      // Hovered, the pill fills the grip's box and shows its dots.
      await page.hover(...await page.evaluate(placeOf(grip('col'))));
      await sleep(400);
      assert.deepEqual(await inEditor(page, pseudo(grip('col'), '::before')), { width: '24px', height: '14px', shown: true });
      assert.deepEqual(await inEditor(page, pseudo(grip('col'), '::after')), { width: '12px', height: '8px', shown: true });

      // The corner handle sits just past the table's bottom-right corner.
      await page.hover(...await page.evaluate(placeOf(cell('Which type fits'))));
      assert.ok(await page.waitFor(corner, 5000), 'no corner handle');
      const placed = await inEditor(page, `(() => {
        const handle = ${corner}?.getBoundingClientRect();
        const table = document.querySelector('.doc-text table').getBoundingClientRect();
        return handle ? { label: ${corner}.getAttribute('aria-label'), dx: Math.round(handle.left - table.right), dy: Math.round(handle.top - table.bottom), size: handle.width } : null;
      })()`);
      assert.deepEqual(placed, { label: 'Resize table', dx: 0, dy: 0, size: 24 });

      // Dragged 150 px left: the table is 150 px narrower, each column set, in the order of their widths before, and
      // drawn at the widths set.
      const before = await inEditor(page, sizes);
      assert.deepEqual(before.set, [null, null, null]);
      const [x, y] = await page.evaluate(placeOf(corner));
      await page.dragMouse([x, y], [x - 150, y], { steps: 8 });
      assert.ok(await until(async () => (await inEditor(page, sizes)).set.every(Boolean), 5000), `no width set: ${JSON.stringify(await inEditor(page, sizes))}`);
      const narrower = await inEditor(page, sizes);
      assert.ok(Math.abs(narrower.width - (before.width - 150)) <= 2, `${before.width} → ${narrower.width}, not 150 px narrower`);
      assert.ok(Math.abs(narrower.set.reduce((all, w) => all + w, 0) - narrower.width) <= 1, `set ${narrower.set}, drawn ${narrower.width} wide`);
      const rank = widths => widths.map((w, i) => i).sort((a, b) => widths[a] - widths[b]).join();
      assert.equal(rank(narrower.set), rank(before.drawn), `${before.drawn} scaled to ${narrower.set}`);
      narrower.set.forEach((w, i) => assert.ok(Math.abs(narrower.drawn[i] - w) <= 1, `column ${i} set to ${w} but drawn ${narrower.drawn[i]} wide`));
      assert.equal(await inEditor(page, "document.querySelector('.doc-text table[data-resizing]') ? true : null"), null, 'still drawn as dragged');

      // One undo takes it back.
      await page.click(...await page.evaluate(placeOf(paragraph('Below the table.'))));
      await page.press('z', mod);
      assert.ok(await until(async () => (await inEditor(page, sizes)).set.every(w => w === null), 5000), `the undo left ${JSON.stringify(await inEditor(page, sizes))}`);
      assert.ok(Math.abs((await inEditor(page, sizes)).width - before.width) <= 1);

      // Dragged far right: no wider than the room beside the text.
      await page.hover(...await page.evaluate(placeOf(cell('Which type fits'))));
      assert.ok(await page.waitFor(corner, 5000), 'no corner handle');
      const [x2, y2] = await page.evaluate(placeOf(corner));
      await page.dragMouse([x2, y2], [x2 + 2000, y2], { steps: 8 });
      assert.ok(await until(async () => (await inEditor(page, sizes)).set.every(Boolean), 5000), 'no width set');
      const widest = await inEditor(page, sizes);
      assert.ok(Math.abs(widest.width - widest.room) <= 1, `${widest.width} px wide, the room is ${widest.room}`);
      // Saved: the file's cells have the widths.
      const html = path.join(tmpDir('docs-resize-out'), 'out.html');
      const exported = async () => (await ctx.cli.run(['export', root, '--tab', tab, '--format', 'html', '--out', html]), fs.readFileSync(html, 'utf8'));
      const share = widest.set.map(w => (w / widest.set.reduce((all, each) => all + each, 0)) * 100);
      const savedShares = async () => [...((await exported()).match(/<colgroup>([\s\S]*?)<\/colgroup>/)?.[1] ?? '').matchAll(/width:([\d.]+)%/g)].map(m => Number(m[1]));
      assert.ok(await until(async () => (shares => shares.length === 3 && shares.every((pct, i) => Math.abs(pct - share[i]) < 0.1))(await savedShares()), 10000),
        `saved ${await savedShares()}, set ${share}`);

      // As wide as the room, past the text: with the pointer in its last column it still has its handle, and the bar
      // that adds a column, beside the table, its strip level with the corner handle's square.
      const append = kind => `document.querySelector('[data-table-append=${kind}]')`;
      await page.hover(...await page.evaluate(placeOf(cell('Which type fits'))));
      assert.ok(await page.waitFor(`document.querySelector('[data-table-handle]') && ${append('col')} && ${append('row')} && ${corner}`, 5000),
        `over the last cell: ${await inEditor(page, `JSON.stringify({ handle: !!document.querySelector('[data-table-handle]'), col: !!${append('col')}, row: !!${append('row')} })`)}`);
      const bars = await inEditor(page, `(() => {
        const table = document.querySelector('.doc-text table').getBoundingClientRect();
        const col = ${append('col')}.getBoundingClientRect(), row = ${append('row')}.getBoundingClientRect(), resize = ${corner}.getBoundingClientRect();
        const strip = el => (style => ({ left: parseFloat(style.left), width: parseFloat(style.width) }))(getComputedStyle(el, '::before'));
        return {
          labels: [${append('col')}.getAttribute('aria-label'), ${append('row')}.getAttribute('aria-label')],
          col: { dx: Math.round(col.left - table.right), top: Math.round(col.top - table.top), height: Math.round(col.height - table.height), width: col.width },
          row: { dy: Math.round(row.top - table.bottom), left: Math.round(row.left - table.left), width: Math.round(row.width - table.width), height: row.height },
          level: Math.round(col.left + strip(${append('col')}).left) === Math.round(resize.left + strip(${corner}).left) && strip(${append('col')}).width === strip(${corner}).width,
        };
      })()`);
      assert.deepEqual(bars, { labels: ['Add column', 'Add row'], col: { dx: 0, top: 0, height: 0, width: 18 }, row: { dy: 0, left: 0, width: 0, height: 18 }, level: true });
      // Over a cell that is in neither the last column nor the last row: neither bar.
      await page.hover(...await page.evaluate(placeOf(cell('Layer'))));
      assert.ok(await until(async () => (await inEditor(page, `${append('col')} || ${append('row')} ? true : null`)) === null, 5000), 'a bar beside a first cell');

      // Clicked, each adds one, the caret in the new cell level with the click.
      const shape = `(t => t ? { rows: t.rows.length, cols: t.rows[0].cells.length, caret: (cell => cell ? [cell.parentElement.rowIndex, cell.cellIndex] : null)(getSelection().anchorNode?.parentElement?.closest('td, th')) } : null)(document.querySelector('.doc-text table'))`;
      await page.hover(...await page.evaluate(placeOf(cell('Which type fits'))));
      assert.ok(await page.waitFor(append('col'), 5000), 'no bar to add a column');
      const [cx] = await page.evaluate(placeOf(append('col')));
      const [, ry] = await page.evaluate(placeOf(cell('Which type fits')));
      await page.click(cx, ry);
      assert.ok(await until(async () => (await inEditor(page, shape))?.cols === 4, 5000), `no column added: ${JSON.stringify(await inEditor(page, shape))}`);
      assert.deepEqual(await inEditor(page, shape), { rows: 3, cols: 4, caret: [2, 3] });
      await page.hover(...await page.evaluate(placeOf(cell('Types'))));
      assert.ok(await page.waitFor(append('row'), 5000), 'no bar to add a row');
      const [, by] = await page.evaluate(placeOf(append('row')));
      const [tx] = await page.evaluate(placeOf(cell('Types')));
      await page.click(tx, by);
      assert.ok(await until(async () => (await inEditor(page, shape))?.rows === 4, 5000), `no row added: ${JSON.stringify(await inEditor(page, shape))}`);
      assert.deepEqual(await inEditor(page, shape), { rows: 4, cols: 4, caret: [3, 0] });
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });
});

describe(`${TYPE}: long links and refused comments`, { skip: skip() }, () => {
  const ctx = {};
  const LONG = `https://atlas.example.org/trip?legs=${'n12e7-'.repeat(900)}#day-four`;
  const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };

  /** Clicks `element` of the editor's frame at `dy` px from its top (its middle when null), once it holds still. */
  async function clickSteady(page, element, dy = null) {
    const where = () =>
      page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const el = (document => (${element}))(frame.contentDocument);
        el?.scrollIntoView({ block: 'nearest' });
        const rect = el?.getBoundingClientRect();
        if (!rect?.width) return null;
        const x = rect.x + rect.width / 2, y = rect.y + (${dy} ?? rect.height / 2);
        const hit = frame.contentDocument.elementFromPoint(x, y);
        if (!hit || !(hit === el || el.contains(hit))) return null;
        const outer = frame.getBoundingClientRect();
        return [outer.x + x, outer.y + y];
      })()`);
    let last = null;
    let at = null;
    assert.ok(await until(async () => {
      [last, at] = [at, await where()];
      return at && last && at[0] === last[0] && at[1] === last[1];
    }, 10000), `nothing steady to click: ${element}`);
    await page.click(...at);
  }

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-links-state'), 'state'), HOME: tmpDir('docs-links-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    ctx.root = path.join(tmpDir('docs-links-root'), 'route');
    const source = path.join(tmpDir('docs-links-src'), 'route.md');
    fs.writeFileSync(source, '# Route\n\nwhole route\n\nThe ferry leaves at nine.\n');
    const created = await ctx.cli.json(['create', ctx.root, '--markdown', source, '--name', 'Route']);
    ctx.tab = created.lids.f;
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('keeps the full address of a long web link from the link box to disk and the exports', { ...T, skip: chromeSkip() }, async () => {
    assert.ok(Buffer.byteLength(LONG) > 5000);
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('whole route'), ignore: [/\/favicon\.ico$/] });
      const words = "[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'whole route')";
      await clickSteady(page, words);
      await page.press('Home');
      await page.press('End', { shift: true });
      assert.ok(await page.waitFor(`getSelection().toString() === 'whole route'`, 3000), 'the words are not selected');
      // The editor takes the selection from the page a moment after the keys.
      await new Promise(resolve => setTimeout(resolve, 300));
      await page.press('k', mod);
      const field = `document.querySelector('input[aria-label="Link URL"]')`;
      assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Link text"]')?.value === 'whole route'`, 5000), 'Mod-k opened no link box on the words');
      await clickSteady(page, field);
      assert.ok(await page.waitFor(`document.activeElement === ${field}`, 3000), 'the address field has no focus');

      await page.cdp('Input.insertText', { text: `https://atlas.example.org/trip?legs=${'x'.repeat(8200)}` });
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="link-url-problem"]')?.textContent === 'Web addresses can be at most 8,192 bytes long'`, 5000), 'no limit named for a web address over 8,192 bytes');

      await page.evaluateAll(`document.activeElement?.select?.()`);
      await page.cdp('Input.insertText', { text: LONG });
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.querySelector('.doc-text a')?.getAttribute('href') === ${JSON.stringify(LONG)} && document.querySelector('.doc-text a').textContent === 'whole route'`, 5000), 'the link was not set whole on the words');

      const exported = async format => (await ctx.cli.run(['export', ctx.root, '--tab', ctx.tab, '--format', format, '--out', path.join(tmpDir(`docs-links-${format}`), `route.${format === 'markdown' ? 'md' : format}`)])).json;
      let markdown = '';
      assert.ok(await until(async () => {
        const out = await exported('markdown');
        markdown = out?.out ? fs.readFileSync(out.out, 'utf8') : '';
        return markdown.includes(`[whole route](${LONG})`);
      }, 15000), `the markdown export lacks the whole address: ${markdown.slice(0, 200)}`);
      const html = fs.readFileSync((await exported('html')).out, 'utf8');
      assert.ok(html.includes(`href="${LONG}"`), 'the print page lacks the whole address');
      assert.ok(html.includes('#day-four"'), 'the print page lost the fragment');

      await clickInEditor(page, `document.querySelector('.doc-text a')`);
      const card = `document.querySelector('[aria-label="Open link"]')`;
      assert.ok(await page.waitFor(card, 5000), 'no link card');
      const shown = (await page.evaluateAll(`${card} && ${card}.closest('[role="dialog"], [data-link-card], div')?.parentElement?.innerText`)).find(Boolean) ?? '';
      assert.match(shown, /atlas\.example\.org.*…day-four/s, `the card shows a short address: ${shown.slice(0, 120)}`);
      await page.evaluateAll(`window.__opened = []; window.open = (href) => { window.__opened.push(href); return null; }`);
      await clickInEditor(page, card);
      assert.ok(await page.waitFor(`window.__opened?.[0] === ${JSON.stringify(LONG)}`, 5000), 'Open link did not open the whole address');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('draws a written link to javascript: as words, and a web link as a link', { ...T, skip: chromeSkip() }, async () => {
    const root = path.join(tmpDir('docs-unsafe-link'), 'links');
    const source = path.join(tmpDir('docs-unsafe-link-src'), 'links.md');
    fs.writeFileSync(source, '# Links\n\nAn opening line.\n');
    const born = await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Links']);
    // An agent's update keeps the address it was given in the doc; the page must not make it a link.
    await ctx.cli.json(['update', root, JSON.stringify({ tab: born.lids.f, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: 'See [the bad one](javascript:window.__ran=1) and [the good one](https://example.com/a).' } }] })]);
    assert.match((await ctx.cli.run(['read', root, born.lids.f, '--markdown'])).stdout, /javascript:/, 'the stored doc lost the address, so this test shows nothing');
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('the good one'), ignore: [/\/favicon\.ico$/] });
      const links = `[...document.querySelectorAll('.doc-text a')].map(a => [a.textContent, a.getAttribute('href')])`;
      assert.ok(await page.waitFor(`${links}.length === 2`, 10000), 'the two links are not drawn');
      const drawn = (await page.evaluateAll(`${links}.length === 2 ? ${links} : null`)).find(Boolean);
      assert.deepEqual(drawn, [['the bad one', null], ['the good one', 'https://example.com/a']]);
      assert.deepEqual((await page.evaluateAll(`document.querySelectorAll('a[href^="javascript" i]').length`)).filter(n => n !== 0), []);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('copies a refused comment draft, and the same text goes through when sent again', { ...T, skip: chromeSkip() }, async () => {
    const added = await ctx.cli.run(['comment-add', ctx.root, 'Is nine still right?', '--on', 'ferry']);
    assert.equal(added.code, 0, added.stderr);
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The ferry leaves'), ignore: [/\/favicon\.ico$/, /^HTTP 404: .*\/_api\/comments\/reply$/] });
      await clickSteady(page, `document.querySelector('[data-comment-card]')`, 12);
      const box = `document.querySelector('[data-comment-card] [data-comment-composer] textarea')`;
      assert.ok(await page.waitFor(box, 5000), 'no reply box');
      await clickSteady(page, box);
      assert.ok(await page.waitFor(`document.activeElement === ${box}`, 3000), 'the reply box has no focus');
      // One reply goes out naming a thread the server has no record of: it answers 404, a refusal, not a lost connection.
      await page.evaluateAll(`(() => {
        if (window.__refuseNext) return;
        const send = window.fetch;
        window.__refuseNext = true;
        window.fetch = function (input, init) {
          const where = typeof input === 'string' ? input : input?.url ?? String(input);
          if (window.__refuseNext && where.includes('_api/comments/reply') && typeof init?.body === 'string') {
            window.__refuseNext = false;
            init = { ...init, body: JSON.stringify({ ...JSON.parse(init.body), threadId: 'no-such-thread' }) };
            return send.call(this, input, init).then(answer => ((window.__refusedWith = answer.status), answer));
          }
          return send.call(this, input, init);
        };
      })()`);
      const draft = `Moved to ten: the harbour posted a new timetable. ${'Bring the printed tickets, the app ones failed last week. '.repeat(4)}Check again on Friday.`;
      await page.cdp('Input.insertText', { text: draft });
      await page.press('Enter');
      const note = `document.querySelector('[data-testid="refused-draft"]')`;
      assert.ok(await page.waitFor(`${note}?.innerText.includes('The reply could not be saved')`, 8000), 'no note for the refused reply');
      assert.deepEqual((await page.evaluateAll('window.__refusedWith')).filter(Boolean), [404]);
      assert.ok(await page.waitFor(`${note}.innerText.includes('deleted')`, 1000), 'the note gives no advice for a missing thread');
      assert.ok(await page.waitFor(`${box}?.value === ${JSON.stringify(draft)}`, 1000), 'the reply box lost the draft');

      await page.cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      const copyDraft = `[...document.querySelectorAll('[data-testid="refused-draft"] button')].find(b => b.textContent.trim() === 'Copy draft')`;
      await clickSteady(page, copyDraft);
      assert.ok(await page.waitFor(`${note}?.dataset.copy === 'copied' && ${note}.innerText.includes('Copied the whole draft')`, 5000), 'Copy draft did not say it copied');
      const held = (await page.evaluateAll(`${note} ? navigator.clipboard.readText() : null`)).find(text => typeof text === 'string');
      assert.equal(held, draft);

      // Where the page has no clipboard, the whole draft is shown, selected, to copy by hand.
      await page.evaluateAll(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })`);
      await clickSteady(page, copyDraft);
      const manual = `${note}?.querySelector('textarea')`;
      assert.ok(await page.waitFor(`${note}?.dataset.copy === 'manual' && ${manual}?.value === ${JSON.stringify(draft)}`, 5000), 'the draft is not shown to copy by hand');
      assert.ok(await page.waitFor(`${manual}.selectionEnd - ${manual}.selectionStart === ${draft.length}`, 2000), 'the shown draft is not selected');

      await clickSteady(page, box);
      await page.press('Enter');
      assert.ok(await until(async () => {
        const { threads } = await ctx.cli.json(['comments', ctx.root, '--json']);
        return threads.some(thread => thread.messages.some(message => message.text === draft));
      }, 10000), 'the same text was not saved when sent again');
      assert.ok(await page.waitFor(`!${box}?.value`, 5000), 'the reply box kept the sent text');
      await clickInEditor(page, `document.querySelector('[data-testid="refused-draft"] button[aria-label="Close"]')`);
      assert.ok(await page.waitFor(`!${note}`, 3000), 'the note did not close');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });
});

describe(`${TYPE} in Chrome: Ask Agent as a comment on an agent chip`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  const AGENT_CHIP = `.doc-text [data-mention="agent"]`;
  const PROMPT = `document.querySelector('[data-testid="ask-prompt"] input')`;
  const firstOption = `document.querySelector('[role="listbox"] [role="option"]')?.textContent`;
  const chips = async page => Math.max(0, ...(await page.evaluateAll(`document.querySelectorAll('${AGENT_CHIP}').length`)));

  async function make(name, markdown) {
    const root = path.join(tmpDir(`docs-ask-${name}`), name);
    const source = path.join(tmpDir(`docs-ask-${name}-src`), `${name}.md`);
    fs.writeFileSync(source, markdown);
    const created = await ctx.cli.json(['create', root, '--markdown', source, '--name', name]);
    return { root, tab: created.lids.f };
  }

  async function opened(root, ready) {
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    const page = await browser.load(url, { ready: textIn(ready), ignore: [/\/favicon\.ico$/, /^HTTP 400: .*\/_api\/comments\/create$/] });
    return { browser, page };
  }

  /** Puts the caret at the end of the paragraph starting with `line` and types ` @` until the menu offers Ask Agent. */
  async function atMenu(page, line, offered = true) {
    await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith(${JSON.stringify(line)}))`);
    await page.press('End');
    for (let tries = 0; tries < 15; tries++) {
      await page.type(' @');
      const shown = await page.waitFor(`${firstOption}`, 2000);
      if (shown && (!offered || (await page.waitFor(`${firstOption}?.startsWith('Ask Agent')`, 500)))) return;
      await page.press('Backspace');
      await page.press('Backspace');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.fail(offered ? 'the @ menu never offered Ask Agent first' : 'the @ menu did not open');
  }

  async function prompt(page, line) {
    await atMenu(page, line);
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.activeElement === ${PROMPT}`, 5000), 'Ask Agent opened no prompt');
  }

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-ask-state'), 'state'), HOME: tmpDir('docs-ask-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    Object.assign(ctx, await make('harbour', '# Harbour\n\nThe ferry leaves at nine.\n\nTickets are sold on board.\n\nBikes ride free.\n'));
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('puts Ask Agent first in the @ menu while an agent waits; Enter puts the agent chip in and wait gets an @agent thread on it', T, async () => {
    const w = await startWait(ctx, ctx.root, 60);
    const { browser, page } = await opened(ctx.root, 'The ferry leaves');
    try {
      await prompt(page, 'The ferry');
      await page.cdp('Input.insertText', { text: 'Say when the last ferry leaves' });
      await page.press('Enter');
      const got = await w.done;
      assert.equal(got.code, 0, got.stderr);
      assert.match(got.stdout, /"where":"@Agent"/);
      assert.match(got.stdout, /"text":"@Agent Say when the last ferry leaves"/);
      assert.ok(await page.waitFor(`document.querySelector('${AGENT_CHIP}')?.closest('p')?.textContent.startsWith('The ferry leaves at nine.')`, 5000), 'no agent chip in the line');
      assert.ok(await page.waitFor(`!${PROMPT}`, 3000), 'the prompt stayed open');

      const { threads } = await ctx.cli.json(['comments', ctx.root, '--json']);
      assert.equal(threads.length, 1);
      const [thread] = threads;
      assert.equal(thread.where, '@Agent');
      assert.equal(thread.detail, 'On “@Agent” in: The ferry leaves at nine. @Agent');
      const view = await ctx.cli.run(['read', ctx.root, ctx.tab, '--parent', thread.location.block]);
      const chip = /<mention id='([^']+)' principal='agent'/.exec(view.stdout)?.[1];
      assert.ok(chip, `no agent chip in the block: ${view.stdout}`);
      const stored = JSON.parse(fs.readFileSync(path.join(ctx.root, 'comments.json'), 'utf8'));
      const anchor = JSON.parse((stored.threads ?? stored).find(t => t.id === thread.id).anchor);
      assert.deepEqual(anchor.range, [chip, chip]);

      // What an app shows (wake.request.parts): the words typed, first in what the agent reads, and the chip's line.
      const takenDir = path.join(ctx.root, '_agent', 'taken');
      const sent = fs
        .readdirSync(takenDir)
        .map(name => JSON.parse(fs.readFileSync(path.join(takenDir, name), 'utf8')))
        .find(request => request.context?.comment?.id === thread.id);
      assert.ok(sent, 'no request in _agent/taken');
      assert.equal(sent.userText, 'Say when the last ferry leaves');
      assert.ok(sent.text.startsWith('Say when the last ferry leaves\n\n(The person wrote this in the comment thread on "@Agent"'), sent.text);
      assert.deepEqual(sent.selectionSnapshot, {
        kind: 'line',
        label: 'The ferry leaves at nine.',
        count: 1,
        items: [{ id: thread.location.block, kind: 'block' }],
        text: 'The ferry leaves at nine.',
      });
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('an Ask whose @agent comment is over 4096 UTF-8 bytes is refused as a comment is: the draft stays, no chip, no thread', T, async () => {
    const w = await startWait(ctx, ctx.root, 60);
    const { browser, page } = await opened(ctx.root, 'Bikes ride free');
    try {
      const before = await chips(page);
      const threads = (await ctx.cli.json(['comments', ctx.root, '--json'])).threads.length;
      await prompt(page, 'Bikes');
      // "@Agent " and 1,364 CJK characters are 4,099 bytes, though far under 4000 characters.
      const wide = '蓝'.repeat(1364);
      await page.cdp('Input.insertText', { text: wide });
      await page.press('Enter');
      assert.ok(await page.waitFor("document.body.innerText.includes('That comment is too long.')", 10000), 'the page does not say the comment is too long');
      assert.equal((await page.evaluateAll(`${PROMPT}?.value`)).find(Boolean), wide, 'the draft stays in the prompt');
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.equal(await chips(page), before, 'no agent chip went in');
      assert.equal((await ctx.cli.json(['comments', ctx.root, '--json'])).threads.length, threads, 'no thread was saved');
      await page.press('Escape');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      w.child.kill();
      await w.exited;
    }
  });

  it('Escape closes the prompt and leaves no chip and no thread', T, async () => {
    const w = await startWait(ctx, ctx.root, 60);
    const { browser, page } = await opened(ctx.root, 'Tickets are sold');
    try {
      const before = await chips(page);
      await prompt(page, 'Tickets');
      await page.cdp('Input.insertText', { text: 'Add the prices' });
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${PROMPT}`, 3000), 'Escape left the prompt open');
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.equal(await chips(page), before);
      assert.equal((await page.evaluateAll(`[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith('Tickets'))?.textContent`)).find(Boolean), 'Tickets are sold on board. ');
      assert.equal((await ctx.cli.json(['comments', ctx.root, '--json'])).threads.length, 1);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      w.child.kill();
      await w.exited;
    }
  });

  it('a refused ask takes its chip out again and keeps the words in the prompt', T, async () => {
    const w = await startWait(ctx, ctx.root, 60);
    const { browser, page } = await opened(ctx.root, 'Tickets are sold');
    try {
      const before = await chips(page);
      // The comment goes out without an anchor: the server answers 400, a refusal, not a lost connection.
      await page.evaluateAll(`(() => {
        if (window.__refuseCreate !== undefined) return;
        const send = window.fetch;
        window.__refuseCreate = true;
        window.fetch = function (input, init) {
          const where = typeof input === 'string' ? input : input?.url ?? String(input);
          if (window.__refuseCreate && where.includes('_api/comments/create') && typeof init?.body === 'string') {
            window.__refuseCreate = false;
            const body = JSON.parse(init.body);
            init = { ...init, body: JSON.stringify({ ...body, input: { ...body.input, anchor: 42 } }) };
            return send.call(this, input, init).then(answer => ((window.__refusedWith = answer.status), answer));
          }
          return send.call(this, input, init);
        };
      })()`);
      await prompt(page, 'Tickets');
      await page.cdp('Input.insertText', { text: 'Add the prices' });
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="refused-draft"]')?.innerText.includes('The comment could not be saved')`, 8000), 'no note for the refused ask');
      assert.deepEqual((await page.evaluateAll('window.__refusedWith')).filter(Boolean), [400]);
      assert.ok(await page.waitFor(`document.querySelectorAll('${AGENT_CHIP}').length === ${before}`, 5000), 'the chip stayed in the text');
      assert.ok(await page.waitFor(`${PROMPT}?.value === 'Add the prices'`, 2000), 'the prompt lost the words');
      await page.press('Escape');
      assert.equal((await ctx.cli.json(['comments', ctx.root, '--json'])).threads.length, 1);
      const outline = (await ctx.cli.run(['read', ctx.root, ctx.tab])).stdout;
      assert.equal(outline.match(/<mention user='agent'/g)?.length ?? 0, before, outline);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      w.child.kill();
      await w.exited;
    }
  });

  // #109: the reply box checked "Send to agent" on a follow-up, but the Shell never received a send.
  it('sends a checked follow-up in an agent thread without a typed mention', T, async () => {
    const { root } = await make('follow-up', '# Crossing\n\nTickets are sold on board.\n');
    const { created: id } = await ctx.cli.json(['comment-add', root, 'Tickets cover one crossing.', '--on', 'Tickets']);
    const waiter = await startWait(ctx, root, 30);
    const { browser, page } = await opened(root, 'Tickets are sold');
    try {
      const card = `document.querySelector('[data-comment-card="${id}"]')`;
      await clickInEditor(page, `${card}?.querySelector('[data-comment-message]')`);
      const field = `${card}?.querySelector('textarea')`;
      await clickInEditor(page, field);
      const words = 'Does the return trip need another ticket?';
      await page.cdp('Input.insertText', { text: words });
      assert.ok(await page.waitFor(`${card}?.querySelector('[data-send-to-agent] input:checked:enabled')`, 10000), 'the follow-up should start checked');
      await page.press('Enter');
      assert.ok(await page.waitFor(`${field} && !${field}.value`), 'the reply was not saved');
      const [thread] = (await ctx.cli.json(['comments', root, '--json'])).threads;
      assert.deepEqual(thread.messages.at(-1).to, ['agent']);
      assert.equal((await waiter.done).code, 0, 'the listening session did not receive the reply');
      const taken = path.join(root, '_agent', 'taken');
      const requests = fs.readdirSync(taken).map(name => JSON.parse(fs.readFileSync(path.join(taken, name), 'utf8')));
      assert.deepEqual(requests.map(request => [request.context?.comment?.id, request.userText]), [[id, words]]);
    } finally {
      await browser.close();
      waiter.child.kill();
      await waiter.exited;
    }
  });

  it('an ask made while the server cannot be reached is kept to send later, with its chip in the text', T, async () => {
    const { root } = await make('offline', '# Bikes\n\nBikes ride free.\n');
    let w = await startWait(ctx, root, 60);
    const { browser, page } = await opened(root, 'Bikes ride free');
    const sentRequests = () => fs.readdirSync(path.join(root, '_agent/taken'))
      .map(file => JSON.parse(fs.readFileSync(path.join(root, '_agent/taken', file), 'utf8')));
    try {
      const before = await chips(page);
      await page.evaluateAll(`(() => {
        if (window.__offline !== undefined) return;
        const send = window.fetch;
        window.__offline = true;
        window.fetch = function (input, init) {
          const where = typeof input === 'string' ? input : input?.url ?? String(input);
          if (window.__offline && (where.includes('_api/comments/create') || where.includes('_api/comments/reply'))) return Promise.reject(new TypeError('Failed to fetch'));
          return send.call(this, input, init);
        };
      })()`);
      await prompt(page, 'Bikes');
      await page.cdp('Input.insertText', { text: 'Say where bikes go' });
      await page.press('Enter');
      assert.ok(await page.waitFor(`(document.body?.innerText || '').includes('Couldn’t reach the server')`, 15000), 'no word that the ask was kept');
      assert.ok(await page.waitFor(`!${PROMPT}`, 3000), 'the prompt stayed open');
      assert.equal(await chips(page), before + 1);
      assert.ok(await page.waitFor(`[...document.querySelectorAll('${AGENT_CHIP}')].some(chip => chip.closest('p')?.textContent.startsWith('Bikes ride free.'))`, 2000), 'the chip is not in the line');
      assert.equal((await ctx.cli.json(['comments', root, '--json'])).threads.length, 0);
      await page.evaluateAll(`window.__offline = false; window.dispatchEvent(new Event('online'))`);
      assert.equal((await w.done).code, 0);
      const [thread] = (await ctx.cli.json(['comments', root, '--json'])).threads;
      const sent = sentRequests().find(request => request.context?.comment?.id === thread.id);
      assert.equal(sent?.userText, 'Say where bikes go');
      assert.deepEqual(sent.selectionSnapshot, {
        kind: 'line', label: 'Bikes ride free.', count: 1,
        items: [{ id: thread.location.block, kind: 'block' }], text: 'Bikes ride free.',
      });

      w = await startWait(ctx, root, 60);
      const card = `document.querySelector('[data-comment-card="${thread.id}"]')`;
      await clickInEditor(page, card);
      const box = `${card}.querySelector('[data-comment-composer] textarea')`;
      assert.ok(await page.waitFor(box));
      await clickInEditor(page, box);
      await page.evaluateAll('window.__offline = true');
      const reply = '@Agent Is there a bike rack?';
      await page.cdp('Input.insertText', { text: reply });
      // The second waiter's heartbeat reaches the editor asynchronously. Send once it recognizes the mention.
      assert.ok(await page.waitFor(`${card}?.querySelector('[data-send-to-agent] input:checked:disabled')`, 10000), 'the reply did not recognize the waiting agent');
      await page.press('Enter');
      assert.ok(await page.waitFor(`${card} && !${box}?.value`));
      assert.equal((await ctx.cli.json(['comments', root, '--json'])).threads[0].messages.length, 1);
      await page.evaluateAll(`window.__offline = false; window.dispatchEvent(new Event('online'))`);
      assert.equal((await w.done).code, 0);
      const resent = sentRequests().find(request => request.context?.comment?.messages.at(-1)?.text === reply);
      assert.equal(resent?.userText, reply);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      w.child.kill();
      await w.exited;
    }
  });

  it('offers no Ask Agent without an agent waiting, then shows it without a reload once an agent starts waiting', T, async () => {
    const quiet = await make('quiet', '# Quiet\n\nNobody is listening here.\n');
    const { browser, page } = await opened(quiet.root, 'Nobody is listening');
    let w;
    try {
      await new Promise(resolve => setTimeout(resolve, 2000));
      await atMenu(page, 'Nobody', false);
      const shown = (await page.evaluateAll(`[...document.querySelectorAll('[role="listbox"] [role="option"]')].map(option => option.textContent)`)).find(list => list.length) ?? [];
      assert.ok(shown.includes('Agent'), `no plain Agent mention: ${shown}`);
      assert.ok(!shown.some(label => label.startsWith('Ask Agent')), `Ask Agent offered with no agent: ${shown}`);
      assert.ok(!(await page.waitFor(`document.querySelector('[data-testid="ask-dock"]')`, 500)));
      await page.press('Escape');
      await page.press('Backspace');
      await page.press('Backspace');

      w = await startWait(ctx, quiet.root, 60);
      await atMenu(page, 'Nobody', true);
      await page.press('Escape');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      if (w) {
        w.child.kill();
        await w.exited;
      }
    }
  });

  it('an empty doc docks a prompt with ways to start; a suggestion fills it and Enter sends it on a chip under the title', T, async () => {
    const empty = await make('blank', '# Timetable\n');
    const w = await startWait(ctx, empty.root, 60);
    const { browser, page } = await opened(empty.root, 'Timetable');
    try {
      const dock = `document.querySelector('[data-testid="ask-dock"]')`;
      assert.ok(await page.waitFor(dock, 10000), 'no prompt under the empty doc');
      await clickInEditor(page, `[...document.querySelectorAll('[data-testid="ask-dock"] button')].find(b => b.textContent.trim() === 'Write a first draft')`);
      const field = `${dock}?.querySelector('input')`;
      assert.ok(await page.waitFor(`${field}?.value === 'Write a first draft of a doc about ' && document.activeElement === ${field}`, 3000), 'the suggestion did not fill the prompt');
      await page.cdp('Input.insertText', { text: 'the winter timetable' });
      await page.press('Enter');
      const got = await w.done;
      assert.equal(got.code, 0, got.stderr);
      assert.match(got.stdout, /"text":"@Agent Write a first draft of a doc about the winter timetable"/);
      assert.ok(await page.waitFor(`!${dock}`, 5000), 'the empty-doc prompt stayed');
      const outline = (await ctx.cli.run(['read', empty.root, empty.tab])).stdout;
      assert.match(outline, /heading='1'>Timetable<\/paragraph>\n<paragraph id='[^']+' h='[^']+'><mention user='agent' label='Agent'\/><\/paragraph>/);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('the selection toolbar has no Edit with Agent while an agent waits', T, async () => {
    const w = await startWait(ctx, ctx.root, 60);
    const { browser, page } = await opened(ctx.root, 'Tickets are sold');
    try {
      // The page hears that an agent listens within its next status check (every 3 s).
      await new Promise(resolve => setTimeout(resolve, 4000));
      await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith('Tickets'))`);
      await page.press('Home');
      await page.press('End', { shift: true });
      assert.ok(await page.waitFor(`document.querySelector('[role="toolbar"][aria-label="Formatting"]') && ${buttonNamed('Comment')}`, 5000), 'no selection toolbar');
      await new Promise(resolve => setTimeout(resolve, 1000));
      const names = (await page.evaluateAll(`[...(document.querySelector('[role="toolbar"][aria-label="Formatting"]')?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('aria-label') || b.textContent.trim())`)).find(list => list.length) ?? [];
      assert.ok(names.includes('Comment'), `toolbar: ${names}`);
      assert.ok(!names.includes('Edit with Agent'), `toolbar: ${names}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      w.child.kill();
      await w.exited;
    }
  });

  it('Ask Agent at the end of the foot toolbar shows while an agent waits and opens the same prompt at the caret', T, async () => {
    const foot = await make('foot', '# Foot\n\nThe pier opens at dawn.\n\nBoats leave hourly.\n');
    const { browser, page } = await opened(foot.root, 'The pier opens');
    const ASK = `document.querySelector('[data-doc-foot] [data-testid="doc-foot-ask"]')`;
    let w;
    try {
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert.ok(!(await page.waitFor(ASK, 500)), 'Ask Agent showed with no agent waiting');
      w = await startWait(ctx, foot.root, 60);
      assert.ok(await page.waitFor(`${ASK}?.textContent === 'Ask Agent'`, 10000), 'Ask Agent did not show once an agent waited');
      await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith('Boats leave'))`);
      await page.press('End');
      await clickInEditor(page, ASK);
      assert.ok(await page.waitFor(`document.activeElement === ${PROMPT} && ${ASK}?.getAttribute('aria-pressed') === 'true'`, 5000), 'Ask Agent opened no prompt');
      await page.cdp('Input.insertText', { text: 'Say when the last boat leaves' });
      await page.press('Enter');
      const got = await w.done;
      assert.equal(got.code, 0, got.stderr);
      assert.match(got.stdout, /"text":"@Agent Say when the last boat leaves"/);
      assert.ok(await page.waitFor(`document.querySelector('${AGENT_CHIP}')?.closest('p')?.textContent.startsWith('Boats leave hourly.')`, 5000), 'the agent chip is not at the end of the line');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
      if (w) {
        w.child.kill();
        await w.exited;
      }
    }
  });
});

describe(`${TYPE} in Chrome: unread comments, comments involving you, links to a selection`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  const card = id => `document.querySelector('[data-comment-card="${id}"]')`;
  const threadOn = async words => (await ctx.cli.json(['comments', ctx.root, '--json'])).threads.find(thread => thread.where?.includes(words));
  const readClipboard = async page => (await page.evaluateAll(`document.querySelector('.doc-text') ? navigator.clipboard.readText() : null`)).find(text => typeof text === 'string');
  /** Selects `words` of the paragraph starting with `start` (a caret before them when `caret`), as a mouse would. */
  const select = (page, start, words, caret = false) =>
    page.evaluateAll(`(() => {
      const p = [...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith(${JSON.stringify(start)}));
      if (!p) return null;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf(${JSON.stringify(words)});
        if (at < 0) continue;
        p.closest('[contenteditable]')?.focus();
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, ${caret} ? at : at + ${words.length});
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return true;
      }
      return null;
    })()`);

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-unread-state'), 'state'), HOME: tmpDir('docs-unread-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    ctx.root = path.join(tmpDir('docs-unread-root'), 'trips');
    const source = path.join(tmpDir('docs-unread-src'), 'trips.md');
    fs.writeFileSync(source, '# Trips\n\nThe ferry leaves at nine.\n\nThe bus leaves at ten.\n\nThe train leaves at noon.\n');
    const created = await ctx.cli.json(['create', ctx.root, '--markdown', source, '--name', 'Trips']);
    ctx.tab = created.lids.f;
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('marks what the agent writes after the page opened as unread, until it is opened or seen; lists what involves the viewer', T, async () => {
    assert.equal((await ctx.cli.run(['comment-add', ctx.root, 'Is nine still right?', '--on', 'ferry'])).code, 0);
    const ferry = await threadOn('ferry');
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      let page = await browser.load(url, { ready: textIn('The ferry leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(card(ferry.id), 10000), 'no card for the first thread');
      assert.ok(!(await page.evaluateAll('document.querySelector("[data-unread]")')).some(Boolean), 'a thread there before the first opening is unread');

      // A reply, then a new thread naming the viewer, from the agent while the page is open.
      assert.equal((await ctx.cli.run(['comment-reply', ctx.root, ferry.id, 'The timetable says ten now.'])).code, 0);
      assert.ok(await page.waitFor(`${card(ferry.id)}?.matches('[data-unread]') && ${card(ferry.id)}.getAttribute('aria-label').endsWith('Has an unread reply.')`, 10000), 'the reply is not marked unread');
      assert.equal((await ctx.cli.run(['comment-add', ctx.root, 'Can you book this, @E2E?', '--on', 'bus'])).code, 0);
      const bus = await threadOn('bus');
      assert.ok(await page.waitFor(`${card(bus.id)}?.matches('[data-unread]') && ${card(bus.id)}.getAttribute('aria-label').endsWith('Unread.')`, 10000), 'the new thread is not marked unread');

      // Opening a card reads it; one only seen keeps its dot while the page is open.
      await clickInEditor(page, `${card(bus.id)}.querySelector('p, [data-message], div')`);
      assert.ok(await page.waitFor(`${card(bus.id)}?.matches('[data-open]:not([data-unread])')`, 5000), 'opening the thread did not read it');
      assert.ok(await page.waitFor(`${card(ferry.id)}?.matches('[data-unread]')`, 1000), 'the thread only seen lost its dot');

      // The list: "Involving you" holds the thread naming the viewer; each filter says when it is empty.
      await clickOn(page, COMMENTS_BUTTON);
      const list = `document.querySelector('aside[aria-label="Comments"]')`;
      const filterItem = text => `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(text)})`;
      assert.ok(await page.waitFor(`${list} && ${buttonNamed('Filter comments')}`, 5000), 'no Filter menu');
      await clickInEditor(page, buttonNamed('Filter comments'));
      assert.ok(await page.waitFor(filterItem('Involving you'), 5000), 'no Involving you filter');
      await clickInEditor(page, filterItem('Involving you'));
      assert.ok(await page.waitFor(`${list}.querySelectorAll('[data-comment-card]').length === 1 && ${list}.querySelector('[data-comment-card="${bus.id}"]')`, 5000), 'Involving you does not show just the thread naming the viewer');
      assert.ok(await page.waitFor(`${buttonNamed('Filter comments')}.getAttribute('aria-pressed') === 'true'`, 5000), 'a filter other than Open does not mark the Filter button');
      await clickInEditor(page, buttonNamed('Filter comments'));
      assert.ok(await page.waitFor(filterItem('Resolved'), 5000), 'no Resolved filter');
      await clickInEditor(page, filterItem('Resolved'));
      assert.ok(await page.waitFor(`${list}.innerText.includes('No resolved comments')`, 5000), 'no empty note for Resolved');
      assert.deepEqual(page.problems, []);
      await page.close();

      // Opened again: what was read or seen is no longer news.
      page = await browser.load(url, { ready: textIn('The ferry leaves'), settle: 1500, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(`${card(ferry.id)} || document.querySelector('aside[aria-label="Comments"]')`, 10000));
      assert.ok(!(await page.evaluateAll('document.querySelector("[data-unread]")')).some(Boolean), 'a thread read or seen is unread again');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('copies a link to the selected words or the paragraph, and the link washes the words when opened', T, async () => {
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The train leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      await page.cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      assert.ok(await until(() => select(page, 'The bus', 'leaves at ten'), 5000), 'could not select the words');
      assert.ok(await page.waitFor(buttonNamed('Copy link to selection'), 5000), 'no Copy link to selection on the selection toolbar');
      await clickInEditor(page, buttonNamed('Copy link to selection'));
      assert.ok(await page.waitFor(textIn('Link copied'), 5000), 'the link was not copied');
      const words = await readClipboard(page);
      assert.match(words, new RegExp(`#${ctx.tab}\\.[A-Za-z0-9]+\\.\\d+~[A-Za-z0-9]+\\.\\d+-[A-Za-z0-9]+\\.\\d+$`), words);

      // With only a caret, the key copies a link to its paragraph.
      assert.ok(await until(() => select(page, 'The train', 'noon', true), 5000), 'could not put the caret in');
      await new Promise(resolve => setTimeout(resolve, 300));
      const mods = 1 | (process.platform === 'darwin' ? 4 : 2);
      for (const type of ['rawKeyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type, key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, modifiers: mods });
      assert.ok(await until(async () => { const text = await readClipboard(page); return text !== words && text; }, 5000), 'the key copied nothing new');
      const paragraph = await readClipboard(page);
      assert.match(paragraph, new RegExp(`#${ctx.tab}\\.[A-Za-z0-9]+\\.\\d+$`), paragraph);
      assert.deepEqual(page.problems, []);
      await page.close();

      // The link to the words: the page opens on them, washed for a moment.
      const linked = await browser.load(words, { ready: textIn('The train leaves'), ignore: [/\/favicon\.ico$/] });
      assert.ok(await linked.waitFor(`[...document.querySelectorAll('.doc-place-wash')].map(e => e.textContent).join('') === 'leaves at ten' && document.querySelector('.doc-place-block')?.textContent.startsWith('The bus')`, 10000), 'the linked words were not washed');
      assert.ok(await linked.waitFor(`!document.querySelector('.doc-place-wash')`, 5000), 'the wash did not fade');
      assert.deepEqual(linked.problems, []);
    } finally {
      await browser.close();
    }
  });
});

describe(`${TYPE} in Chrome: the oldest version, copies of versions, a page reloaded before its edits were saved`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  const insert = (tab, markdown) => ({ tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown } }] });
  const pageSays = words => `document.body?.innerText.includes(${JSON.stringify(words)})`;

  /** A doc made blank by `open`, then written twice by the agent. */
  async function blankThenWritten(name) {
    const root = path.join(tmpDir(`docs-v-${name}`), name);
    fs.mkdirSync(root, { recursive: true });
    const { url } = await ctx.cli.json(['open', root, '--type', TYPE, '--json']);
    const [file] = (await ctx.cli.json(['read', root])).files;
    await ctx.cli.json(['update', root, JSON.stringify(insert(file.id, 'First words from the agent.'))]);
    await ctx.cli.json(['update', root, JSON.stringify(insert(file.id, 'Second words from the agent.'))]);
    return { root, url, tab: file.id };
  }

  async function opened(url, ready) {
    const browser = await launch();
    const page = await browser.load(url, { ready: textIn(ready), ignore: [/\/favicon\.ico$/] });
    return { browser, page };
  }

  /** Opens Version history and picks its oldest row. */
  async function pickOldest(page) {
    await clickOn(page, buttonNamed('Version history'));
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-testid="history-version"]').length === 2`, 10000), 'the history does not list two versions');
    await clickInEditor(page, `[...document.querySelectorAll('[data-testid="history-version"] button[aria-pressed]')].at(-1)`);
    assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-preview"]')`, 5000), 'no version preview');
  }

  /** The More actions button of the version being shown. */
  const pickedMenu = `document.querySelector('[data-testid="history-version"]:has(> div > button[aria-pressed="true"]) [data-testid="history-row-menu"]')`;
  const menuItem = words => `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(words)})`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-v-state'), 'state'), HOME: tmpDir('docs-v-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('the oldest version of a tab that started blank shows its changes against the tab as first saved', T, async () => {
    const { url } = await blankThenWritten('blank');
    const { browser, page } = await opened(url, 'Second words');
    try {
      await pickOldest(page);
      const status = `document.querySelector('[data-testid="version-status"]')?.textContent ?? ''`;
      assert.ok(await page.waitFor(`(${status}).includes('Compared with the tab as first saved')`, 10000), `status: ${await page.evaluateAll(status)}`);
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-compare-menu"]')?.textContent.includes('vs first saved version')`, 3000), 'the compare menu does not say first saved');
      assert.ok(await page.waitFor(`/in this version/.test(document.querySelector('[data-testid="version-changes"]')?.textContent ?? '')`, 3000), 'no changes counted');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-preview"]')?.textContent.includes('First words from the agent.')`, 3000));
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('Escape in a past version\'s suggestions sheet closes only the sheet', T, async () => {
    const root = path.join(tmpDir('docs-v-suggested'), 'suggested');
    fs.mkdirSync(root, { recursive: true });
    const { url } = await ctx.cli.json(['open', root, '--type', TYPE, '--json']);
    const [file] = (await ctx.cli.json(['read', root])).files;
    await ctx.cli.json(['update', root, JSON.stringify({ ...insert(file.id, 'A suggested line.'), suggest: true })]);
    await ctx.cli.json(['update', root, JSON.stringify(insert(file.id, 'Plain words after it.'))]);
    const { browser, page } = await opened(url, 'Plain words after it.');
    try {
      // Too narrow for the cards beside the text: they open from a count button in a sheet.
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
      await pickOldest(page);
      const count = `document.querySelector('[data-testid="version-suggestions-count"]')`;
      assert.ok(await page.waitFor(`${count}?.textContent === '1 suggestion in this version'`, 10000), 'no count button for the version\'s suggestion');
      await clickInEditor(page, count);
      const sheet = `document.querySelector('[data-testid="version-suggestions-sheet"]')`;
      assert.ok(await page.waitFor(`${sheet}?.textContent.includes('A suggested line.')`, 5000), 'the sheet does not show the suggestion');
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${sheet}`, 5000), 'Escape did not close the sheet');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-preview"]')`, 1000), 'Escape also closed the version preview');
      await page.press('Escape');
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid="version-preview"]')`, 5000), 'a second Escape did not close the preview');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('a copy made while its version is still shown opens in a new tab and says so', T, async () => {
    const { root, url, tab } = await blankThenWritten('copied');
    const { browser, page } = await opened(url, 'Second words');
    try {
      await pickOldest(page);
      await clickInEditor(page, pickedMenu);
      await clickInEditor(page, menuItem('Make a copy'));
      assert.ok(await page.waitFor(pageSays('Copy opened in a new tab'), 10000), 'no word that the copy opened');
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid="version-preview"]')`, 5000), 'the preview stayed');
      const files = (await ctx.cli.json(['read', root])).files;
      assert.equal(files.length, 2);
      const copy = files.find(file => file.id !== tab);
      assert.match(copy.name, /\(version of /);
      assert.ok(await page.waitFor(`[...document.querySelectorAll('.doc-text p')].some(p => p.textContent === 'First words from the agent.') && ![...document.querySelectorAll('.doc-text p')].some(p => p.textContent.startsWith('Second'))`, 5000), 'the copy is not the open tab');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('a copy made after the person moved on to another version is only announced, with a way to open it', T, async () => {
    const { root, url, tab } = await blankThenWritten('moved-on');
    const { browser, page } = await opened(url, 'Second words');
    try {
      await pickOldest(page);
      // Copy the oldest version, then pick the newest before the copy is done.
      await clickInEditor(page, pickedMenu);
      assert.ok(await page.waitFor(menuItem('Make a copy'), 3000), 'no More actions menu');
      await page.evaluate(`(document => {
        (${menuItem('Make a copy')}).click();
        document.querySelector('[data-testid="history-version"] button[aria-pressed]').click();
      })(document.querySelector('iframe[name="open-artifacts-shell"]').contentDocument)`);
      assert.ok(await page.waitFor(pageSays('Copy created'), 10000), 'no word that the copy was made');
      assert.equal(await page.waitFor(pageSays('Copy opened in a new tab'), 500), false, 'the copy opened over the version picked since');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-preview"]')`, 3000), 'the preview of the version picked since closed');
      await clickInEditor(page, `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Open')`);
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid="version-preview"]')`, 5000), 'the preview stayed');
      assert.ok(await page.waitFor(`[...document.querySelectorAll('.doc-text p')].some(p => p.textContent === 'First words from the agent.') && ![...document.querySelectorAll('.doc-text p')].some(p => p.textContent.startsWith('Second'))`, 5000), 'the copy is not the open tab');
      const files = (await ctx.cli.json(['read', root])).files;
      assert.equal(files.length, 2);
      assert.ok(files.some(file => file.id !== tab && /\(version of /.test(file.name)));
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('the version list titles rows by their time, folds one author\'s run under a caret, and its Files list the doc\'s pictures', T, async () => {
    const { root, url, tab } = await blankThenWritten('folded');
    await ctx.cli.json(['update', root, JSON.stringify(insert(tab, 'Third words from the agent.'))]);
    const { browser, page } = await opened(url, 'Third words');
    try {
      await clickOn(page, buttonNamed('Version history'));
      const rows = `[...document.querySelectorAll('[data-testid="history-version"]')]`;
      assert.ok(await page.waitFor(`${rows}.length === 2`, 10000), 'not the current version and one folded row');
      assert.ok(await page.waitFor(`/^Today at .+Current/.test(${rows}[0].querySelector('button[aria-pressed]').textContent)`, 3000), 'the current row is not titled by its time');
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="history-group-count"]')?.textContent.includes('2 versions')`, 3000), 'the folded row does not count its versions');
      assert.equal(await page.waitFor(`document.querySelector('[data-testid="history-restore"], [data-testid="history-copy"]')`, 300), false, 'buttons under a row');
      const toggle = `document.querySelector('[data-testid="history-group-toggle"]')`;
      assert.ok(await page.waitFor(`${toggle}?.getAttribute('aria-label') === 'Show 2 versions'`, 3000), 'the caret does not say what it shows');
      await clickInEditor(page, toggle);
      assert.ok(await page.waitFor(`${rows}.length === 4 && ${toggle}.getAttribute('aria-label') === 'Hide 2 versions'`, 3000), 'the folded row did not open');
      // Restore from the folded row's More actions: it is picked, and the restore asks first.
      await clickInEditor(page, `${rows}[1].querySelector('[data-testid="history-row-menu"]')`);
      await clickInEditor(page, menuItem('Restore this version'));
      assert.ok(await page.waitFor(`document.querySelector('[data-testid="version-preview"]') && [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].some(dialog => dialog.textContent.includes('Restore this version'))`, 5000), 'the restore did not ask first');
      await page.press('Escape');
      assert.ok(await page.waitFor(`![...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].some(dialog => dialog.textContent.includes('Restore this version'))`, 3000), 'Escape did not cancel the restore');
      // Files: none yet, then the picture the agent adds. (The dialog's backdrop fades out over the panel first.)
      const filesTab = `document.querySelector('[data-testid="rail-tab-files"]')`;
      assert.ok(await page.waitFor(`(t => { const r = t?.getBoundingClientRect(); return !!r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === t; })(${filesTab})`, 3000), 'the Files tab is covered');
      await clickInEditor(page, filesTab);
      const files = `document.querySelector('[data-testid="files-list"]')?.textContent`;
      assert.ok(await page.waitFor(`${files}?.includes('Images, video, and other files added to this document will appear here.')`, 5000), `no empty Files: ${(await page.evaluateAll(`${files} ?? null`)).filter(Boolean)}`);
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid="version-preview"]')`, 3000), 'the preview stayed over Files');
      const picture = path.join(tmpDir('docs-v-files'), 'red.png');
      fs.writeFileSync(picture, png([200, 30, 30], { width: 40, height: 30 }));
      const blob = /\/_blob\/([0-9a-f]+)/.exec((await ctx.cli.run(['upload', root, picture])).stdout)?.[1];
      assert.ok(blob, 'the picture is uploaded');
      await ctx.cli.json(['update', root, JSON.stringify(insert(tab, `![Red square](blob/${blob})`))]);
      assert.ok(await page.waitFor(`(rows => rows.length === 1 && rows[0].textContent.startsWith('Red square'))(document.querySelectorAll('[data-testid="files-row"]'))`, 10000), 'Files does not list the picture');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('a page reloaded after its saving stopped warns once to check that nothing is missing', T, async () => {
    const { root, url, tab } = await blankThenWritten('reloaded');
    const doc = JSON.parse(fs.readFileSync(path.join(root, 'doc', 'doc.json'), 'utf8')).id;
    assert.ok(doc, 'no doc id');
    const { browser, page } = await opened(url, 'Second words');
    const notice = `document.querySelector('[data-testid="reload-notice"]')`;
    try {
      assert.equal(await page.waitFor(notice, 1000), false);
      // What a page whose saving stopped leaves behind for the next load of the same tab.
      await page.evaluate(`sessionStorage.setItem(${JSON.stringify(`open-artifacts.docs.left-unsaved.${doc}.${tab}`)}, String(Date.now()))`);
      await page.evaluate('setTimeout(() => location.reload(), 0)');
      assert.ok(await page.waitFor(`${notice}?.textContent.includes('Check that nothing is missing')`, 8000), 'no warning after the reload');
      await clickInEditor(page, `document.querySelector('[data-testid="reload-notice"] button[aria-label="Dismiss"]')`);
      assert.ok(await page.waitFor(`!${notice}`, 3000), 'the warning did not close');
      await page.evaluate('setTimeout(() => location.reload(), 0)');
      assert.ok(await page.waitFor(textIn('Second words'), 15000));
      assert.equal(await page.waitFor(notice, 3000), false, 'the warning came back');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });
});

describe(`${TYPE} in Chrome: tables of contents`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  const LINES = `[...document.querySelectorAll('.doc-text .contents-block .contents-line')].map(line => [line.textContent, line.dataset.step, 'group' in line.dataset])`;
  const linesOf = async page => (await page.evaluateAll(LINES)).find(list => list?.length) ?? [];

  before(() => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-toc-state'), 'state'), HOME: tmpDir('docs-toc-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('the slash menu puts in a table of contents that lists the headings, follows them as they change, and links to them', T, async () => {
    const root = path.join(tmpDir('docs-toc'), 'guide');
    const source = path.join(tmpDir('docs-toc-src'), 'guide.md');
    fs.writeFileSync(source, ['# Guide', '', 'Intro words.', '', '## Setup', '', '### Install', '', '## Usage', '', 'Closing words.', ''].join('\n'));
    const created = await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Guide']);
    const tab = created.lids.f;
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Intro words.'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      // The page still moves its lines while it settles, and the click that focuses the text can leave the editor's
      // caret where it was: click twice, until the caret is in the paragraph.
      const caretIn = `getSelection().anchorNode?.parentElement?.closest('.doc-text p')?.textContent ?? null`;
      const twice = async element => {
        await clickInEditor(page, element);
        // Far enough apart not to make a double click.
        await new Promise(resolve => setTimeout(resolve, 800));
        await clickInEditor(page, element);
      };
      assert.ok(await until(async () => {
        await twice(`[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'Intro words.')`);
        return (await page.evaluateAll(caretIn)).includes('Intro words.');
      }, 10000), 'the caret did not land in the intro');
      await page.press('End');
      await page.press('Enter');
      await page.type('/toc');
      assert.ok(await page.waitFor(`document.querySelector('[role="listbox"] [role="option"]')?.textContent.includes('Table of contents')`, 5000), 'the slash menu did not offer a table of contents');
      await page.press('Enter');
      assert.ok(await until(async () => (await linesOf(page)).length === 3, 5000), `no table of contents: ${JSON.stringify(await linesOf(page))}`);
      // The tab's own title stays out; Install sits under Setup, and the top lines read as groups.
      assert.deepEqual(await linesOf(page), [['Setup', '0', true], ['Install', '1', false], ['Usage', '0', true]]);
      assert.ok(await until(async () => /```toc\n+```/.test((await ctx.cli.run(['read', root, tab, '--markdown'])).stdout), 10000), 'the table of contents was not saved as a toc block');

      await ctx.cli.json(['update', root, JSON.stringify({ tab, ops: [{ op: 'insert', target: { kind: 'root' }, source: { markdown: '## Appendix' } }] })]);
      assert.ok(await until(async () => (await linesOf(page)).at(-1)?.[0] === 'Appendix', 10000), `a new heading did not show: ${JSON.stringify(await linesOf(page))}`);

      await clickInEditor(page, `[...document.querySelectorAll('.doc-text .contents-line')].find(a => a.textContent === 'Usage')`);
      assert.ok(await until(async () => (await page.evaluateAll(`getSelection().anchorNode?.parentElement?.closest('h2')?.textContent ?? null`)).includes('Usage'), 5000),
        'the link did not take the caret to its heading');

      const html = path.join(tmpDir('docs-toc-out'), 'guide.html');
      const out = await ctx.cli.run(['export', root, '--tab', tab, '--format', 'html', '--out', html]);
      assert.equal(out.code, 0, out.stderr);
      const printed = fs.readFileSync(html, 'utf8');
      assert.match(printed, /<nav(?: id="[^"]*")? class="contents" aria-label="Table of contents">/);
      assert.match(printed, /<a href="#usage">Usage<\/a>/);

      // By keyboard: an arrow from the line below selects it whole, Enter reaches its links, the arrows move
      // between them, Escape goes back to the block, and Backspace takes it out, saying so.
      const said = async text => (await page.evaluateAll(`[...document.querySelectorAll('[aria-live]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`)).includes(true);
      const focused = async () => (await page.evaluateAll(`document.activeElement?.matches('.contents-line') ? document.activeElement.textContent : null`)).find(Boolean) ?? null;
      const selected = `document.querySelector('.doc-text .contents-block.ProseMirror-selectednode') !== null`;
      // The empty line the slash menu left under it: an arrow up from there selects it.
      const below = `document.querySelector('.doc-text .contents-block')?.nextElementSibling`;
      assert.ok(await until(async () => {
        // The link above scrolled it out of sight.
        await page.evaluateAll(`${below}?.scrollIntoView({ block: 'center' })`);
        await twice(below);
        // selectionchange reaches the editor after the native caret moves. Let it catch up before the arrow.
        await page.evaluateAll('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        return (await page.evaluateAll(`getSelection().isCollapsed && document.activeElement?.matches('.doc-text') && (getSelection().anchorNode === ${below} || getSelection().anchorNode?.parentElement === ${below})`)).includes(true);
      }, 10000), 'the caret did not land under the table of contents');
      await page.press('ArrowUp');
      assert.ok(await page.waitFor(selected, 5000), `the arrow did not select the table of contents: ${JSON.stringify(await page.evaluateAll(`({ active: document.activeElement?.outerHTML.slice(0, 150), anchor: getSelection().anchorNode?.parentElement?.outerHTML.slice(0, 150), collapsed: getSelection().isCollapsed, below: ${below}?.outerHTML })`))}`);
      assert.ok(await until(() => said('Table of contents selected'), 5000), 'selecting it was not announced');
      await page.press('Enter');
      assert.ok(await until(async () => (await focused()) === 'Setup', 5000), 'Enter did not reach the first link');
      await page.press('ArrowDown');
      assert.ok(await until(async () => (await focused()) === 'Install', 5000), 'the arrow did not move to the next link');
      await page.press('Escape');
      assert.ok(await page.waitFor(selected, 5000), 'Escape did not go back to the block');
      await page.press('Backspace');
      assert.ok(await until(async () => (await linesOf(page)).length === 0, 5000), 'Backspace did not take it out');
      assert.ok(await until(() => said('Table of contents deleted'), 5000), 'taking it out was not announced');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });

  it('in Suggesting mode a table of contents is not taken out by a key, and the text around it still takes suggestions', T, async () => {
    const root = path.join(tmpDir('docs-toc-suggest'), 'notes');
    const source = path.join(tmpDir('docs-toc-suggest-src'), 'notes.md');
    fs.writeFileSync(source, ['# Notes', '', 'Intro words.', '', '```toc', '```', '', '## Setup', '', 'Setup words.', '', '## Usage', '', 'Closing words.', ''].join('\n'));
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Notes']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Setup words.'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      const said = async text => (await page.evaluateAll(`[...document.querySelectorAll('[aria-live]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`)).includes(true);
      const selected = `document.querySelector('.doc-text .contents-block.ProseMirror-selectednode') !== null`;
      await clickInEditor(page, `document.querySelector('button[aria-label="Editing, mode"]')`);
      await clickInEditor(page, `[...document.querySelectorAll('[role^=menuitem]')].find(item => item.textContent.includes('Suggesting'))`);
      assert.ok(await page.waitFor(`document.querySelector('button[aria-label="Suggesting, mode"] [data-suggest-glyph]')`, 5000), 'Suggesting did not come on with its own icon');

      // A press beside its links selects it; Enter reaches them and Escape comes back.
      const blank = await page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const rect = frame.contentDocument.querySelector('.doc-text .contents-list').getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        return [outer.x + rect.right - 24, outer.y + rect.y + rect.height / 2];
      })()`);
      await page.click(...blank);
      assert.ok(await page.waitFor(selected, 5000), 'a press did not select the table of contents');
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.activeElement?.matches('.contents-line')`, 5000), 'Enter did not reach the links');
      await page.press('Escape');
      assert.ok(await page.waitFor(selected, 5000), 'Escape did not go back to the block');

      // Backspace makes no suggestion of it here: the block stays, and nothing says it went.
      await page.press('Backspace');
      await new Promise(resolve => setTimeout(resolve, 1000));
      assert.equal((await page.evaluateAll(`document.querySelectorAll('.doc-text .contents-block').length`)).find(n => n > 0), 1, 'the table of contents went');
      assert.equal(await said('Table of contents deleted'), false, 'it was said to be deleted');

      // The text after it still takes a suggestion where the caret is.
      const words = `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'Setup words.')`;
      const caretIn = `getSelection().anchorNode?.parentElement?.closest('.doc-text p')?.textContent ?? null`;
      assert.ok(await until(async () => {
        await clickInEditor(page, words);
        await new Promise(resolve => setTimeout(resolve, 800));
        await clickInEditor(page, words);
        return (await page.evaluateAll(caretIn)).includes('Setup words.');
      }, 10000), 'the caret did not land in the paragraph');
      await page.press('End');
      await page.press('Enter');
      assert.ok(await page.waitFor(`${words}?.nextElementSibling?.dataset.suggestOp === 'ins'`, 5000), 'Enter did not suggest a paragraph after the one with the caret');

      // The slash menu does with a table of contents what it does with a code block (here: offers it, and the page
      // does not put a whole block in as a suggestion).
      const blocks = async () => (await page.evaluateAll(`document.querySelectorAll('.doc-text .code-block').length`)).find(n => n > 0) ?? 0;
      const tryInsert = async (typed, label) => {
        const before = await blocks();
        await page.type(typed);
        const offered = await page.waitFor(`[...document.querySelectorAll('[role="listbox"] [role="option"]')].some(o => o.textContent.includes(${JSON.stringify(label)}))`, 2000);
        if (offered) await page.press('Enter');
        await new Promise(resolve => setTimeout(resolve, 1000));
        const after = await blocks();
        if (!offered) for (let i = 0; i < typed.length; i++) await page.press('Backspace');
        return { offered, added: after - before };
      };
      const code = await tryInsert('/code', 'Code block');
      const contents = await tryInsert('/toc', 'Table of contents');
      assert.deepEqual(contents, code);
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });
});

describe(`${TYPE} in Chrome: a table of contents' bar, and what inserting says`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};

  before(() => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-toc-bar-state'), 'state'), HOME: tmpDir('docs-toc-bar-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('a selected table of contents says how to reach its links and its bar, F6 reaches the bar, and its menu takes it out', T, async () => {
    const root = path.join(tmpDir('docs-toc-bar'), 'handbook');
    const source = path.join(tmpDir('docs-toc-bar-src'), 'handbook.md');
    fs.writeFileSync(source, ['# Handbook', '', 'Opening words.', '', '```toc', '```', '', '## Arrival', '', 'Arrival words.', '', '```toc', '```', '', '## Leaving', '', 'Leaving words.', ''].join('\n'));
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Handbook']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Leaving words.'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      const said = async text => (await page.evaluateAll(`[...document.querySelectorAll('[aria-live]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`)).includes(true);
      const count = async expression => (await page.evaluateAll(expression)).find(n => n > 0) ?? 0;
      const second = `document.querySelectorAll('.doc-text .contents-block')[1]`;
      assert.equal(await count(`document.querySelectorAll('.doc-text .contents-block').length`), 2);
      // No bar until one is selected.
      assert.equal(await count(`document.querySelectorAll('[data-contents-bar]').length`), 0);

      // A press beside the second one's links selects it: its bar shows, and the selection says both ways on.
      const blank = await page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const rect = frame.contentDocument.querySelectorAll('.doc-text .contents-list')[1].getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        return [outer.x + rect.right - 24, outer.y + rect.y + rect.height - 6];
      })()`);
      await page.click(...blank);
      assert.ok(await page.waitFor(`${second}?.classList.contains('ProseMirror-selectednode')`, 5000), 'a press did not select the second table of contents');
      assert.ok(await page.waitFor(`${second}?.querySelector('[role="toolbar"][aria-label="Table of contents actions"]')`, 5000), 'its bar did not show');
      assert.ok(await until(() => said('Table of contents selected, press Enter to reach its links, or '), 5000), 'the selection did not say how to reach the links and the bar');
      assert.ok(await said('F6 to reach its actions'), 'the selection did not name the key to the bar');

      // F6 reaches this one's bar; its menu takes it out, says so, and gives the text its keyboard back.
      await page.press('F6');
      assert.ok(await page.waitFor(`document.activeElement?.closest('[data-contents-bar]') && ${second}?.contains(document.activeElement)`, 5000), 'F6 did not reach the bar of the selected table of contents');
      await page.press('Enter');
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role^=menuitem]')].some(item => item.textContent.includes('Delete table of contents'))`, 5000), 'the menu did not offer to delete it');
      await clickInEditor(page, `[...document.querySelectorAll('[role^=menuitem]')].find(item => item.textContent.includes('Delete table of contents'))`);
      assert.ok(await until(async () => (await count(`document.querySelectorAll('.doc-text .contents-block').length`)) === 1, 5000), 'the menu did not take it out');
      assert.ok(await until(() => said('Table of contents deleted'), 5000), 'taking it out was not announced');
      assert.ok(await page.waitFor(`document.activeElement?.classList.contains('ProseMirror')`, 5000), 'the text did not get the keyboard back');

      // The bar has been reached, and the links were named a moment ago: selecting the other one names neither again.
      const firstContents = `document.querySelector('.doc-text .contents-block')`;
      const selectFirst = async () => {
        const at = await page.evaluate(`(() => {
          const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
          const rect = frame.contentDocument.querySelectorAll('.doc-text .contents-list')[0].getBoundingClientRect();
          const outer = frame.getBoundingClientRect();
          return [outer.x + rect.right - 24, outer.y + rect.y + rect.height - 6];
        })()`);
        await page.click(...at);
        assert.ok(await page.waitFor(`${firstContents}?.classList.contains('ProseMirror-selectednode')`, 5000), 'a press did not select the other table of contents');
      };
      const saidExactly = async text => (await page.evaluateAll(`[...document.querySelectorAll('[aria-live]')].some(e => e.textContent.trim() === ${JSON.stringify(text)})`)).includes(true);
      const awhile = () => page.evaluateAll(`(() => { const was = Date.now; Date.now = () => was() + 3 * 60 * 1000; return true; })()`);
      const leave = async () => {
        await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'Arrival words.')`);
        assert.ok(await page.waitFor(`${firstContents} && !${firstContents}.classList.contains('ProseMirror-selectednode')`, 5000), 'a press in the text did not leave the table of contents');
      };
      await selectFirst();
      assert.ok(await until(() => saidExactly('Table of contents selected'), 5000), 'a way on the reader has used or just heard was named again');
      // Three minutes later the links, not yet used, are named again; the bar, reached by F6, isn't.
      await leave();
      await awhile();
      await selectFirst();
      assert.ok(await until(() => saidExactly('Table of contents selected, press Enter to reach its links'), 5000), 'after a while away, the links were not named again, or the bar was');
      // Enter reaches the links: from then on, neither is named.
      await page.press('Enter');
      assert.ok(await page.waitFor(`document.activeElement?.matches('a.contents-line') && ${firstContents}?.contains(document.activeElement)`, 5000), 'Enter did not reach the links');
      await page.press('Escape');
      await leave();
      await awhile();
      await selectFirst();
      assert.ok(await until(() => saidExactly('Table of contents selected'), 5000), 'a way on the reader has used was named again');
      // Its bar sits beside it, not over the text: Escape still goes to the page's bar.
      await page.press('Escape');
      assert.ok(await page.waitFor(`document.activeElement?.closest('[role="toolbar"][aria-label="Page"]')`, 5000), 'Escape on a selected table of contents did not reach the page bar');

      // The slash menu says what it put in.
      const words = `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'Leaving words.')`;
      const caretIn = `getSelection().anchorNode?.parentElement?.closest('.doc-text p')?.textContent ?? null`;
      assert.ok(await until(async () => {
        await clickInEditor(page, words);
        await new Promise(resolve => setTimeout(resolve, 800));
        await clickInEditor(page, words);
        return (await page.evaluateAll(caretIn)).includes('Leaving words.');
      }, 10000), 'the caret did not land in the last paragraph');
      await page.press('End');
      await page.press('Enter');
      await page.type('/toc');
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="listbox"] [role="option"]')].some(o => o.textContent.includes('Table of contents'))`, 5000), 'the slash menu did not offer a table of contents');
      await page.press('Enter');
      assert.ok(await until(async () => (await count(`document.querySelectorAll('.doc-text .contents-block').length`)) === 2, 5000), 'no table of contents went in');
      assert.ok(await until(() => said('Inserted Table of contents'), 5000), 'inserting it was not announced');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });
});

describe(`${TYPE} in Chrome: the comments button's news, refused replies on suggestions, assigning a comment`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};
  const card = id => `document.querySelector('[data-comment-card="${id}"]')`;
  const threadOn = async words => (await ctx.cli.json(['comments', ctx.root, '--json'])).threads.find(thread => thread.where?.includes(words));
  const menuItem = text => `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(text)})`;
  const unreadButton = `document.querySelector('[data-comments-button] button[aria-description="Has unread comments"]')`;
  /** Clicks `element` of the editor's frame once it holds still and nothing covers it. */
  async function clickOnTop(page, element) {
    const where = () =>
      page.evaluate(`(() => {
        const frame = document.querySelector('iframe[name="open-artifacts-shell"]');
        const el = (document => (${element}))(frame.contentDocument);
        const rect = el?.getBoundingClientRect();
        if (!rect?.width) return null;
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        const hit = frame.contentDocument.elementFromPoint(x, y);
        if (!hit || !(hit === el || el.contains(hit))) return null;
        const outer = frame.getBoundingClientRect();
        return [outer.x + x, outer.y + y];
      })()`);
    let last = null;
    let at = null;
    assert.ok(await until(async () => {
      [last, at] = [at, await where()];
      return at && last && at[0] === last[0] && at[1] === last[1];
    }, 10000), `nothing steady to click: ${element}`);
    await page.click(...at);
  }

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-g2-state'), 'state'), HOME: tmpDir('docs-g2-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    ctx.root = path.join(tmpDir('docs-g2-root'), 'trips');
    const source = path.join(tmpDir('docs-g2-src'), 'trips.md');
    fs.writeFileSync(source, '# Trips\n\nThe ferry leaves at nine.\n\nThe bus leaves at ten.\n');
    const created = await ctx.cli.json(['create', ctx.root, '--markdown', source, '--name', 'Trips']);
    ctx.tab = created.lids.f;
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('marks the comments button while there is news no one has looked at, until the list is opened', T, async () => {
    assert.equal((await ctx.cli.run(['comment-add', ctx.root, 'Is nine still right?', '--on', 'ferry'])).code, 0);
    const ferry = await threadOn('ferry');
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The ferry leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(card(ferry.id), 10000), 'no card for the thread');
      assert.ok(await page.waitFor(`document.querySelector('[data-comments-button]')`, 5000), 'no comments button');
      assert.equal(await page.evaluate(unreadButton), null, 'the button is marked with nothing new');

      assert.equal((await ctx.cli.run(['comment-reply', ctx.root, ferry.id, 'The timetable says ten now.'])).code, 0);
      assert.ok(await page.waitFor(`${unreadButton} && document.querySelector('[data-comments-button] [data-comments-unread]')`, 10000), 'the button does not mark the new reply');

      await clickOn(page, COMMENTS_BUTTON);
      assert.ok(await page.waitFor(`document.querySelector('aside[aria-label="Comments"]')`, 5000), 'the list did not open');
      assert.ok(await page.waitFor(`!${unreadButton} && !document.querySelector('[data-comments-unread]')`, 5000), 'the button stays marked after the list was opened');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('the bar\'s Comments button shows and hides the list, and the comments then show as they did before it opened', T, async () => {
    const ferry = await threadOn('ferry');
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The ferry leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      const list = `document.querySelector('aside[aria-label="Comments"]')`;
      const margin = `document.querySelector('[data-margin] [data-comment-card="${ferry.id}"]')`;
      // The button is in the Shell's bar, the list and the cards in the page's frame.
      const nowhere = async expression => !(await page.evaluateAll(`Boolean(${expression})`)).includes(true);
      const pressed = value => page.waitFor(`${COMMENTS_BUTTON}?.getAttribute('aria-pressed') === '${value}'`, 5000);
      assert.ok(await page.waitFor(margin, 10000), 'no card in the margin');
      assert.ok(await pressed(false), 'the button is pressed with the list shut');
      assert.equal(await page.evaluate(`!!${buttonNamed('Comment options')}`), false, 'the comments button has a menu beside it');

      // A card beside the text, a flat row in the list.
      assert.ok(await page.waitFor(`getComputedStyle(${margin}).boxShadow !== 'none'`, 3000), 'the margin card is not a card');
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok((await page.waitFor(list, 5000)) && (await pressed(true)), 'the button did not open the list');
      const row = `${list}.querySelector('[data-comment-card="${ferry.id}"]')`;
      assert.ok(await page.waitFor(`getComputedStyle(${row}).boxShadow === 'none' && getComputedStyle(${row}).borderTopLeftRadius === '0px'`, 3000), 'a thread in the list is drawn as a card');
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok((await pressed(false)) && (await until(() => nowhere(list), 5000)), 'the button did not close the list');
      assert.ok(await page.waitFor(margin, 5000), 'the list did not close back to the margin');

      // Escape in the list, with no thread open in it, closes it.
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok(await page.waitFor(list, 5000), 'the list did not open again');
      await page.evaluate(`document.querySelector('iframe[name="open-artifacts-shell"]').contentDocument.querySelector('aside[aria-label="Comments"] button[aria-label="Close comments"]').focus()`);
      await page.press('Escape');
      assert.ok((await until(() => nowhere(list), 5000)) && (await pressed(false)), 'Escape did not close the list');

      // Opened over hidden comments, the list closes back to hidden.
      await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.startsWith('The bus'))`);
      await page.press('c', { alt: true, shift: true });
      assert.ok(await until(() => nowhere(margin), 5000), 'Alt-Shift-C did not hide the comments');
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok(await page.waitFor(`${list}?.querySelector('[data-comment-card="${ferry.id}"]')`, 5000), 'the list did not open over hidden comments');
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok((await pressed(false)) && (await until(() => nowhere(list), 5000)), 'the list did not close');
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.ok(await nowhere(margin), 'the comments came back to the margin');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('a refused reply on a suggestion says where its words are, and Reply on the card brings them back', T, async () => {
    const suggested = await ctx.cli.json(['update', ctx.root, JSON.stringify({ tab: ctx.tab, suggest: true, ops: [{ op: 'replace', target: { kind: 'find', text: 'ten' }, source: { text: 'eleven' } }] })]);
    const suggestion = `document.querySelector('[data-suggest-card="${suggested.suggestId}"]')`;
    const reply = `[...(${suggestion})?.querySelectorAll('button') ?? []].find(b => b.textContent.trim() === 'Reply')`;
    const box = `document.querySelector('[data-comment-card="new"] textarea')`;
    const note = `document.querySelector('[data-testid="refused-draft"]')`;
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The bus leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(suggestion, 10000), 'no card for the suggestion');
      // The server turns new comments down (a conflict: neither a lost connection nor a known reason); `__hold` keeps
      // the answer back until `__answer()` is called. In every frame: the calls may go out from the Shell's page.
      await page.evaluateAll(`(() => {
        if (window.__refusing) return;
        const send = window.fetch;
        window.__refusing = true;
        window.fetch = function (input, init) {
          const where = typeof input === 'string' ? input : input?.url ?? String(input);
          if (where.includes('_api/comments/create')) {
            const no = () => new Response(JSON.stringify({ code: 'conflict', message: 'Try again later.' }), { status: 409, headers: { 'content-type': 'application/json' } });
            if (!window.__hold) return Promise.resolve(no());
            return new Promise(done => (window.__answer = () => done(no())));
          }
          return send.call(this, input, init);
        };
      })()`);

      // Refused with the box still open: the words stay in it. Reply shows on the card once it is picked.
      await clickInEditor(page, `${suggestion}.querySelector('p, div')`);
      await clickInEditor(page, reply);
      assert.ok(await page.waitFor(box, 5000), 'Reply opened no box');
      // The card slides to its place under the words: click it once it is there, clear of the cards over the page.
      await clickOnTop(page, box);
      assert.ok(await page.waitFor(`document.activeElement === ${box}`, 3000), 'the box has no focus');
      await page.cdp('Input.insertText', { text: 'Eleven is too late.' });
      await page.press('Enter');
      assert.ok(await page.waitFor(`${note}?.innerText.includes('The reply could not be saved') && ${note}.innerText.includes('Your words are back in the reply box')`, 8000), 'no note for the refused reply in its box');
      assert.ok(await page.waitFor(`${box}?.value === 'Eleven is too late.'`, 2000), 'the box lost the words');
      await clickInEditor(page, `document.querySelector('[data-testid="refused-draft"] button[aria-label="Close"]')`);
      assert.ok(await page.waitFor(`!${note}`, 3000), 'the note did not close');

      // Refused after the box was closed: kept for the card, and Reply on it puts them back.
      await page.evaluateAll(`window.__hold = true`);
      await clickOnTop(page, box);
      await page.press('Enter');
      assert.ok(await page.waitFor(`typeof window.__answer === 'function'`, 5000), 'the reply was not sent');
      // The box is busy while it sends; its Cancel still closes it.
      await clickInEditor(page, `[...document.querySelectorAll('[data-comment-card="new"] button')].find(b => b.textContent.trim() === 'Cancel')`);
      await clickInEditor(page, buttonNamed('Discard'));
      assert.ok(await page.waitFor(`document.querySelector('.doc-text') && !${box}`, 5000), 'the box did not close');
      await page.evaluateAll(`window.__answer?.()`);
      assert.ok(await page.waitFor(`${note}?.innerText.includes('Your words are kept until you reload or leave this page')`, 8000), 'no note for the reply refused after its box closed');
      await clickInEditor(page, `${suggestion}.querySelector('p, div')`);
      await clickInEditor(page, reply);
      assert.ok(await page.waitFor(`${box}?.value === 'Eleven is too late.'`, 5000), 'Reply on the card did not bring the words back');
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('assigns a thread from its menu or from a reply naming one person: a mark on the card, a note in the thread, the reply the agent reads; and unassigns it', T, async () => {
    assert.equal((await ctx.cli.run(['comment-add', ctx.root, 'Who books the bus?', '--on', 'bus'])).code, 0);
    let bus = await threadOn('bus');
    // Someone else, Ana, answered in the thread.
    const file = path.join(ctx.root, 'comments.json');
    const saved0 = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved0.threads.find(thread => thread.id === bus.id).messages.push({ id: 'm_ana', author: { kind: 'user', name: 'Ana' }, text: 'I can look at it this week.', at: new Date().toISOString() });
    fs.writeFileSync(file, JSON.stringify(saved0, null, 2));
    assert.ok(await until(async () => (bus = await threadOn('bus')).messages.length === 2, 10000), 'the server did not take Ana’s reply');
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The bus leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(card(bus.id), 10000), 'no card for the thread');
      await clickInEditor(page, `${card(bus.id)}.querySelector('[data-comment-message]')`);
      assert.ok(await page.waitFor(`${card(bus.id)}?.matches('[data-open]')`, 5000), 'the card did not open');
      const more = `${card(bus.id)}.querySelector('[data-comment-message] button[aria-label="More options"]')`;

      await clickInEditor(page, more);
      await clickInEditor(page, menuItem('Assign to'));
      await clickInEditor(page, menuItem('E2E (you)'));
      assert.ok(await page.waitFor(`${card(bus.id)}?.querySelector('[data-assigned="E2E"]')?.textContent.trim() === 'Assigned to you'`, 8000), 'no mark on the card');
      assert.ok(await page.waitFor(`${card(bus.id)}.getAttribute('aria-label').includes('. Assigned to you.')`, 2000), 'the card does not say it is assigned');
      assert.ok(await page.waitFor(`${card(bus.id)}.querySelector('[data-assign-note]')?.textContent.startsWith('You took this on')`, 2000), 'no note in the thread');
      let saved = await threadOn('bus');
      assert.deepEqual(saved.messages.at(-1), { ...saved.messages.at(-1), text: 'Assigned to @E2E', to: ['E2E'], from: 'user', name: 'E2E' });
      assert.deepEqual(saved.agent, bus.agent, 'assigning handed the thread to the agent');

      // The menu checks who has it, and offers Unassign.
      await clickInEditor(page, more);
      await clickInEditor(page, menuItem('Assign to'));
      assert.ok(await page.waitFor(`${menuItem('E2E (you)')}?.querySelector('svg') && ${menuItem('Unassign')}`, 3000), 'the menu does not check the assignee or offer Unassign');
      await clickInEditor(page, menuItem('Unassign'));
      assert.ok(await page.waitFor(`!${card(bus.id)}?.querySelector('[data-assigned]') && [...${card(bus.id)}.querySelectorAll('[data-assign-note]')].at(-1)?.textContent.startsWith('You are no longer assigned')`, 8000), 'unassigning left the mark, or wrote no note');
      saved = await threadOn('bus');
      assert.equal(saved.messages.at(-1).text, 'This comment is no longer assigned.');

      // A reply that @mentions one person offers to assign them in the checkbox's place.
      const reply = `${card(bus.id)}.querySelector('[data-comment-composer] textarea')`;
      const assignBox = `${card(bus.id)}.querySelector('[data-assign-box]')`;
      await clickInEditor(page, reply);
      assert.ok(await page.waitFor(`document.activeElement === ${reply}`, 3000), 'the reply box has no focus');
      await page.cdp('Input.insertText', { text: 'Please book it, @Ana ' });
      assert.ok(await page.waitFor(`${assignBox}?.textContent.trim() === 'Assign to Ana' && !${assignBox}.querySelector('input').checked`, 5000), 'no Assign to Ana box');
      assert.equal((await page.evaluateAll(`[...${card(bus.id)}.querySelectorAll('[data-comment-composer] label')].map(label => label.textContent.trim()).join('|')`)).find(Boolean), 'Assign to Ana', 'Send to agent did not give way to Assign to Ana');
      // The @ list may still offer Ana, over the box: Escape puts it away (and Enter then sends).
      const list = `document.querySelector('[data-comment-composer] [role="listbox"]')`;
      if ((await page.evaluateAll(`!!${list}`)).some(Boolean)) await page.press('Escape');
      assert.ok(await page.waitFor(`document.querySelector('.doc-text') && !${list}`, 2000), 'the @ list stays open');
      await clickOnTop(page, `${assignBox}.querySelector('input')`);
      assert.ok(await page.waitFor(`${assignBox}?.querySelector('input').checked`, 2000), 'the box did not check');
      // The box keeps the focus in the text, its caret at the end (a click there could land in the mention).
      assert.ok(await page.waitFor(`document.activeElement === ${reply} && ${reply}.selectionStart === ${reply}.value.length`, 2000), 'the reply box lost the focus');
      await page.press('Enter');
      // The reply itself assigns her: one message, drawn as a message, not a note.
      assert.ok(await page.waitFor(`${card(bus.id)}?.querySelector('[data-assigned="Ana"]')?.textContent.trim() === 'Assigned to Ana'`, 8000), 'the reply did not assign Ana');
      assert.ok(await page.waitFor(`[...${card(bus.id)}.querySelectorAll('[data-assign-note]')].at(-1)?.textContent.startsWith('You are no longer assigned') && ${card(bus.id)}.textContent.includes('Please book it, @Ana')`, 2000), 'the reply was drawn as a note, or a note was added');
      saved = await threadOn('bus');
      assert.deepEqual(saved.messages.slice(-2).map(message => [message.text, message.to, message.assignee]), [['This comment is no longer assigned.', undefined, null], ['Please book it, @Ana', ['Ana'], 'Ana']]);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });

  it('a reply in Chinese names someone with no space before the @ and a full-width comma after the name', T, async () => {
    assert.equal((await ctx.cli.run(['comment-add', ctx.root, '谁来订渡轮票？', '--on', 'nine'])).code, 0);
    let nine = await threadOn('nine');
    const file = path.join(ctx.root, 'comments.json');
    const saved0 = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved0.threads.find(thread => thread.id === nine.id).messages.push({ id: 'm_ana_zh', author: { kind: 'user', name: 'Ana' }, text: '我这周看看。', at: new Date().toISOString() });
    fs.writeFileSync(file, JSON.stringify(saved0, null, 2));
    assert.ok(await until(async () => (nine = await threadOn('nine')).messages.length === 2, 10000), 'the server did not take Ana’s reply');
    const { url } = await ctx.cli.json(['open', ctx.root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('The ferry leaves'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      assert.ok(await page.waitFor(card(nine.id), 10000), 'no card for the thread');
      await clickInEditor(page, `${card(nine.id)}.querySelector('[data-comment-message]')`);
      assert.ok(await page.waitFor(`${card(nine.id)}?.matches('[data-open]')`, 5000), 'the card did not open');
      const reply = `${card(nine.id)}.querySelector('[data-comment-composer] textarea')`;
      const assignBox = `${card(nine.id)}.querySelector('[data-assign-box]')`;
      const list = `document.querySelector('[data-comment-composer] [role="listbox"]')`;
      await clickInEditor(page, reply);
      assert.ok(await page.waitFor(`document.activeElement === ${reply}`, 3000), 'the reply box has no focus');
      // An @ right after a Han letter opens the list of people, as one after a space does.
      await page.cdp('Input.insertText', { text: '麻烦@A' });
      assert.ok(await page.waitFor(`[...(${list})?.querySelectorAll('[role="option"]') ?? []].some(option => option.textContent.includes('Ana'))`, 5000), 'no list of people after 麻烦@');
      await page.press('Escape');
      await page.cdp('Input.insertText', { text: 'na，订一下票' });
      assert.ok(await page.waitFor(`${assignBox}?.textContent.trim() === 'Assign to Ana'`, 5000), 'a Chinese reply naming @Ana offers no Assign to Ana');
      await clickOnTop(page, `${assignBox}.querySelector('input')`);
      assert.ok(await page.waitFor(`${assignBox}?.querySelector('input').checked`, 2000), 'the box did not check');
      await page.press('Enter');
      assert.ok(await page.waitFor(`${card(nine.id)}?.querySelector('[data-assigned="Ana"]')`, 8000), 'the reply did not assign Ana');
      assert.ok(await page.waitFor(`[...${card(nine.id)}.querySelectorAll('[data-mention]')].some(chip => chip.textContent === '@Ana')`, 2000), '@Ana is not drawn as a mention');
      const saved = await threadOn('nine');
      assert.deepEqual([saved.messages.at(-1).text, saved.messages.at(-1).to, saved.messages.at(-1).assignee], ['麻烦@Ana，订一下票', ['Ana'], 'Ana']);
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });
});

describe(`${TYPE} in Chrome: word count in the More menu`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};

  before(() => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-count-state'), 'state'), HOME: tmpDir('docs-count-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('More tells the words and characters of the tab, and of the selection when there is one, and says them aloud', T, async () => {
    const root = path.join(tmpDir('docs-count'), 'count');
    const source = path.join(tmpDir('docs-count-src'), 'count.md');
    fs.writeFileSync(source, ['# Count', '', 'Alpha beta gamma delta.', '', 'Closing words here.', ''].join('\n'));
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Count']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('Alpha beta gamma delta.'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      const lines = async () => (await page.evaluateAll(`[...(document.querySelector('[data-doc-word-count]')?.children ?? [])].map(line => line.textContent)`)).find(list => list?.length) ?? [];
      const said = async text => (await page.evaluateAll(`[...document.querySelectorAll('[aria-live]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`)).includes(true);
      const openMore = async () => {
        await clickInEditor(page, `document.querySelector('[data-testid="doc-foot-more"]')`);
        assert.ok(await until(async () => (await lines()).length === 2, 5000), 'More did not show the count');
        return lines();
      };

      // "Count", four words, three words.
      assert.deepEqual(await openMore(), ['8 words in this tab', '47 characters']);
      assert.ok(await until(() => said('8 words in this tab, 47 characters'), 5000), 'the count was not said');
      await page.press('Escape');
      assert.ok(await until(async () => (await lines()).length === 0, 5000), 'Escape did not close the menu');

      const words = `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'Alpha beta gamma delta.')`;
      const selectedText = `getSelection().toString() === 'Alpha beta gamma delta.'`;
      // The page still moves while it settles, and a click can leave the caret where it was: try until the keys
      // select the paragraph.
      assert.ok(await until(async () => {
        await clickInEditor(page, words);
        // Far enough apart not to make a double click.
        await new Promise(resolve => setTimeout(resolve, 800));
        await clickInEditor(page, words);
        await page.press('Home');
        await page.press('End', { shift: true });
        return (await page.evaluateAll(selectedText)).includes(true);
      }, 15000), 'the keys did not select the paragraph');
      // The editor takes the selection from the page a moment after the keys.
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.deepEqual(await openMore(), ['4 of 8 words selected', '23 of 47 characters']);

      // The owner locks the doc from the Shell's title menu. A locked doc can't be edited: no toolbar, so no count.
      await page.press('Escape');
      assert.ok(await until(async () => (await lines()).length === 0, 5000), 'Escape did not close More');
      await clickOn(page, buttonNamed('Artifact options'));
      await clickOn(page, buttonNamed('Lock document'));
      assert.ok(await page.waitFor(`document.querySelector('.doc-text[contenteditable="false"]')`, 10000), 'locking did not stop editing');
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid="doc-foot-more"]')`, 5000), 'the locked doc still offers More');
      await clickOn(page, buttonNamed('Artifact options'));
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role^=menuitem]')].some(item => item.textContent.trim() === 'Unlock document')`, 5000), 'the title menu does not offer Unlock document');
      await page.press('Escape');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });
});

describe(`${TYPE} in Chrome: the cards over the page and the toolbar at its foot`, { skip: skip() || chromeSkip() }, () => {
  const ctx = {};

  before(() => {
    const { dir } = install(typePath(TYPE), TYPE);
    ctx.cli = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-layout-state'), 'state'), HOME: tmpDir('docs-layout-home'), OPEN_ARTIFACTS_USER: 'E2E' });
  });

  after(async () => {
    await ctx.cli?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('puts the tools at the foot with More holding the rest and the page width, and zooms the text from the top right card', T, async () => {
    const root = path.join(tmpDir('docs-layout'), 'layout');
    const source = path.join(tmpDir('docs-layout-src'), 'layout.md');
    fs.writeFileSync(source, ['# Layout', '', 'First words here.', '', '## Part', '', 'More words.', '', '| Owner | Status |', '| --- | --- |', '| Ana | Ready |', ''].join('\n'));
    await ctx.cli.json(['create', root, '--markdown', source, '--name', 'Layout']);
    const { url } = await ctx.cli.json(['open', root, '--json']);
    const browser = await launch();
    try {
      const page = await browser.load(url, { ready: textIn('First words here.'), settle: 1000, ignore: [/\/favicon\.ico$/] });
      const FOOT = `document.querySelector('[role="toolbar"][aria-label="Page"][data-doc-foot]')`;
      const items = async () => (await page.evaluateAll(`[...document.querySelectorAll('[role^=menuitem]')].map(item => item.textContent.trim())`)).find(list => list?.length) ?? [];
      const named = text => `[...document.querySelectorAll('[role^=menuitem]')].find(item => item.textContent.trim().startsWith(${JSON.stringify(text)}))`;

      // No bar under the top bar: the tabs card at the top left, the mode and the zoom at the top right.
      assert.ok(await page.waitFor(`${FOOT} && document.querySelector('[data-doc-page-card="tabs"] button[aria-label$=", tabs"]') && document.querySelector('[data-doc-page-card="view"] [data-testid="doc-zoom"]')?.textContent === '100%'`, 10000), 'the cards or the foot toolbar did not show');
      // The top right card holds only the mode and the zoom; who is here shows in the Shell's bar, the viewer last.
      const viewCard = (await page.evaluateAll(`[...(document.querySelector('[data-doc-page-card="view"]')?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('aria-label'))`)).find(list => list?.length) ?? [];
      assert.deepEqual(viewCard, ['Editing, mode', 'Zoom, 100%']);
      assert.ok(await page.waitFor(`document.querySelector('[data-peers] [data-peer-self]')`, 10000), 'the Shell does not show the viewer');
      // A doc of one unnamed tab keeps only ☰ on its card; the name folds out on hover or focus.
      assert.equal((await page.evaluateAll(`document.querySelector('[data-doc-page-card="tabs"] [data-card-fold]')?.dataset.cardFold`)).find(Boolean), 'shut-at-rest');
      const tools = (await page.evaluateAll(`[...(${FOOT}?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('aria-label') || b.textContent.trim())`)).find(list => list?.length) ?? [];
      assert.deepEqual(tools.filter(name => name !== 'Image'), ['Font', 'Table', 'Checklist', 'Dropdown', 'More']);

      // More: the count, the blocks without a button of their own, and the page's width.
      await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'First words here.')`);
      await clickInEditor(page, `document.querySelector('[data-testid="doc-foot-more"]')`);
      assert.ok(await until(async () => (await items()).length > 0, 5000), 'More did not open');
      assert.ok(await page.waitFor(`document.querySelector('[data-doc-word-count]')`, 3000), 'More has no word count');
      assert.deepEqual(await items(), ['Bulleted list', 'Numbered list', 'Quote', 'Code block', 'Divider', 'Table of contents', 'Date', 'Make page wide']);
      const rows = (await page.evaluateAll(`[...document.querySelectorAll('[role=menu] [role^=menuitem], [role=menu] [role=separator]')].map(row => row.getAttribute('role') === 'separator' ? '—' : row.textContent.trim())`)).find(list => list?.length) ?? [];
      assert.deepEqual(rows, ['—', 'Bulleted list', 'Numbered list', '—', 'Quote', 'Code block', 'Divider', 'Table of contents', '—', 'Date', '—', 'Make page wide']);
      await clickInEditor(page, named('Make page wide'));
      assert.ok(await page.waitFor(`document.querySelector('.doc-page')?.dataset.width === 'wide'`, 5000), 'Make page wide did not widen the page');
      assert.ok(await until(async () => (await items()).length === 0, 5000), 'More did not close');

      // The zoom: its steps and Find and replace; a step draws the text bigger.
      await clickInEditor(page, `document.querySelector('[data-testid="doc-zoom"]')`);
      assert.ok(await until(async () => (await items()).length > 0, 5000), 'the zoom menu did not open');
      const zoomItems = await items();
      assert.deepEqual(zoomItems.slice(0, 8), ['Fit', '50%', '75%', '90%', '100%', '125%', '150%', '200%']);
      assert.ok(zoomItems[8]?.startsWith('Find and replace'), `zoom menu: ${zoomItems}`);
      await clickInEditor(page, named('150%'));
      assert.ok(await page.waitFor(`document.querySelector('[data-doc-zoom]')?.style.zoom === '1.5' && document.querySelector('[data-testid="doc-zoom"]')?.textContent === '150%'`, 5000), 'the zoom did not change');
      // A table's room is set in the text's own pixels: the page does not scroll sideways.
      assert.ok(await page.waitFor(`(m => m.scrollWidth <= m.clientWidth)(document.querySelector('[data-doc-scroll]'))`, 5000), 'the zoomed page scrolls sideways');
      assert.ok(await until(async () => (await items()).length === 0, 5000), 'the zoom menu did not close');

      // The version list and the comments list take each other's place, and the margin keeps left of the list.
      await clickOn(page, buttonNamed('Version history'));
      assert.ok(await page.waitFor(`document.querySelector('[data-testid=history-panel]')`, 5000), 'Version history did not open');
      await clickOn(page, COMMENTS_BUTTON);
      assert.ok(await page.waitFor(`document.querySelector('aside[aria-label="Comments"]') && !document.querySelector('[data-testid=history-panel]')`, 5000), 'the comments list did not take the version list’s place');
      await clickOn(page, buttonNamed('Version history'));
      assert.ok(await page.waitFor(`document.querySelector('[data-testid=history-panel]') && !document.querySelector('aside[aria-label="Comments"]')`, 5000), 'the version list did not take the comments list’s place');
      assert.ok(await page.waitFor(`(m => !m || m.getBoundingClientRect().right <= document.querySelector('[data-testid=history-panel]').getBoundingClientRect().left + 1)(document.querySelector('[data-margin]'))`, 5000), 'the margin lies over the version list');
      await clickOn(page, buttonNamed('Version history'));
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid=history-panel]')`, 5000), 'Version history did not close');

      // Escape in the text goes to the toolbar at the foot.
      await clickInEditor(page, `[...document.querySelectorAll('.doc-text p')].find(p => p.textContent === 'More words.')`);
      await page.press('Escape');
      assert.ok(await page.waitFor(`document.activeElement?.closest('[data-doc-foot]')`, 5000), 'Escape did not reach the foot toolbar');
      assert.deepEqual(page.problems, []);
    } finally {
      await Promise.all([browser.close(), ctx.cli.run(['stop', root])]);
    }
  });
});

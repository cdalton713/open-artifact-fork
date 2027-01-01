// End-to-end test of a type's page that shows another artifact live inside one of its elements (`use('embed')`), in
// Chrome: a real daemon (in this process, from source, in a temporary home), a doc of three tabs, and the synthetic
// type e2e/fixtures/story-desk, whose page shows the doc that its artifact's content.json names.
//
// The desk picks the doc's tab through the embed's input, so the doc changes tab without loading again and leaves its
// own tab list out; the doc tells the desk its length as the person types; and the desk reads the doc's tabs and their
// words without showing it (`use('artifacts')`), which a copy that declares only `embed` may not.
//
// With the writing tools asked for, the doc is a place to write for long: the line being written keeps clear of the
// toolbar, and a chapter left for another is returned to where it was.
//
// The type declares `embed`; a copy of it that does not gets none. What keeps an embed safe on a page keeps it safe
// here: a desk does not show itself, a desk shown inside a page shows nothing, and a type somebody else wrote (one of a
// project not trusted yet) is kept from framing anything, and from reading the person's other artifacts.
//
// Frames, from the top: the desk's Shell, its inner shell, the desk; inside the desk, the doc's Shell and the doc.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 120000 };
const FIXTURE = path.join(fixtures, 'story-desk');
/** In a page's own frame (a desk, or a page artifact). */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";
const IN_DESK = `(${IN_PAGE} && document.title === 'Story desk')`;
/** In the doc's own frame. */
const IN_DOC = "location.hostname.startsWith('docs.')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html'))) return 'the Shell is not built (npm run build)';
  return fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html')) ? false : 'docs is not built (npm run build)';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The fixture type under `root` as `id`; `declares`: the capabilities its page declares. */
function placeType(root, id, declares = { embed: {}, artifacts: {} }) {
  const dir = path.join(root, id);
  fs.cpSync(FIXTURE, dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'artifact-type.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), JSON.stringify({ ...manifest, slug: id, uid: `${manifest.uid.slice(0, -4)}${String(id.length).padStart(4, '0')}`, intents: [id] }, null, 2));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace('name: story-desk', `name: ${id}`));
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  fs.writeFileSync(path.join(dir, 'index.html'), html.replace('var key = "story-desk";', `var key = ${JSON.stringify(id)};`).replace('var capabilities = { "embed": {}, "artifacts": {} };', `var capabilities = ${JSON.stringify(declares)};`));
  return dir;
}

const chapter = (name, lines = 14) => `# ${name}\n\n${Array.from({ length: lines }, (_, at) => `${name}, line ${at + 1}: the rain had stopped and the lamps came on along the quay.`).join('\n\n')}`;

describe("a type's page that embeds a doc", { skip: skip() }, () => {
  const ctx = {};
  const call = async (args, caller = ctx.caller) => {
    const out = await ctx.daemon.tools.call('Artifact', { action: 'publish', open: 'never', ...args }, caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** An artifact of `type`, with its files. */
  const make = async (type, title, files, caller) => {
    const made = await call({ type_url: `open-artifacts://type/${type}`, title, ...(type === 'page' ? { capabilities: {} } : {}) }, caller);
    if (files) await call({ url: made.url, files }, caller);
    const record = ctx.daemon.store.require(made.url);
    return { url: made.url, id: record.id, root: record.root };
  };
  const all = async (page, expression) => (await page.evaluateAll(`(() => { try { return (${expression}); } catch { return undefined; } })()`).catch(() => [])).filter(v => v !== undefined && v !== null && v !== false);
  const inDesk = async (page, expression) => (await all(page, `${IN_DESK} ? (${expression}) : undefined`))[0];
  const inDoc = (page, expression) => all(page, `${IN_DOC} ? (${expression}) : undefined`);
  async function until(fn, ms = 30000) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if ((Array.isArray(value) ? value.length : value) || Date.now() > end) return value;
      await sleep(150);
    }
  }
  const open = (id, ready = `${IN_DESK} && document.body.dataset.ready === 'yes'`) => ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready, ignore: [/favicon\.ico/] });
  /** How many buttons the doc's own tab list has. */
  const picker = page => inDoc(page, "document.querySelectorAll('[data-doc-page-card=\"tabs\"] button').length").then(found => found[0] ?? 0);
  /** The text of the doc a desk shows, once it is there. */
  const docText = page => until(async () => (await inDoc(page, "document.querySelector('.ProseMirror')?.textContent"))[0]);

  before(async () => {
    const tmp = tmpDir('type-embed');
    ctx.workspace = path.join(tmp, 'workspace');
    ctx.project = path.join(tmp, 'project');
    ctx.types = path.join(tmp, 'types');
    fs.mkdirSync(ctx.workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: ctx.types,
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    placeType(ctx.types, 'story-desk');
    placeType(ctx.types, 'story-plain', {});
    placeType(ctx.types, 'story-shows', { embed: {} });
    // A type of a project the person has not trusted: somebody else's code, which runs restricted.
    placeType(path.join(ctx.project, '.agents', 'artifact-types'), 'story-guest');
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    const { birth, runCall } = await import('../packages/type-server/src/docs/calls.ts');
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-type-embed', workspace: ctx.workspace };

    const owner = { id: 'owner', name: 'Owner' };
    const doc = await make('docs', 'Volume one');
    const dir = docDirOf(doc.root);
    const made = birth(dir, { name: 'Volume one', doc: { markdown: chapter('Chapter one') } }, owner);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const added = runCall(DocStore.open(dir), { tool: 'batch', batch: ['Chapter two', 'Chapter three'].flatMap((name, at) => [
      { $lid: `t${at}`, verb: 'create', object: 'file', payload: { name } },
      { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: `$lid:t${at}` }, markdown: chapter(name) } },
    ]) }, owner);
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const store = DocStore.open(dir);
    ctx.doc = { ...doc, tabs: store.tabIds().map(id => ({ id, name: store.tab(id).name })) };
    assert.equal(ctx.doc.tabs.length, 3);
    ctx.browser = await launch({ width: 1200, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('shows the doc live at the tab its link names, and the person writes in it there', T, async () => {
    const desk = await make('story-desk', 'Desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[1].id }) });
    const page = await open(desk.id);
    try {
      assert.equal(await inDesk(page, 'window.desk.embed'), 'granted');
      assert.ok(await until(() => inDesk(page, "window.desk.status?.status === 'live'")), `the embed goes live: ${JSON.stringify(await inDesk(page, 'window.desk.status'))}`);
      const text = await docText(page);
      assert.ok(text?.startsWith('Chapter two'), `the doc opens at the second tab: ${text?.slice(0, 40)}`);
      assert.equal(await inDesk(page, "document.getElementById('words').getBoundingClientRect().height"), 0, "the element's own words are not shown while the doc is");
      // The doc keeps the height the desk gave it, and scrolls inside it.
      const box = (await inDoc(page, "(() => { const pane = document.querySelector('[data-doc-scroll]'); return { page: document.documentElement.scrollHeight - innerHeight, pane: pane.scrollHeight - pane.clientHeight }; })()"))[0];
      assert.ok(box.page <= 1 && box.pane > 100, `the text scrolls in its own pane: ${JSON.stringify(box)}`);
      // The person clicks into the text and types: the words are saved to the doc.
      await page.click(420, 320);
      await page.type('Written at the desk. ');
      assert.ok(await until(async () => (await docText(page))?.includes('Written at the desk.')), 'the words show in the doc');
      const file = path.join(ctx.doc.root, 'doc', 'tabs', `${ctx.doc.tabs[1].id}.json`);
      assert.ok(await until(() => fs.readFileSync(file, 'utf8').includes('Written at the desk.')), 'the doc on disk has what was typed');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('changes tab when the desk names another in the input, without loading the doc again, and hides the doc’s own tab list', T, async () => {
    const desk = await make('story-desk', 'Switching desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id }) });
    const page = await open(desk.id);
    try {
      assert.ok((await docText(page))?.startsWith('Chapter one'), 'the doc opens at the tab its link names');
      // The desk names the tab in the input: its own list is the list, and the doc shows none.
      assert.equal(await picker(page), 0, "the doc's own tab list is left out");
      await inDoc(page, "(window.__sameLoad = 'yes')");
      // A real chapter button of the desk.
      assert.ok(await until(() => inDesk(page, `!!document.querySelector('[data-tab="${ctx.doc.tabs[2].id}"]')`)), 'the desk lists the chapters');
      await inDesk(page, `(document.querySelector('[data-tab="${ctx.doc.tabs[2].id}"]').click(), true)`);
      assert.ok(await until(async () => (await docText(page))?.startsWith('Chapter three')), 'the doc shows the third tab');
      assert.deepEqual(await inDoc(page, 'window.__sameLoad'), ['yes'], 'the doc did not load again');
      assert.equal(await picker(page), 0);
      // And back, still the same load.
      await inDesk(page, `(window.desk.show(${JSON.stringify(ctx.doc.tabs[1].id)}), true)`);
      assert.ok(await until(async () => (await docText(page))?.startsWith('Chapter two')), 'the doc shows the second tab');
      assert.deepEqual(await inDoc(page, 'window.__sameLoad'), ['yes']);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('tells the desk the length of the tab and of the doc as the person types, and that the words are saved', T, async () => {
    const other = await make('docs', 'Counted');
    const { birth, runCall } = await import('../packages/type-server/src/docs/calls.ts');
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const owner = { id: 'owner', name: 'Owner' };
    assert.equal(birth(docDirOf(other.root), { name: 'Counted', doc: { markdown: '# 第一章\n\n天亮了。' } }, owner).status, 200);
    assert.equal(runCall(DocStore.open(docDirOf(other.root)), { tool: 'batch', batch: [
      { $lid: 'two', verb: 'create', object: 'file', payload: { name: 'Two' } },
      { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:two' }, markdown: 'Four plain English words.' } },
    ] }, owner).status, 200);
    const tabs = DocStore.open(docDirOf(other.root)).tabIds();
    const desk = await make('story-desk', 'Counting desk', { 'content.json': JSON.stringify({ doc: other.id, tab: tabs[0] }) });
    const page = await open(desk.id);
    try {
      const told = () => inDesk(page, 'window.desk.told');
      // 第一章 is three and 天亮了。 four; the other tab has four words.
      assert.ok(await until(async () => (await told())?.documentWords === 11), `the doc tells its length: ${JSON.stringify(await told())}`);
      assert.deepEqual({ ...(await told()), rev: 0 }, { tab: tabs[0], words: 7, documentWords: 11, rev: 0, saved: true, state: 'saved' });
      await page.click(420, 200);
      await page.press('End');
      await page.type('风停了，he said so.');
      // 风停了， is four, "he said so." three.
      assert.ok(await until(async () => (await told())?.words === 14), `the count follows the typing: ${JSON.stringify(await told())}`);
      assert.ok(await until(async () => { const now = await told(); return now?.saved === true && now.documentWords === 18; }), `the whole doc's count follows, and it is saved: ${JSON.stringify(await told())}`);
      // The desk draws them.
      assert.ok(await until(() => inDesk(page, "document.getElementById('total').textContent.startsWith('18') && document.getElementById('saved').textContent === 'Saved'")), 'the desk shows the doc’s length');
      const file = path.join(other.root, 'doc', 'tabs', `${tabs[0]}.json`);
      assert.ok(await until(() => fs.readFileSync(file, 'utf8').includes('风停了')), 'the doc on disk has what was typed');
      // A message never says more than the doc shows: the tab, two counts, a rev, the save state.
      const messages = await inDesk(page, 'window.desk.messages');
      assert.ok(messages.length >= 2 && messages.every(message => Object.keys(message).join() === 'doc' && Object.keys(message.doc).sort().join() === 'documentWords,rev,saved,state,tab,words'), JSON.stringify(messages.slice(-2)));
      // The doc goes to its other tab by itself, as a link in its text does: the desk hears of it, and its list can
      // still name the first tab, which is the one its input named last.
      await inDoc(page, `(location.hash = '#${tabs[1]}', true)`);
      assert.ok(await until(() => inDesk(page, `window.desk.told?.tab === ${JSON.stringify(tabs[1])}`)), 'the doc tells the desk the tab it went to');
      assert.equal(await inDesk(page, `document.querySelector('[data-tab="${tabs[1]}"]').getAttribute('aria-current')`), 'true');
      await inDesk(page, `(document.querySelector('[data-tab="${tabs[0]}"]').click(), true)`);
      assert.ok(await until(async () => (await docText(page))?.startsWith('第一章')), 'the desk brings the doc back to the first tab');
      assert.ok(await until(() => inDesk(page, `window.desk.told?.tab === ${JSON.stringify(tabs[0])}`)));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('is a place to write for long: the line being written stays in sight, and a chapter left is returned to where it was', T, async () => {
    const other = await make('docs', 'Long');
    const { birth, runCall } = await import('../packages/type-server/src/docs/calls.ts');
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const owner = { id: 'owner', name: 'Owner' };
    assert.equal(birth(docDirOf(other.root), { name: 'Long', doc: { markdown: chapter('Long one', 30) } }, owner).status, 200);
    assert.equal(runCall(DocStore.open(docDirOf(other.root)), { tool: 'batch', batch: [
      { $lid: 'two', verb: 'create', object: 'file', payload: { name: 'Two' } },
      { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:two' }, markdown: chapter('Long two', 30) } },
    ] }, owner).status, 200);
    const tabs = DocStore.open(docDirOf(other.root)).tabIds();
    const desk = await make('story-desk', 'Long desk', { 'content.json': JSON.stringify({ doc: other.id }) });
    const page = await open(desk.id);
    try {
      assert.ok((await docText(page))?.startsWith('Long one'), 'the desk opens the doc at its first tab');
      const where = async () => (await inDoc(page, `(() => {
        const pane = document.querySelector('[data-doc-scroll]');
        const range = getSelection().rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : null;
        return { page: document.documentElement.scrollTop, top: Math.round(pane.scrollTop), caret: range && Math.round(range.bottom), foot: Math.round(document.querySelector('[data-doc-foot]').getBoundingClientRect().top), text: Math.round(document.querySelector('.ProseMirror').getBoundingClientRect().top), bar: Math.round(document.querySelector('[data-doc-page-card="view"]').getBoundingClientRect().bottom) };
      })()`))[0];
      assert.ok(await until(() => inDoc(page, "!!document.querySelector('[data-doc-foot]') && document.querySelector('[data-doc-saved]')?.dataset.docSaved === 'saved'")), 'the writing tools show: the toolbar, and that the words are saved');
      const start = await where();
      assert.ok(start.text >= start.bar, `the mode and the save state have room above the text: ${JSON.stringify(start)}`);
      // The person writes on at the end of the chapter, by the keyboard and through an input method.
      await page.click(420, 320);
      await page.press('End', { meta: true, commands: ['moveToEndOfDocument'] });
      for (let line = 0; line < 12; line++) {
        await page.press('Enter');
        if (line % 4 === 0) await page.typeIme('风从渡口吹来，船还没有到。');
        else await page.type(`Line ${line + 1} of what is written tonight, and the lamps came on along the quay. `);
        const at = await where();
        assert.ok(at.caret !== null && at.caret <= at.foot && at.page === 0, `line ${line + 1} is written above the toolbar, in the doc's own pane: ${JSON.stringify(at)}`);
      }
      const written = await where();
      assert.ok(written.top > 300, `the pane scrolled with the writing: ${JSON.stringify(written)}`);
      assert.ok(await until(async () => (await docText(page))?.includes('船还没有到。Line 2 of what')), 'the composed words and the typed ones are in the text');
      // Bold by its shortcut, and undone.
      await page.press('ArrowLeft', { shift: true, alt: true });
      await page.press('b', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
      assert.ok(await until(() => inDoc(page, "document.querySelectorAll('.ProseMirror strong').length === 1")), 'the shortcut makes the word bold');
      await page.press('z', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
      assert.ok(await until(() => inDoc(page, "document.querySelectorAll('.ProseMirror strong').length === 0")), 'and undo takes it back');
      // Another chapter and back: the text is where it was left.
      await inDesk(page, `(window.desk.show(${JSON.stringify(tabs[1])}), true)`);
      assert.ok(await until(async () => (await docText(page))?.startsWith('Long two')), 'the doc shows the second tab');
      assert.equal((await where()).top, 0);
      await inDesk(page, `(window.desk.show(${JSON.stringify(tabs[0])}), true)`);
      assert.ok(await until(async () => (await docText(page))?.startsWith('Long one')));
      assert.ok(await until(async () => Math.abs((await where()).top - written.top) <= 2), `the first tab is back where it was: ${JSON.stringify([written.top, (await where()).top])}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('reads the doc’s tabs and their words without showing it, and hears of a change', T, async () => {
    const reader = await make('page', 'Reader', { 'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reader</title></head>
<body><p id="state">Reading…</p>
<script>(async () => {
  const artifacts = await window.openArtifacts.use('artifacts');
  window.read = { granted: !!artifacts, seen: [] };
  if (artifacts) {
    window.read.info = await artifacts.info(${JSON.stringify(ctx.doc.id)});
    window.read.missing = await artifacts.info('art_nothinghere001').then(() => 'found', (error) => error.name + ':' + error.code);
    window.read.stop = artifacts.watch(${JSON.stringify(ctx.doc.id)}, (info) => window.read.seen.push(info), { every: 1000 });
  }
  document.body.dataset.ready = 'yes';
})();</script></body></html>` });
    await call({ url: reader.url, capabilities: { artifacts: true } });
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${reader.id}`, { ready: `${IN_PAGE} && document.body.dataset.ready === 'yes'`, ignore: [/favicon\.ico/] });
    try {
      const read = expression => all(page, `${IN_PAGE} ? (${expression}) : undefined`).then(found => found[0]);
      assert.equal(await read('window.read.granted'), true);
      const info = await read('window.read.info');
      assert.deepEqual({ id: info.id, type: info.type, title: info.title }, { id: ctx.doc.id, type: 'docs', title: 'Volume one' });
      assert.deepEqual(info.parts.map(part => [part.id, part.name]), ctx.doc.tabs.map(tab => [tab.id, tab.name]));
      assert.ok(info.parts.every(part => part.words > 100 && part.rev >= 1) && info.words === info.parts.reduce((sum, part) => sum + part.words, 0), JSON.stringify(info));
      assert.ok(info.version && !Number.isNaN(Date.parse(info.updated)), JSON.stringify(info));
      assert.equal(await read('window.read.missing'), 'ArtifactsError:not_found');
      assert.equal((await inDoc(page, 'true')).length, 0, 'the doc is read, not shown');
      // Somebody writes in the doc (its agent, here): the page hears of it at its next look.
      assert.ok(await until(() => read('window.read.seen.length === 1')), 'the watch tells the outline once at first');
      const written = await ctx.daemon.tools.call('Artifact', { action: 'call', url: ctx.doc.url, name: 'update', args: { call: { ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown: 'Six more words at the end.' } }] } } } }, ctx.caller);
      assert.equal(written.error, undefined, JSON.stringify(written));
      assert.ok(await until(() => read('window.read.seen.length === 2')), 'the watch tells the change');
      const [before, now] = await read('window.read.seen');
      assert.notEqual(now.version, before.version);
      assert.equal(now.words, before.words + 6);
      assert.equal(now.parts[0].words, before.parts[0].words + 6);
      assert.ok(now.parts[0].rev > before.parts[0].rev && now.parts[1].rev === before.parts[1].rev);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('gives a type that declares only embed no reading of other artifacts: its desk still shows the doc', T, async () => {
    const desk = await make('story-shows', 'Showing desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id }) });
    const page = await open(desk.id, `${IN_PAGE} && document.body.dataset.ready === 'yes'`);
    try {
      const inIt = expression => all(page, `${IN_PAGE} ? (${expression}) : undefined`).then(found => found[0]);
      assert.deepEqual(await inIt('[window.desk.embed, window.desk.artifacts]'), ['granted', 'none']);
      assert.ok((await docText(page))?.startsWith('Chapter'), 'the doc shows');
      // It names no tab, so the doc keeps its own tab list.
      assert.ok(await until(async () => (await picker(page)) > 0), 'the doc has its own tab list');
      assert.equal(await inIt("document.querySelectorAll('#chapters button').length"), 0, 'the desk lists no chapters');
    } finally {
      await page.close();
    }
  });

  it('gives a type that does not declare embed none', T, async () => {
    const desk = await make('story-plain', 'Plain desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id }) });
    const page = await open(desk.id, `${IN_PAGE} && document.body.dataset.ready === 'yes'`);
    try {
      assert.equal((await all(page, `${IN_PAGE} ? window.desk.embed : undefined`))[0], 'none');
      assert.equal((await inDoc(page, 'true')).length, 0, 'no doc runs in it');
      assert.ok((await all(page, `${IN_PAGE} ? document.getElementById('words').getBoundingClientRect().height : undefined`))[0] > 0, "the element's own words show");
    } finally {
      await page.close();
    }
  });

  it('does not show itself, nor anything while a page shows it', T, async () => {
    const self = await make('story-desk', 'Mirror');
    await call({ url: self.url, files: { 'content.json': JSON.stringify({ doc: self.id }) } });
    const mirror = await open(self.id);
    try {
      assert.deepEqual(await until(() => inDesk(mirror, "window.desk.status?.status === 'blocked' && window.desk.status")), { status: 'blocked', reason: 'self' });
    } finally {
      await mirror.close();
    }
    // A page shows a desk: the desk inside it is told that it is embedded, and embeds nothing.
    const desk = await make('story-desk', 'Inner desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id }) });
    const outer = await make('page', 'Outer', { 'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Outer</title></head>
<body><div id="desk" style="height:600px"><p>The desk.</p></div>
<script>(async () => { const embed = await window.openArtifacts.use('embed'); window.view = await embed.render(document.getElementById('desk'), { slug: ${JSON.stringify(desk.id)} }); })();</script></body></html>` });
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${outer.id}`, { ready: `${IN_DESK} && document.body.dataset.ready === 'yes'`, ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(await until(() => inDesk(page, "window.desk.status?.status === 'blocked' && window.desk.status")), { status: 'blocked', reason: 'nested' });
      assert.equal((await inDoc(page, 'true')).length, 0, 'no doc runs inside the embedded desk');
    } finally {
      await page.close();
    }
  });

  it("keeps a type somebody else wrote from framing the doc: its element's own words show", T, async () => {
    const caller = { harness: 'dsh', session: 'e2e-type-embed-project', workspace: ctx.project };
    const desk = await make('story-guest', 'Guest desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id }) }, caller);
    const page = await open(desk.id, `${IN_PAGE} && document.body.dataset.ready === 'yes'`);
    try {
      const status = await until(() => all(page, `${IN_PAGE} && window.desk.status?.status === 'fallback' ? window.desk.status : undefined`));
      assert.deepEqual(status[0], { status: 'fallback', reason: 'unsupported', cause: 'csp' });
      // Nor does it read the person's other artifacts, though it declares `artifacts`.
      assert.equal((await all(page, `${IN_PAGE} ? window.desk.artifacts : undefined`))[0], 'none');
      assert.equal((await inDoc(page, 'true')).length, 0, 'no doc runs in it');
      assert.ok((await all(page, `${IN_PAGE} ? document.getElementById('words').getBoundingClientRect().height : undefined`))[0] > 0, "the element's own words show");
    } finally {
      await page.close();
    }
  });
});

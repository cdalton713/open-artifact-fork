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
      // Of the seven, 。 is the one punctuation mark.
      assert.deepEqual({ ...(await told()), rev: 0 }, { tab: tabs[0], words: 7, documentWords: 11, punctuation: 1, documentPunctuation: 1, rev: 0, saved: true, state: 'saved' });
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
      // A message never says more than the doc shows: the tab, its counts, a rev, the save state.
      const messages = await inDesk(page, 'window.desk.messages');
      assert.ok(messages.length >= 2 && messages.every(message => Object.keys(message).join() === 'doc' && Object.keys(message.doc).sort().join() === 'documentPunctuation,documentWords,punctuation,rev,saved,state,tab,words'), JSON.stringify(messages.slice(-2)));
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

  it('says the desk’s mark back in what it tells, opens the tab again for a new mark, and says when the tab asked for is not there', T, async () => {
    const desk = await make('story-desk', 'Asking desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id }) });
    const page = await open(desk.id);
    const [one, two] = ctx.doc.tabs.map(tab => tab.id);
    try {
      const told = () => inDesk(page, 'window.desk.told');
      assert.ok(await until(async () => (await told())?.tab === one), 'the doc tells the desk the tab it opened at');
      assert.equal((await told()).asked, undefined, 'no mark was given yet');
      await inDesk(page, `(window.desk.ask(${JSON.stringify(two)}, 'to-two'), true)`);
      assert.ok(await until(async () => { const now = await told(); return now?.asked === 'to-two' && now.tab === two; }), `what it tells after the asking has the mark: ${JSON.stringify(await told())}`);
      // No message with the mark names the tab left behind.
      const marked = (await inDesk(page, 'window.desk.messages')).filter(message => message.doc?.asked === 'to-two');
      assert.ok(marked.length > 0 && marked.every(message => message.doc.tab === two), JSON.stringify(marked));
      // The person goes to another tab by a link; the desk asks for the same tab again with a new mark.
      await inDoc(page, `(location.hash = '#${one}', true)`);
      assert.ok(await until(async () => (await told())?.tab === one));
      await inDesk(page, `(window.desk.ask(${JSON.stringify(two)}, 2), true)`);
      assert.ok(await until(async () => { const now = await told(); return now?.asked === 2 && now.tab === two; }), 'a new mark opens the tab the input before named already');
      assert.ok((await docText(page))?.startsWith('Chapter two'));
      // A tab the doc does not have: it stays where it is and says which tab is missing, for an id and for other words.
      for (const [gone, mark] of [['0badc0de-0000', 3], ['no-such-tab', 4]]) {
        await inDesk(page, `(window.desk.ask(${JSON.stringify(gone)}, ${mark}), true)`);
        assert.ok(await until(async () => (await told())?.asked === mark), `the doc answers the asking for ${gone}`);
        assert.deepEqual([(await told()).missing, (await told()).tab], [gone, two], JSON.stringify(await told()));
        assert.ok((await docText(page))?.startsWith('Chapter two'), 'the doc stays at the tab it shows');
      }
      await inDesk(page, `(window.desk.ask(${JSON.stringify(one)}, 5), true)`);
      assert.ok(await until(async () => { const now = await told(); return now?.asked === 5 && now.tab === one && now.missing === undefined; }), 'a tab it has clears what was missing');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('says at once which tab is missing when the desk opens the doc at a tab it does not have', T, async () => {
    const desk = await make('story-desk', 'Lost chapter desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: '0badc0de-0000' }) });
    const page = await open(desk.id);
    try {
      const told = () => inDesk(page, 'window.desk.told');
      assert.ok(await until(async () => (await told())?.missing === '0badc0de-0000'), `the first thing told names the missing tab: ${JSON.stringify(await told())}`);
      assert.equal((await told()).tab, ctx.doc.tabs[0].id, 'the doc shows its first tab');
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

  it('goes to the heading the desk names, and tells the tab’s headings, the length under each and the one the cursor is under', T, async () => {
    const other = await make('docs', 'Scenes');
    const { birth, runCall } = await import('../packages/type-server/src/docs/calls.ts');
    const { DocStore, docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const owner = { id: 'owner', name: 'Owner' };
    const lines = (name, count) => Array.from({ length: count }, (_, at) => `${name}, line ${at + 1}: the rain had stopped and the lamps came on along the quay.`).join('\n\n');
    const scenes = (name, inner) => [`# ${name}`, lines(`${name} opens`, 3), ...['one', 'two', 'three'].flatMap(scene => [`## ${name} scene ${scene}`, lines(`Scene ${scene}`, 10), ...(inner && scene === 'two' ? [`### ${name} inner beat`, lines('The beat', 6)] : [])])].join('\n\n');
    assert.equal(birth(docDirOf(other.root), { name: 'Scenes', doc: { markdown: `前面的话。\n\n${scenes('Dusk', false)}` } }, owner).status, 200);
    assert.equal(runCall(DocStore.open(docDirOf(other.root)), { tool: 'batch', batch: [
      { $lid: 'two', verb: 'create', object: 'file', payload: { name: 'Two' } },
      { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:two' }, markdown: scenes('Dawn', true) } },
    ] }, owner).status, 200);
    const [one, two] = DocStore.open(docDirOf(other.root)).tabIds();
    const desk = await make('story-desk', 'Scene desk', { 'content.json': JSON.stringify({ doc: other.id, tab: one, headings: true }) });
    const page = await open(desk.id);
    try {
      const told = () => inDesk(page, 'window.desk.told');
      /** How far below the top of the doc's pane the heading with this id is drawn, whether the doc has the keyboard, and whether a fold hides it. */
      const drawn = async id => (await inDoc(page, `(() => {
        const pane = document.querySelector('[data-doc-scroll]');
        const heading = document.querySelector('[data-bid="${id}"]');
        return heading && pane ? { below: Math.round(heading.getBoundingClientRect().top - pane.getBoundingClientRect().top), top: Math.round(pane.scrollTop), focused: document.hasFocus(), folded: heading.classList.contains('doc-folded-away') } : null;
      })()`))[0];
      const atTop = async id => { const at = await drawn(id); return !!at && Math.abs(at.below) <= 2 && !at.folded; };

      // The headings of the tab shown, each with the length from it to the next; what stands before the first is the rest.
      assert.ok(await until(async () => (await told())?.headings?.length === 4), `the doc tells the tab's headings: ${JSON.stringify(await told())}`);
      const first = await told();
      // Their ids, levels and lengths, and not their words: a page may show a doc its author cannot read.
      assert.deepEqual(first.headings.map(heading => Object.keys(heading).sort().join()), Array(4).fill('id,level,punctuation,words'));
      assert.deepEqual(first.headings.map(heading => heading.level), [1, 2, 2, 2]);
      assert.ok(first.headings.every(heading => heading.words > 40 && heading.punctuation === 0 && typeof heading.id === 'string' && heading.id), JSON.stringify(first.headings));
      assert.equal(first.words - first.headings.reduce((sum, heading) => sum + heading.words, 0), 5, 'the five characters before the first heading');
      // `artifacts` reads the same headings of every tab without showing it.
      assert.ok(await until(() => inDesk(page, 'window.desk.info?.parts?.length === 2 && Array.isArray(window.desk.info.parts[1].headings)')), 'the outline carries each tab’s headings');
      const info = await inDesk(page, 'window.desk.info');
      const bare = headings => headings.map(({ id, level, words, punctuation }) => ({ id, level, words, punctuation }));
      assert.deepEqual(bare(info.parts[0].headings), first.headings);
      assert.deepEqual(info.parts[0].headings.map(heading => heading.text), ['Dusk', 'Dusk scene one', 'Dusk scene two', 'Dusk scene three']);
      assert.deepEqual(info.parts[1].headings.map(heading => [heading.level, heading.text]), [[1, 'Dawn'], [2, 'Dawn scene one'], [2, 'Dawn scene two'], [3, 'Dawn inner beat'], [2, 'Dawn scene three']]);
      assert.equal(info.parts[1].headings.reduce((sum, heading) => sum + heading.words, 0), info.parts[1].words, 'a tab that opens with a heading is all under its headings');
      const dawn = Object.fromEntries(info.parts[1].headings.map(heading => [heading.text, heading.id]));
      const dusk = Object.fromEntries(info.parts[0].headings.map(heading => [heading.text, heading.id]));

      // The person writes at the end of the first chapter; then the desk's list of scenes is used, and has the keyboard.
      await page.click(420, 320);
      await page.press('End', { meta: true, commands: ['moveToEndOfDocument'] });
      await page.type(' Written at the end.');
      assert.ok(await until(async () => (await told())?.heading === dusk['Dusk scene three']), `the heading the cursor is under follows the cursor: ${JSON.stringify((await told())?.heading)}`);
      assert.ok(await until(async () => (await told()).headings[3].words === first.headings[3].words + 4), 'and the length under it follows the typing');
      assert.ok(await until(async () => (await told()).saved === true));
      await page.click(1100, 500);
      assert.ok(await until(async () => (await drawn(dusk['Dusk scene three']))?.focused === false), 'the desk has the keyboard');

      // Another chapter and a scene of it, by the scene's id: the doc opens that tab at the heading, not at its top.
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(dawn['Dawn scene three'])}, 'to-three'), true)`);
      assert.ok(await until(async () => { const now = await told(); return now?.asked === 'to-three' && now.tab === two && now.heading === dawn['Dawn scene three']; }), `the doc went to the scene and says so: ${JSON.stringify(await told())}`);
      assert.ok(await until(() => atTop(dawn['Dawn scene three'])), `the heading is at the top of the pane: ${JSON.stringify(await drawn(dawn['Dawn scene three']))}`);
      assert.equal((await drawn(dawn['Dawn scene three'])).focused, false, 'the keyboard stays with the desk');
      assert.equal((await told()).missingHeading, undefined);
      assert.deepEqual((await told()).headings, bare(info.parts[1].headings));

      // Another heading of the tab shown; and by its place among the tab's headings.
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(dawn['Dawn scene one'])}), true)`);
      assert.ok(await until(async () => (await told()).heading === dawn['Dawn scene one'] && (await atTop(dawn['Dawn scene one']))), 'by its id');
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, 4), true)`);
      assert.ok(await until(async () => (await told()).heading === dawn['Dawn scene three'] && (await atTop(dawn['Dawn scene three']))), 'by its place');

      // A heading inside a folded section: the section opens.
      await inDoc(page, `(document.querySelector('[data-bid="${dawn['Dawn scene two']}"] .doc-fold-button').click(), true)`);
      assert.ok(await until(async () => (await drawn(dawn['Dawn inner beat']))?.folded === true), 'the section is folded');
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(dawn['Dawn inner beat'])}), true)`);
      assert.ok(await until(async () => (await told()).heading === dawn['Dawn inner beat'] && (await atTop(dawn['Dawn inner beat']))), `the fold opened and the doc went there: ${JSON.stringify(await drawn(dawn['Dawn inner beat']))}`);

      // The same heading said again goes nowhere; with another mark it does.
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, 0, 'top'), true)`);
      assert.ok(await until(async () => (await told()).asked === 'top' && (await atTop(dawn.Dawn))), 'to the first heading');
      await page.click(420, 320);
      await page.press('End', { meta: true, commands: ['moveToEndOfDocument'] });
      assert.ok(await until(async () => (await told()).heading === dawn['Dawn scene three']), 'the person went to the end');
      const end = (await drawn(dawn.Dawn)).top;
      assert.ok(end > 300, `the pane scrolled to the end: ${end}`);
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, 0, 'top'), true)`);
      await sleep(600);
      assert.equal((await drawn(dawn.Dawn)).top, end, 'the asking said again moves nothing');
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, 0, 'top-again'), true)`);
      assert.ok(await until(async () => (await told()).asked === 'top-again' && (await atTop(dawn.Dawn))), 'another mark is a new asking');

      // A heading the tab does not have: the doc stays, and says which one is missing. A heading's words are no
      // way to name it, so they find nothing either.
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(dawn['Dawn scene three'])}, 'back'), true)`);
      assert.ok(await until(async () => (await told()).asked === 'back' && (await atTop(dawn['Dawn scene three']))));
      const before = (await drawn(dawn.Dawn)).top;
      for (const [gone, mark] of [[dusk['Dusk scene one'], 'lost'], ['Dawn scene one', 'words'], [9, 'place']]) {
        await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(gone)}, ${JSON.stringify(mark)}), true)`);
        assert.ok(await until(async () => (await told()).asked === mark), 'the doc answers the asking');
        assert.deepEqual([(await told()).missingHeading, (await told()).tab, (await drawn(dawn.Dawn)).top], [gone, two, before], JSON.stringify(await told()));
      }
      // The person follows a link to the other chapter, and the desk's input follows the doc: no heading is looked
      // for in the tab it went to, and the text is left where that chapter was being written.
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, 1, 'scene'), true)`);
      assert.ok(await until(async () => (await told()).asked === 'scene' && (await atTop(dawn['Dawn scene one']))));
      await inDoc(page, `(location.hash = '#${one}', true)`);
      assert.ok(await until(async () => { const now = await told(); return now.tab === one && now.headings.length === 4; }), 'the doc went to the first chapter');
      await sleep(800);
      const left = await drawn(dusk['Dusk scene one']);
      assert.ok(left.below < -200, `the chapter is where it was left, at its end, not at its second heading: ${JSON.stringify(left)}`);
      assert.equal((await told()).missingHeading, undefined);
      await inDesk(page, `(window.desk.go(${JSON.stringify(two)}, ${JSON.stringify(dawn['Dawn scene three'])}, 'again'), true)`);
      assert.ok(await until(async () => (await told()).asked === 'again' && (await atTop(dawn['Dawn scene three']))));
      // A chapter chosen from the desk's list asks for no heading: nothing is missing, and the chapter is where it was left.
      await inDesk(page, `(window.desk.show(${JSON.stringify(one)}), true)`);
      assert.ok(await until(async () => { const now = await told(); return now.tab === one && now.missingHeading === undefined && now.headings.length === 4; }), JSON.stringify(await told()));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    // A desk that opens at a scene, and does not ask for the headings: the doc is there from the start, and tells none.
    const opener = await make('story-desk', 'Opening desk', { 'content.json': JSON.stringify({ doc: other.id, tab: two, heading: 2 }) });
    const opened = await open(opener.id);
    try {
      const at = () => inDoc(opened, `(() => {
        const pane = document.querySelector('[data-doc-scroll]');
        const heading = [...document.querySelectorAll('.doc-text > h2')].find(node => node.textContent.trim() === 'Dawn scene two');
        return heading && pane ? Math.round(heading.getBoundingClientRect().top - pane.getBoundingClientRect().top) : null;
      })()`).then(found => found[0]);
      assert.ok(await until(async () => { const below = await at(); return typeof below === 'number' && Math.abs(below) <= 2; }), `the doc opens at the scene: ${await at()}`);
      const now = await inDesk(opened, 'window.desk.told');
      assert.deepEqual(['headings' in now, 'heading' in now, 'missingHeading' in now], [false, false, false], JSON.stringify(now));
      assert.deepEqual(opened.problems, []);
    } finally {
      await opened.close();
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
      assert.ok(info.parts.every(part => Number.isInteger(part.punctuation)) && info.punctuation === info.parts.reduce((sum, part) => sum + part.punctuation, 0), 'and how many of the words are punctuation marks');
      // Each tab by its headings: these chapters open with their one heading, so all of the tab is under it.
      assert.deepEqual(info.parts.map(part => part.headings.map(heading => [heading.level, heading.text, heading.words])), info.parts.map((part, at) => [[1, `Chapter ${['one', 'two', 'three'][at]}`, part.words]]));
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

  it('tells a watcher once when the artifact cannot be read, and leaves Ask Agent out of the doc when the desk says it asks the agent itself', T, async () => {
    const desk = await make('story-desk', 'Quiet desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id, askAgent: false }) });
    const plain = await make('story-desk', 'Asking-agent desk', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id }) });
    const page = await open(desk.id);
    let other;
    const askButtons = target => inDoc(target, "[...document.querySelectorAll('[data-doc-foot] button')].filter(button => /Ask Agent/.test(button.textContent ?? '')).length");
    try {
      // A link that names nothing: the handler never hears, onError hears `not_found` once however often it looks.
      await inDesk(page, `(async () => {
        const artifacts = await window.openArtifacts.use('artifacts');
        window.lost = { seen: 0, errors: [] };
        window.lost.stop = artifacts.watch('art_nothinghere0001', () => window.lost.seen++, { every: 1000, onError: (error) => window.lost.errors.push([error.name, error.code]) });
        return true;
      })()`);
      assert.ok(await until(() => inDesk(page, 'window.lost.errors.length > 0')), 'onError hears the failed look');
      await new Promise(resolve => setTimeout(resolve, 2500));
      assert.deepEqual(await inDesk(page, '[window.lost.seen, window.lost.errors]'), [0, [['ArtifactsError', 'not_found']]], 'told once, not at every look');
      await inDesk(page, '(window.lost.stop(), true)');
      // The desk's own watch of the doc goes on without an error.
      assert.equal(await inDesk(page, 'String(window.desk.unread)'), 'undefined');
      // Both desks show the writing toolbar; only the one that did not ask otherwise has the doc's own Ask Agent.
      // (Opened now: a page out of sight does not look, so the watch above had to run in the page in front.)
      other = await open(plain.id);
      assert.ok(await until(() => inDoc(other, "!!document.querySelector('[data-doc-foot]')")) && await until(() => inDoc(page, "!!document.querySelector('[data-doc-foot]')")), 'the toolbar shows in both');
      assert.ok(await until(async () => (await askButtons(other))[0] === 1), 'a doc embedded for writing offers Ask Agent by itself');
      assert.deepEqual(await askButtons(page), [0], 'the desk that asks the agent itself has none in the doc');
      assert.deepEqual(page.problems.concat(other.problems), []);
    } finally {
      await page.close();
      await other?.close();
    }
  });

  it('hands the place in the address to the type\'s page, and keeps the address at the place the page goes to', T, async () => {
    const desk = await make('story-desk', 'Desk with places', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id }) });
    const ready = `${IN_DESK} && document.body.dataset.ready === 'yes'`;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${desk.id}#/chapters/2`, { ready, ignore: [/favicon\.ico/] });
    // The Shell's own document: the one at /a/<id>.
    const outer = () => all(page, "location.pathname.startsWith('/a/') ? location.hash : undefined").then(found => found[0] ?? '');
    try {
      // Opened at a place: the page's own address has it, as a page artifact's would.
      assert.equal(await until(() => inDesk(page, "location.hash === '#/chapters/2' && location.hash")), '#/chapters/2');
      // The page goes somewhere else: the address the person sees (and copies) follows.
      await inDesk(page, "(location.hash = '#outline', true)");
      assert.ok(await until(async () => (await outer()) === '#outline'), `the address follows the page: ${await outer()}`);
      // The address changes (a link, the back button): the page hears of it.
      await all(page, "location.pathname.startsWith('/a/') ? (location.hash = '#/chapters/5', true) : undefined");
      assert.ok(await until(() => inDesk(page, "location.hash === '#/chapters/5'")), 'the page goes where the address says');
      // A name the Shell keeps for itself is not a place of the page: the address then names none, as for a page artifact.
      await inDesk(page, "(location.hash = '#settings', true)");
      assert.ok(await until(async () => (await outer()) === '' || null), `no place: ${await outer()}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('opens another artifact in a new tab for a click, at the part the link names', T, async () => {
    const tab = ctx.doc.tabs[1].id;
    const desk = await make('story-desk', 'Desk that opens', { 'content.json': JSON.stringify({ doc: ctx.doc.id, tab: ctx.doc.tabs[0].id }) });
    const page = await open(desk.id);
    try {
      // What a link followed in a new tab would do, kept instead of done: the frame's shell follows links by a click on one.
      await page.evaluateAll("(window.__followed = [], HTMLAnchorElement.prototype.click = function () { window.__followed.push([this.href, this.target]); }, true)");
      const followed = async () => (await page.evaluateAll('window.__followed')).flat();
      // No click behind it: refused, and nothing opens.
      assert.equal(await inDesk(page, 'window.desk.openDoc()'), 'refused:not_permitted');
      assert.deepEqual(await followed(), []);
      // From a click: the doc's own address in the Shell, at the tab.
      const opened = (await page.evaluateAll(`${IN_DESK} ? window.desk.openDoc(${JSON.stringify(tab)}) : undefined`, { userGesture: true })).filter(Boolean)[0];
      assert.equal(opened, ctx.doc.id);
      assert.deepEqual(await followed(), [[`${ctx.daemon.origin}/a/${ctx.doc.id}#${tab}`, '_blank']]);
      // A link that names nothing.
      const missing = (await page.evaluateAll(`${IN_DESK} ? window.openArtifacts.use('artifacts').then(a => a.open('art_nothinghere0001')).then(() => 'opened', e => e.name + ':' + e.code) : undefined`, { userGesture: true })).filter(Boolean)[0];
      assert.equal(missing, 'ArtifactsError:not_found');
      assert.equal((await followed()).length, 1);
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

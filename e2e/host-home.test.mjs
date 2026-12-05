// End-to-end test of the cloud home page (`packages/shell/src/home`) on the real single-process host, in Chrome: what a
// person does there without an agent.
//
// The owner signs in with the address the host printed and lands on an empty home page. They press Upload and pick a
// zip of `test-artifacts/whiteboard/elements` (made by the type server's own archive code, the "Whole folder (.zip)"
// of the local Export tab): the file goes in through the page's file input (the chooser is intercepted, the file set
// with DevTools' `DOM.setFileInputFiles`, as a person picking it would), the page uploads it and opens the new
// artifact, whose framed page draws. A zip that is not an artifact gets the plain-words refusal.
//
// Then the trash: the card's menu (the library page's, as on the daemon's home page) moves the artifact to the trash,
// after asking; the Trash tab lists it with its type (the Artifacts
// panel it leaves takes no room while it goes); Restore brings it back to the list; it goes to the trash again and
// "Delete forever" asks first. The Node host answers that with 501
// until `removeArtifact` is wired there: the page then stops offering it and the artifact stays in the trash. A host
// that deletes it takes it out of the trash for good. The test accepts both and logs which it saw.
//
// Then the Trash tab opened while a move to the trash is still on its way: the page's requests are held so that the
// trash list read before the move answers after the one read once it is done. The artifact stays in the trash view.
//
// Last, the search box and the filter menu: two more uploads, renamed and one pinned through the page's own API. Typing
// in the search box keeps the cards whose title has the words, Escape clears it; "Pinned" in Sort and filter keeps the
// pinned one; a search that leaves nothing says so, and Clear filters and Clear search bring all back.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { zipFolder } from './lib/cloudflare.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SAMPLE = path.join(repoRoot, 'test-artifacts', 'whiteboard', 'elements');
const TITLE = 'Whiteboard element test';

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The middle of the element `selector` (an expression) finds, scrolled into view; null when there is none. */
const centerOf = selector => `(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`;

/** Click the element `selector` finds with the real mouse, once it is there. */
async function clickOn(page, selector, what = selector) {
  assert.ok(await page.waitFor(selector, 15000), `nothing to click: ${what}`);
  const at = await page.evaluate(centerOf(selector));
  assert.ok(at, `nothing to click: ${what}`);
  await page.click(...at);
}

/** A button (or menu item, tab, link) by its text, in `scope`. */
const byText = (text, scope = 'document') => `[...${scope}.querySelectorAll('button,[role=menuitem],[role=tab],a')].reverse().find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}) && e.getClientRects().length)`;

/** The home page's card of artifact `id` (the library page's). */
const cardOf = id => `document.querySelector('[data-artifact="${id}"]')`;
/** Whether the card of artifact `id` is listed. */
const listed = id => `!!${cardOf(id)}`;

/** The card's More menu (its button shows while the mouse is over the card), then Move to trash and its confirmation. */
async function moveToTrash(page, id) {
  assert.ok(await page.waitFor(listed(id), 15000), 'the card is not listed');
  await page.hover(...(await page.evaluate(centerOf(cardOf(id)))));
  await clickOn(page, `${cardOf(id)}?.querySelector('.oa-actions .oa-act[aria-haspopup=menu]')`, "the card's menu");
  await clickOn(page, byText('Move to trash', "document.querySelector('.oa-menu')"), 'Move to trash');
  await clickOn(page, "document.querySelector('.oa-dialog button[data-danger=true]')", 'the confirmation');
}

/** Press Upload and pick `file`: the chooser is intercepted, and the file goes in through the page's own input. */
async function upload(page, file) {
  await page.cdp('Page.setInterceptFileChooserDialog', { enabled: true });
  await clickOn(page, byText('Upload'), 'Upload');
  const { result } = await page.cdp('Runtime.evaluate', { expression: "document.querySelector('input[type=file][data-home-upload]')" });
  assert.ok(result.objectId, 'the home page has no file input');
  await page.cdp('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
}

/** Problems every page here may have: no favicon on the host; the refused uploads and the 501 purge are expected. */
const IGNORE = [/favicon\.ico/, /HTTP (400|501): .*artifacts\.(import|purge)/, /HTTP 404: .*artifacts\.restore/];

describe('cloud home page in Chrome', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const dir = tmpDir('host-home');
    const port = await freePort();
    ctx.app = `http://localhost:${port}`;
    ctx.env = {
      ...process.env,
      OA_DATA_DIR: path.join(dir, 'data'),
      OA_PORT: String(port),
      OA_BIND: '127.0.0.1',
      OA_APP_ORIGIN: ctx.app,
      OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
    };
    delete ctx.env.OA_OWNER_KEY;
    delete ctx.env.OA_SIGNING_KEYS;

    // The zips: the whiteboard sample as the Export tab makes it, and a folder that is no artifact.
    ctx.zip = path.join(dir, 'Whiteboard element test.zip');
    fs.writeFileSync(ctx.zip, await zipFolder(SAMPLE));
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(notes);
    fs.writeFileSync(path.join(notes, 'readme.txt'), 'Just some notes, not an artifact.\n');
    ctx.notArtifact = path.join(dir, 'notes.zip');
    fs.writeFileSync(ctx.notArtifact, await zipFolder(notes));

    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    ctx.signIn = signIn();
    assert.ok(ctx.signIn, `the host printed no sign-in address:\n${ctx.log}`);
    ctx.browser = await launch();
  });

  after(async () => {
    await ctx.browser?.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp();
  });

  it('uploads an artifact zip and opens it; a zip that is not one is refused in plain words', T, async () => {
    const { browser, app } = ctx;
    const page = await browser.load(ctx.signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(page, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${app}/`)} && !!document.querySelector('input[data-home-upload]')`, 20000), `no home page with Upload: ${await page.evaluate('location.href + "\\n" + document.body.innerText.slice(0, 400)')}`);

    // 1. Upload → the Shell of the new artifact, its page drawn on its content origin.
    await upload(page, ctx.zip);
    assert.ok(await page.waitFor("/^\\/a\\/art_[0-9a-z]+$/.test(location.pathname)", 30000), `the upload did not open the artifact: ${await page.evaluate('location.href + "\\n" + document.body.innerText.slice(0, 400)')}`);
    ctx.id = await page.evaluate('location.pathname.slice(3)');
    assert.ok(await page.waitFor("location.hostname.endsWith('.content.localhost') && document.getElementById('root')?.childElementCount > 0", 30000), 'the uploaded whiteboard did not draw');
    assert.ok(await page.waitFor(`document.title.includes(${JSON.stringify(TITLE)}) || document.body.innerText.includes(${JSON.stringify(TITLE)})`, 15000), 'the Shell does not show the uploaded title');

    // 2. Home again: the artifact is listed; a zip that is no artifact is refused with the words a person can act on.
    const home = await browser.load(`${app}/`, { ready: listed(ctx.id), ignore: IGNORE });
    await upload(home, ctx.notArtifact);
    assert.ok(await home.waitFor("!!document.querySelector('[data-home-upload-error]')", 20000), 'no refusal shown');
    const said = await home.evaluate("document.querySelector('[data-home-upload-error]').innerText");
    assert.match(said, /That zip is not an Open Artifacts folder\. Use “Whole folder \(\.zip\)” from an artifact’s Export tab\./);
    assert.equal(await home.evaluate('location.pathname'), '/');
    // Dismissed, it goes.
    await clickOn(home, "document.querySelector('[data-home-upload-error] button[aria-label=Dismiss]')", 'Dismiss');
    assert.ok(await home.waitFor("!document.querySelector('[data-home-upload-error]')", 5000));
    ctx.home = home;
    for (const p of [page, home]) assert.deepEqual(p.problems, []);
    await page.close();
  });

  it('moves it to the trash, lists it there, restores it, and asks before deleting it forever', T, async () => {
    const { home, id } = ctx;
    assert.ok(home && id, 'the upload case did not run');

    // 1. The card's menu → Move to trash, which asks first: the card goes, the notice (with Undo) says where it went.
    await moveToTrash(home, id);
    assert.ok(await home.waitFor(`!${listed(id)}`, 10000), 'the card is still listed');
    assert.ok(await home.waitFor(`[...document.querySelectorAll('.oa-toast')].some(e => e.innerText.includes('to the trash') && !!e.querySelector('.oa-toast-undo'))`, 5000), 'no "moved to the trash" notice with Undo');

    // 2. Trash: listed with its type. The Artifacts panel it leaves never stays in the page above it while it goes
    // (it did for a frame or two, longer under load: the Trash panel showed lower, then moved up under the mouse).
    await home.evaluate(`(() => {
      window.__leaving = [];
      const seen = () => document.querySelectorAll('[role=tabpanel][data-ending-style]').forEach(p => window.__leaving.push(p.getBoundingClientRect().height));
      window.__leavingWatch = new MutationObserver(seen);
      window.__leavingWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ending-style'] });
      return true;
    })()`);
    await clickOn(home, byText('Trash'), 'the Trash tab');
    assert.ok(await home.waitFor(`!!document.querySelector('[data-home-trashed="${id}"]')`, 10000), 'the Trash tab does not list it');
    const leaving = await home.evaluate('window.__leavingWatch.disconnect(), window.__leaving');
    assert.ok(leaving.length > 0, 'the Artifacts panel was not seen leaving');
    assert.deepEqual(leaving.filter(h => h > 0), [], 'the Artifacts panel took room above the Trash panel while it went');
    const row = await home.evaluate(`document.querySelector('[data-home-trashed="${id}"]').innerText`);
    assert.match(row, new RegExp(TITLE));
    assert.match(row, /Whiteboard/);

    // 3. Restore: out of the trash, back in the list.
    await clickOn(home, byText('Restore', `document.querySelector('[data-home-trashed="${id}"]')`), 'Restore');
    assert.ok(await home.waitFor(`!document.querySelector('[data-home-trashed="${id}"]')`, 10000), 'still in the trash after Restore');
    await clickOn(home, byText('Artifacts'), 'the Artifacts tab');
    assert.ok(await home.waitFor(listed(id), 10000), 'not back in the list after Restore');

    // 4. Trash again, then Delete forever: a confirmation that says it cannot be undone and who loses it.
    await moveToTrash(home, id);
    assert.ok(await home.waitFor(`!${listed(id)}`, 10000));
    await clickOn(home, byText('Trash'), 'the Trash tab');
    await clickOn(home, byText('Delete forever', `document.querySelector('[data-home-trashed="${id}"]')`), 'Delete forever');
    // (Toasts are dialogs too: the confirmation is the one with a Delete forever button.)
    const CONFIRM = "[...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Delete forever'))";
    assert.ok(await home.waitFor(`!!${CONFIRM}`, 5000), 'no confirmation');
    const dialog = await home.evaluate(`${CONFIRM}.innerText`);
    assert.match(dialog, /cannot be undone/);
    assert.match(dialog, /everyone it was shared with loses access/);
    await clickOn(home, byText('Delete forever', CONFIRM), 'the confirmation');

    // 5. Either the host deleted it (gone from the trash), or it cannot (501): the action goes, the artifact stays.
    let seen = null;
    assert.ok(
      await until(async () => {
        const state = await home.evaluate(`(() => { const row = document.querySelector('[data-home-trashed="${id}"]'); if (!row) return 'purged'; return [...row.querySelectorAll('button')].some(b => b.textContent.includes('Delete forever')) ? null : 'unsupported'; })()`);
        seen = state;
        return state;
      }, 10000),
      'Delete forever neither deleted it nor went away',
    );
    console.log(`# Delete forever on the Node host: ${seen === 'purged' ? 'deleted for good (purge is wired)' : '501, the action is no longer offered and the artifact stays in the trash'}`);
    if (seen === 'purged') {
      // Gone for good: not in the trash any more, and not restorable.
      const after = await home.evaluate(`fetch('/api/open-artifacts.artifacts?trashed=1').then(r => r.json()).then(o => o.artifacts.map(a => a.id))`);
      assert.ok(!after.includes(id), `still in the trash list: ${after}`);
      const restore = await home.evaluate(`fetch('/api/open-artifacts.artifacts.restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ${JSON.stringify(id)} }) }).then(r => r.status)`);
      assert.equal(restore, 404);
    }
    if (seen === 'unsupported') {
      // Nothing claims it was deleted; it can still be restored.
      assert.ok(!(await home.evaluate("document.body.innerText")).includes(`Deleted "${TITLE}" forever`), 'a message claims it was deleted');
      assert.ok(await home.evaluate(`[...document.querySelector('[data-home-trashed="${id}"]').querySelectorAll('button')].some(b => b.textContent.includes('Restore'))`));
    }
    assert.deepEqual(home.problems, []);
  });

  it('keeps an artifact just moved to the trash listed there when an older trash list answers last', T, async () => {
    const { browser, app } = ctx;
    assert.ok(ctx.home, 'the upload case did not run');
    await upload(ctx.home, ctx.zip);
    assert.ok(await ctx.home.waitFor("/^\\/a\\/art_[0-9a-z]+$/.test(location.pathname)", 30000), 'the upload did not open the artifact');
    const id = await ctx.home.evaluate('location.pathname.slice(3)');
    const home = await browser.load(`${app}/`, { ready: listed(id), ignore: IGNORE });

    // The page's requests, held until the test lets them go: the move to the trash before it is sent, and the trash
    // lists answered while the move is held (read before the move) once their answer is in. So the Trash tab's own
    // list, read before the move, arrives after the lists read once the move is done (a person on a slow link; under
    // load, the full e2e run). Library events may read the trash too: whatever is read after the move goes through.
    await home.evaluate(`(() => {
      const gate = (window.__gate = { moves: [], lists: [], holdMoves: false, holdLists: false, after: 0 });
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (gate.holdMoves && url.includes('artifacts.delete')) await new Promise(go => gate.moves.push(go));
        const held = gate.holdLists && url.includes('trashed=1');
        const answer = await real(input, init);
        if (held) await new Promise(go => gate.lists.push(go));
        else if (url.includes('trashed=1')) gate.after++;
        return answer;
      };
      return true;
    })()`);
    const ROW = `document.querySelector('[data-home-trashed="${id}"]')`;

    /** Move to trash, open Trash while the move is on its way, and let the trash read before the move answer last. */
    const trashWhileListsCross = async round => {
      await home.evaluate('Object.assign(window.__gate, { moves: [], lists: [], holdMoves: true, holdLists: true, after: 0 }), true');
      await moveToTrash(home, id);
      assert.ok(await home.waitFor('window.__gate.moves.length === 1', 10000), `${round}: the move was not sent`);
      await clickOn(home, byText('Trash'), 'the Trash tab');
      assert.ok(await home.waitFor('window.__gate.lists.length >= 1', 10000), `${round}: the Trash tab read no list`);
      await home.evaluate('window.__gate.holdLists = false, window.__gate.moves[0](), true');
      assert.ok(await home.waitFor('window.__gate.after >= 1', 10000), `${round}: the move did not read the trash again`);
      assert.ok(await home.waitFor(`!!${ROW}`, 10000), `${round}: the list read after the move does not show it`);
      // The lists read before the move answer last: they must not take the row away.
      await home.evaluate('window.__gate.holdMoves = false, window.__gate.lists.forEach(go => go()), true');
      assert.equal(await home.waitFor(`!${ROW}`, 1500), false, `${round}: the older trash list took it out of the trash view`);
    };

    // 1. The trash never shown on this page before: the move still reads it again.
    await trashWhileListsCross('trash not yet loaded');
    // 2. Restored, then the same with the trash already loaded (two trash lists under way at once).
    await clickOn(home, byText('Restore', ROW), 'Restore');
    assert.ok(await home.waitFor(`!${ROW}`, 10000), 'still in the trash after Restore');
    await clickOn(home, byText('Artifacts'), 'the Artifacts tab');
    assert.ok(await home.waitFor(listed(id), 10000), 'not back in the list after Restore');
    await trashWhileListsCross('trash loaded');
    // And "Delete forever" on it asks first, as a person would press it now.
    await clickOn(home, byText('Delete forever', ROW), 'Delete forever');
    const CONFIRM = "[...document.querySelectorAll('[role=dialog]')].find(d => [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Delete forever'))";
    assert.ok(await home.waitFor(`!!${CONFIRM}`, 5000), 'no confirmation');
    await clickOn(home, byText('Cancel', CONFIRM), 'Cancel');
    assert.deepEqual(home.problems, []);
    await home.close();
  });

  it('searches the titles and filters to the pinned ones, and says when nothing matches', T, async () => {
    const { browser, app } = ctx;
    assert.ok(ctx.home, 'the upload case did not run');
    const ids = [];
    for (let n = 0; n < 2; n++) {
      await ctx.home.evaluate("location.href = '/', true");
      assert.ok(await ctx.home.waitFor("!!document.querySelector('input[data-home-upload]')", 20000), 'no home page to upload from');
      await upload(ctx.home, ctx.zip);
      assert.ok(await ctx.home.waitFor("/^\\/a\\/art_[0-9a-z]+$/.test(location.pathname)", 30000), 'the upload did not open the artifact');
      ids.push(await ctx.home.evaluate('location.pathname.slice(3)'));
    }
    const [plan, retro] = ids;
    const update = body => ctx.home.evaluate(`fetch('/api/open-artifacts.artifacts.update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    assert.equal(await update({ id: plan, title: 'OPS-41 rollout board' }), 200);
    assert.equal(await update({ id: retro, title: 'Retro board', pinned: true }), 200);

    const card = listed;
    const SEARCH = "document.querySelector('.oa-search input[type=search]')";
    const FILTER = "document.querySelector('.oa-tools .oa-tool[aria-haspopup=menu][aria-label=\"Sort and filter\"]')";
    const home = await browser.load(`${app}/`, { ready: `${card(plan)} && ${card(retro)}`, ignore: IGNORE });
    const total = await home.evaluate("document.querySelectorAll('[data-artifact]').length");
    assert.ok(total >= 2);

    // 1. The search button opens the box; typing keeps the cards whose title has the words, whatever their case.
    await clickOn(home, "document.querySelector('.oa-tools .oa-tool[aria-label=\"Search artifacts\"]')", 'Search');
    assert.ok(await home.waitFor(`${SEARCH} === document.activeElement`, 5000), 'the search box does not have the keyboard');
    await home.type('ops-41');
    assert.ok(await home.waitFor(`${card(plan)} && !${card(retro)}`, 5000), 'the search did not keep only the matching card');
    assert.equal(await home.evaluate("document.querySelectorAll('[data-artifact]').length"), 1);
    // Escape clears it: every card again.
    await home.press('Escape');
    assert.ok(await home.waitFor(`${card(plan)} && ${card(retro)} && !${SEARCH}`, 5000), 'Escape did not clear the search');

    // 2. The filter menu: "Pinned" keeps the pinned one, and the button says a filter is on.
    await clickOn(home, FILTER, 'Sort and filter');
    const PINNED = "[...document.querySelectorAll('.oa-menu [role=menuitemcheckbox]')].find(e => e.textContent.trim() === 'Pinned')";
    await clickOn(home, PINNED, 'Pinned');
    assert.ok(await home.waitFor(`${card(retro)} && !${card(plan)}`, 5000), '"Pinned" did not keep only the pinned card');
    assert.equal(await home.evaluate(`${FILTER}.dataset.active`), 'true');
    await home.press('Escape');
    assert.ok(await home.waitFor("!document.querySelector('.oa-menu')", 5000), 'the filter menu did not close');

    // 3. A search that leaves nothing says so; "Clear filters" and clearing the search bring every card back.
    await clickOn(home, "document.querySelector('.oa-tools .oa-tool[aria-label=\"Search artifacts\"]')", 'Search');
    await home.type('ops');
    assert.ok(await home.waitFor("[...document.querySelectorAll('.oa-empty')].some(e => e.innerText.includes('No artifacts match'))", 5000), 'no word that nothing matches');
    await clickOn(home, byText('Clear filters'), 'Clear filters');
    await clickOn(home, "document.querySelector('.oa-search button[aria-label=\"Clear search\"]')", 'Clear search');
    assert.ok(await home.waitFor(`${card(plan)} && ${card(retro)} && ${SEARCH}.value === '' && ${FILTER}.dataset.active === 'false'`, 5000), 'the search and filters were not cleared');
    assert.deepEqual(home.problems, []);
    await home.close();
  });
});

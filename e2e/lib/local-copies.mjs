// What a person's two computers do with their copies of published artifacts, against a site (the Node host, or the
// product Worker): the cases `host-local-copies` and `cloudflare-local-copies` both run. The site is behind the relay of
// `linked-site.mjs`, so a case can count what is asked of it, take it away and lose an answer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ownStorePath } from '../../packages/protocol/src/archive-paths.ts';
import { linkSynced } from '../../packages/protocol/src/link.ts';
import { launch, screenshots } from './browser.mjs';
import { authOf } from './fake-issuer.mjs';
import { clickOn, inFrame, writeNote } from './host-page.mjs';
import { png, until } from './http.mjs';
import { startComputer } from './linked-site.mjs';
import { repoRoot } from './target.mjs';

const T = { timeout: 240000 };
const shots = screenshots();
const IGNORE = [/favicon\.ico/, /fonts\.g/, /Failed to load resource/, /ERR_/];
const sample = (...at) => path.join(repoRoot, 'test-artifacts', ...at);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BOB = 'bob@corp.example';
/** In the frame of a deck's page on the computer itself. */
const LOCAL_DECK = "window !== top && location.pathname.startsWith('/slides/') && document.querySelector('section') !== null";
const slide = id => `project/slides/${id}.html`;
/** Words of the deck's first slide. */
const ROUTE_WORDS = 'One boat calls at three piers';

/** The files of an artifact's folder that travel, with their contents' hashes. */
function filesOf(folder) {
  const files = {};
  const walk = rel => {
    for (const entry of fs.readdirSync(path.join(folder, rel), { withFileTypes: true })) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(at);
      else if (linkSynced(at) && !ownStorePath(at)) files[at] = createHash('sha256').update(fs.readFileSync(path.join(folder, at))).digest('hex');
    }
  };
  walk('');
  return files;
}

function edit(folder, file, from, to) {
  const at = path.join(folder, file);
  const was = fs.readFileSync(at, 'utf8');
  assert.ok(was.includes(from), `${file} has no "${from}"`);
  fs.writeFileSync(at, was.replace(from, to));
}

/** Two computers of one person that sync when asked, linked to `site` in the browser that is signed in there. */
export const startTwoComputers = ({ root, site, owner }) => startComputers({ root, site, browser: owner, names: ['desk', 'laptop'] });

/** Sets the site up for more than one person: the variables that let them sign in through `issuer`. */
export const morePeople = issuer => ({ OA_AUTH: JSON.stringify([authOf(issuer), { kind: 'owner-key' }]), OA_SIGNUP: 'open' });

/** A second person, Bob: signed in to the site in a Chrome of his own, with a computer linked there. */
export async function startFriend({ root, site, issuer }) {
  issuer.person = { sub: 'sub-bob', email: BOB, email_verified: true, name: 'Bob' };
  const browser = await launch({ width: 1280, height: 860 });
  const page = await browser.load(`${site.app}/auth/oidc:corp/start`, { ready: `location.href === ${JSON.stringify(`${site.app}/`)}`, ignore: IGNORE });
  await page.close();
  const [computer] = await startComputers({ root, site, browser, names: ['friend'] });
  return { browser, computer };
}

async function startComputers({ root, site, browser, names }) {
  const computers = [];
  for (const name of names) {
    const at = path.join(root, name);
    fs.mkdirSync(at, { recursive: true });
    const env = { OPEN_ARTIFACTS_LINK_RESCAN_MS: '250', OPEN_ARTIFACTS_SYNC_QUIET_MS: '600', OPEN_ARTIFACTS_LINK_RETRY_MS: '200' };
    const computer = await startComputer({ root: at, session: `e2e-${name}`, env });
    computers.push(computer);
    await computer.ok(['config', 'set', 'sharing.sync', 'manual']);
    await computer.link(site, browser);
  }
  return computers;
}

/** The cases. `ctx` has `site`, `owner` (its browser), `desk` and `laptop`; and `friend`, somebody else with a `browser` and a `computer`. */
export function localCopyCases(it, ctx) {
  const url = id => `${ctx.site.app}/a/${id}`;
  /** `sync --json` of one artifact: its exit code and its one answer. */
  const sync = async (computer, id, ...args) => {
    const { code, stdout, stderr } = await computer.cli(['sync', id, ...args, '--json']);
    assert.ok(stdout.trim().startsWith('{'), `sync printed no answer: ${stdout}${stderr}\n${computer.log().slice(-1500)}`);
    return { code, ...JSON.parse(stdout).artifacts[0] };
  };
  const synced = async (computer, id, ...args) => {
    const done = await sync(computer, id, ...args);
    assert.equal(done.status?.state, 'synced', JSON.stringify(done));
    assert.equal(done.code, 0);
    return done;
  };
  /** Brings an artifact to a computer by its address on the site; its folder there. */
  const pulled = async (computer, id) => {
    assert.equal(JSON.parse(await computer.ok(['pull', url(id), '--json'])).id, id);
    return (await computer.view(id)).root;
  };
  /** A sample, published by the desk and pulled by the laptop. */
  const onBoth = async (type, from, name) => {
    const { id, folder } = await ctx.desk.adopt(sample(type, from), type, name);
    await ctx.desk.ok(['publish', folder]);
    await synced(ctx.desk, id);
    const there = await pulled(ctx.laptop, id);
    assert.ok(there && Object.keys(filesOf(there)).length, `the laptop has no copy: ${there}\n${ctx.laptop.log().slice(-1500)}`);
    await synced(ctx.laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder), 'the copy differs from the original');
    return { id, folder, there };
  };
  const deckOnBoth = name => onBoth('slides', 'ferry', name);
  /** One of the type's own calls, as an agent on `computer` makes it. */
  const call = (computer, id, name, args) => computer.tool('artifact', { action: 'call', url: `open-artifacts://artifact/${id}`, name, args });
  /** Whether every one of `words` is in what the framed page of a tab holds, within half a minute. */
  const shows = (page, ...words) =>
    until(async () => {
      const text = (await page.evaluateAll('window !== top ? document.documentElement.textContent : undefined').catch(() => [])).filter(Boolean).join('\n');
      return words.every(word => text.includes(word));
    }, 30000, 300);
  /** Nothing is asked of the site for `ms`, once what is under way has ended; and no event stream is open. */
  const quiet = async (ms, what) => {
    const { relay } = ctx.site;
    let had = -1;
    assert.ok(await until(async () => ((had = relay.requests.length), await sleep(1500), relay.requests.length === had && relay.streams() === 0), 30000), `${what}: not quiet: ${relay.requests.slice(-10)}, ${relay.streams()} streams`);
    had = relay.requests.length;
    await sleep(ms);
    assert.deepEqual(relay.requests.slice(had), [], `${what}: requests while nothing happened`);
    assert.equal(relay.streams(), 0, `${what}: an event stream is open`);
  };

  it('a published deck stays on its computer: an idle copy asks the site nothing, edits stay here until a sync, and one request says that nothing is new', T, async () => {
    const { desk, laptop, site } = ctx;
    const { id, folder, there } = await deckOnBoth('idle-deck');
    // It opens here, at this computer's address.
    const page = await fetch(`${desk.url}/a/${id}`, { redirect: 'manual' });
    assert.equal(page.status, 200, `the local page answers ${page.status} ${page.headers.get('location')}`);
    await quiet(5000, 'idle copies on two computers');

    edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the green gate');
    await quiet(3000, 'an edit with sharing.sync manual');
    const had = site.relay.requests.length;
    const nothing = await synced(laptop, id);
    assert.deepEqual([nothing.sent, nothing.received, nothing.merged], [[], [], []]);
    // Not the sync's own: a view of an artifact asks what is shared when the last answer is more than 15 seconds old.
    assert.deepEqual(site.relay.requests.slice(had).filter(route => route !== 'artifacts?sharing=1'), ['changes'], 'a sync with nothing new costs more than one request');

    assert.deepEqual((await synced(desk, id)).sent, [slide('boarding')]);
    assert.deepEqual((await synced(laptop, id)).received, [slide('boarding')]);
    assert.deepEqual(filesOf(there), filesOf(folder));
  });

  it('two computers edit a deck while the site is away: all of it is there on both after they sync', T, async () => {
    const { desk, laptop, site } = ctx;
    const { id, folder, there } = await deckOnBoth('away-deck');
    site.relay.cut();
    edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the red gate');
    edit(folder, 'project/deck.json', 'Crossing the bay', 'Across the bay');
    edit(there, slide('timetable'), '</section>', '<p class="foot">Written on the laptop</p></section>');
    // One slide, in two places: its words there, a line more here.
    edit(folder, slide('route'), '</section>', '<p class="foot">Written on the desk</p></section>');
    edit(there, slide('route'), ROUTE_WORDS, `${ROUTE_WORDS} in the evening`);
    edit(there, 'project/deck.json', 'The evening ferry', 'The late ferry');
    const away = await sync(desk, id);
    assert.deepEqual([away.code, away.status.state], [1, 'offline'], JSON.stringify(away));
    assert.equal(away.status.changes, 3);
    site.relay.mend();

    const first = await synced(laptop, id);
    assert.deepEqual([...first.sent].sort(), ['project/deck.json', slide('route'), slide('timetable')]);
    const second = await synced(desk, id);
    assert.deepEqual([second.received, second.merged], [[slide('timetable')], ['project/deck.json', slide('route')]], JSON.stringify(second));
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const deck = JSON.parse(fs.readFileSync(path.join(there, 'project', 'deck.json'), 'utf8'));
    assert.deepEqual([deck.title, deck.sections.crossing.description], ['The late ferry', 'Across the bay']);
    assert.match(fs.readFileSync(path.join(there, slide('boarding')), 'utf8'), /Meet at the red gate/);
    const route = fs.readFileSync(path.join(there, slide('route')), 'utf8');
    assert.ok(route.includes(`${ROUTE_WORDS} in the evening`) && route.includes('Written on the desk'), route);
  });

  it('the same words changed on both computers wait for an answer; with both kept, the deck opens here and on the site with both slides', T, async () => {
    const { desk, laptop } = ctx;
    const { id, folder, there } = await deckOnBoth('both-deck');
    edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the desk gate');
    edit(folder, slide('route'), '</section>', '<p class="foot">Also from the desk</p></section>');
    edit(there, slide('boarding'), 'Meet at the blue gate', 'Meet at the laptop gate');
    await synced(laptop, id);
    const before = filesOf(folder);

    const waits = await sync(desk, id);
    assert.deepEqual([waits.code, waits.status.state], [1, 'conflict'], JSON.stringify(waits));
    assert.deepEqual(waits.status.conflicts.map(({ path: at, kind, offers }) => ({ at, kind, offers })), [{ at: slide('boarding'), kind: 'changed', offers: ['both', 'mine', 'site'] }]);
    assert.deepEqual(filesOf(folder), before, 'a file changed while the conflict waits');
    for (const [side, words] of [['base', 'blue gate'], ['local', 'desk gate'], ['site', 'laptop gate']]) {
      assert.match(fs.readFileSync(path.join(folder, waits.status.conflicts[0].files[side]), 'utf8'), new RegExp(words), side);
    }
    assert.deepEqual((await synced(laptop, id)).received, [], 'the desk sent something although a conflict waits');

    await synced(desk, id, '--both', slide('boarding'));
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const deck = JSON.parse(fs.readFileSync(path.join(folder, 'project', 'deck.json'), 'utf8'));
    assert.deepEqual(deck.order, ['route', 'boarding', 'boarding-2', 'timetable']);
    assert.ok(!fs.existsSync(path.join(folder, waits.status.conflicts[0].files.local)), 'the versions of a settled conflict are still there');

    // In the real editor, on this computer and on the site.
    for (const at of [`${desk.url}/a/${id}`, url(id)]) {
      const page = await ctx.owner.load(at, { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
      assert.ok(await shows(page, 'desk gate', 'laptop gate'), `${at} does not show both slides`);
      await page.close();
    }
  });

  it('what a page of the site changed, and a comment for the agent, come with the next sync; the comment is handed over once', T, async () => {
    const { desk, laptop } = ctx;
    const { id, folder } = await desk.adopt(sample('whiteboard', 'elements'), 'whiteboard', 'commented-board');
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    const there = await pulled(laptop, id);
    await desk.cli(['wait', '--timeout', '1']);

    const page = await ctx.owner.load(url(id), { ready: "location.hostname.endsWith('.content.localhost') && document.querySelector('#wb-e1')", timeout: 45000, ignore: IGNORE });
    assert.equal(await writeNote(page, 'from-site', 'Written on the site'), 200);
    const sent = await inFrame(
      page,
      `async (base) => {
        const post = (path, body) => fetch(base + '_api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
        const created = await post('comments/create', { input: { anchor: '{"element":"e1"}', label: 'Note', text: 'Please make it blue' } });
        return created.status === 200 ? { ...(await post('comments/send', { threadId: created.body.thread.id })), thread: created.body.thread.id } : created;
      }`,
    );
    assert.equal(sent.status, 200, JSON.stringify(sent));
    // The site numbers a comment a moment after it is written.
    let done;
    const note = path.join(folder, 'db', 'elements', 'from-site.json');
    let delivered = 0;
    assert.ok(await until(async () => ((done = await synced(desk, id)), (delivered += done.delivered), delivered > 0 && fs.existsSync(note) && fs.existsSync(path.join(folder, 'comments.json'))), 30000, 1000), `not here after a sync: ${JSON.stringify(done)}`);
    assert.equal(delivered, 1);
    const waited = await desk.cli(['wait', '--timeout', '15000']);
    assert.match(waited.stdout, /Please make it blue/, waited.stdout + waited.stderr);

    // The agent answers here: its reply is on the site's page after a sync, and on the other computer, which is asked nothing.
    await desk.tool('comments', { action: 'reply', url: `open-artifacts://artifact/${id}`, thread_id: sent.thread, text: 'Done, it is blue now' });
    await synced(desk, id);
    const thread = () => inFrame(page, `async (base) => JSON.stringify(await (await fetch(base + '_api/comments')).json())`);
    assert.ok(await until(async () => /Done, it is blue now/.test((await thread()) ?? ''), 15000), `the reply is not on the site: ${await thread()}`);
    await page.close();
    let other;
    assert.ok(await until(async () => ((other = await synced(laptop, id)), /Done, it is blue now/.test(fs.readFileSync(path.join(there, 'comments.json'), 'utf8'))), 30000, 1000), `the laptop has no reply: ${JSON.stringify(other)}`);
    assert.deepEqual(filesOf(there), filesOf(folder));
  });

  it('an answer lost on the way, a killed daemon and a further edit of the same slide leave no conflict and lose nothing', T, async () => {
    const { desk, laptop, site } = ctx;
    const { id, folder, there } = await deckOnBoth('lost-deck');
    edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the first gate');
    const lost = site.relay.loseAnswer('files');
    const asked = desk.cli(['sync', id, '--json']);
    await lost;
    await desk.restart({ killed: true });
    await asked;
    // The site has the first edit; this computer never heard so, and goes on.
    edit(folder, slide('boarding'), 'Meet at the first gate', 'Meet at the second gate');
    const again = await synced(desk, id);
    assert.deepEqual(again.sent, [slide('boarding')], JSON.stringify(again));
    assert.deepEqual((await synced(laptop, id)).received, [slide('boarding')]);
    assert.match(fs.readFileSync(path.join(there, slide('boarding')), 'utf8'), /Meet at the second gate/);
    assert.deepEqual(filesOf(there), filesOf(folder));
  });

  it('edited on the site for a while, a deck follows at once over one stream; back on this computer, the site is asked nothing again', T, async () => {
    const { desk, site } = ctx;
    const { id, folder } = await deckOnBoth('live-deck');
    const live = await sync(desk, id, '--live');
    assert.deepEqual([live.code, live.status.mode], [0, 'live'], JSON.stringify(live));
    assert.ok(await until(() => site.relay.streams() === 1, 15000), `${site.relay.streams()} event streams`);
    const page = await ctx.owner.load(url(id), { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
    edit(folder, slide('route'), '</section>', '<p class="foot">Written while live</p></section>');
    assert.ok(await shows(page, 'Written while live'), `the edit did not reach the site by itself\n${desk.log().slice(-1500)}`);
    await page.close();
    const local = await sync(desk, id, '--local');
    assert.deepEqual([local.code, local.status.mode, local.status.state], [0, 'local', 'synced'], JSON.stringify(local));
    await quiet(4000, 'back on this computer');
  });

  it('with sharing.sync auto an edit goes to the site by itself once the folder is quiet, and comes to the other computer when its page is opened', T, async () => {
    const { desk, laptop } = ctx;
    const { id, folder, there } = await deckOnBoth('auto-deck');
    for (const computer of [desk, laptop]) await computer.ok(['config', 'set', 'sharing.sync', 'auto']);
    try {
      edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the quiet gate');
      const onSite = await ctx.owner.load(url(id), { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
      assert.ok(await shows(onSite, 'quiet gate'), `the edit did not go to the site by itself\n${desk.log().slice(-1500)}`);
      await onSite.close();
      const page = await ctx.owner.load(`${laptop.url}/a/${id}`, { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
      assert.ok(await until(() => /quiet gate/.test(fs.readFileSync(path.join(there, slide('boarding')), 'utf8')), 30000), `opening the page did not bring the site's changes\n${laptop.log().slice(-1500)}`);
      await page.close();
      await quiet(4000, 'after syncs that started by themselves');
    } finally {
      for (const computer of [desk, laptop]) await computer.ok(['config', 'set', 'sharing.sync', 'manual']);
    }
  });

  it('a doc written on both computers while the site is away has all of it on both; one sentence changed on both waits for an answer, and the open page shows what came', T, async () => {
    const { desk, laptop, site } = ctx;
    const { id, folder, there } = await onBoth('docs', 'review', 'away-doc');
    const tab = path.basename(fs.readdirSync(path.join(folder, 'doc', 'tabs'))[0], '.json');
    const write = (computer, ...ops) => call(computer, id, 'update', { call: { ref: { object: 'node', id: tab }, payload: { ops } } });
    const reword = (from, to) => ({ op: 'replace', target: { kind: 'find', text: from }, source: { text: to } });
    const add = text => ({ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: text } } });
    const words = async computer => JSON.stringify(await call(computer, id, 'read', { call: { ref: { object: 'node', id: tab }, payload: { kind: 'markdown' } } }));
    const page = await ctx.owner.load(`${desk.url}/a/${id}`, { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
    assert.ok(await shows(page, 'at the station on Friday'), 'the doc does not open on this computer');

    site.relay.cut();
    await write(desk, reword('First week', 'The first week'), add('Added at the desk.'));
    await write(laptop, reword('at the station on Friday', 'at the harbour on Friday'), add('Added on the laptop.'));
    assert.equal((await sync(desk, id)).status.state, 'offline');
    site.relay.mend();
    await synced(laptop, id);
    const joined = await synced(desk, id);
    assert.ok(joined.merged.includes(`doc/tabs/${tab}.json`), JSON.stringify(joined));
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const all = ['The first week', 'at the harbour on Friday', 'Added at the desk.', 'Added on the laptop.'];
    for (const computer of [desk, laptop]) {
      const text = await words(computer);
      for (const one of all) assert.ok(text.includes(one), `"${one}" is not in ${text}`);
    }
    assert.ok(await shows(page, ...all), 'the page that was open does not show what came');
    await page.close();

    // The same sentence on both.
    await write(desk, reword('Added at the desk.', 'Settled at the desk.'));
    await write(laptop, reword('Added at the desk.', 'Settled on the laptop.'));
    await synced(laptop, id);
    const before = filesOf(folder);
    const waits = await sync(desk, id);
    assert.deepEqual([waits.code, waits.status.state, waits.status.conflicts.length], [1, 'conflict', 1], JSON.stringify(waits));
    const [conflict] = waits.status.conflicts;
    assert.ok(conflict.path.startsWith(`doc/tabs/${tab}.json#`), conflict.path);
    assert.deepEqual(filesOf(folder), before, 'a file changed while the conflict waits');
    // Chosen on the page: it shows what each side has there, and picks neither.
    const asks = await ctx.owner.load(`${desk.url}/a/${id}`, { ready: "document.querySelector('[data-shell-copy=conflict]')", timeout: 45000, ignore: IGNORE });
    // Nothing in the bar says so: a message does, once, and leads there.
    assert.ok(await asks.waitFor("/1 conflict to settle/.test(document.querySelector('[data-toast]')?.textContent)", 10000), 'the conflict is not told');
    await clickOn(asks, "[...document.querySelectorAll('[data-toast] button')].find(b => b.textContent === 'Settle')", 'the conflict');
    const row = `document.querySelector('[data-conflict]')`;
    await clickOn(asks, `${row}?.querySelector('button[aria-expanded]')`, 'compare');
    const versions = () => asks.evaluate(`[...document.querySelectorAll('[data-conflict-versions] figure')].map(e => e.textContent).join('|')`);
    assert.ok(await until(async () => /Settled at the desk\.\|.*Settled on the laptop\.\|.*Added at the desk\./.test(await versions()), 15000), `the page compares ${await versions()}`);
    assert.equal(await asks.evaluate(`!!${row}.querySelector('input:checked')`), false, 'an answer is picked for the person');
    await shots(asks, 'local-copy-doc-conflict.png');
    await clickOn(asks, `${row}.querySelector('input[value=site]')`, "the site's");
    await clickOn(asks, "document.querySelector('[data-conflict-finish]')", 'finish');
    assert.ok(await asks.waitFor("document.querySelector('[data-shell-copy=synced]') && !document.querySelector('[data-conflict]')", 30000), `the choice did not settle it\n${desk.log().slice(-1500)}`);
    assert.ok(await shows(asks, 'Settled on the laptop.'), 'the page does not show the words that were chosen');
    await asks.close();
    await synced(desk, id);
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const onSite = await ctx.owner.load(url(id), { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
    assert.ok(await shows(onSite, 'Settled on the laptop.', 'Added on the laptop.'), 'the site does not show the doc as it was joined');
    await onSite.close();
  });

  it('a workbook filled in on both computers has every cell on both, formulas counted anew; one cell written on both waits for an answer', T, async () => {
    const { desk, laptop } = ctx;
    const { id, folder, there } = await onBoth('sheets', 'sales', 'both-sheet');
    // Without what the session is told beside it.
    const read = async (computer, range) => (await call(computer, id, 'read', { payload: { kind: 'readCells', sheet: 'Sales', range } })).rows;
    const write = async (computer, ...edits) => {
      const { revision } = await call(computer, id, 'read', { payload: { kind: 'readSheets' } });
      return call(computer, id, 'update', { payload: { kind: 'applyEdits', base: revision, edits } });
    };
    const cells = (topLeft, ...rows) => ({ kind: 'writeCells', sheet: 'Sales', topLeft, rows });
    await write(desk, cells('F1', ['Sum'], ['=SUM(B2:B3)']));
    await synced(desk, id);
    await synced(laptop, id);

    // A row more above the numbers on one, another number on the other.
    await write(desk, { kind: 'insertRows', sheet: 'Sales', besideRow: 2, side: 'above', count: 1 }, cells('A2', ['Ruler', 7]));
    await write(laptop, cells('B3', [1000]), cells('G1', ['From the laptop']));
    await synced(laptop, id);
    assert.deepEqual((await synced(desk, id)).merged, ['sheet/edits.jsonl']);
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const [here, other] = [JSON.stringify(await read(desk, 'A1:G4')), JSON.stringify(await read(laptop, 'A1:G4'))];
    assert.equal(here, other);
    // Notebook's 120 and the pen's new 1000.
    for (const one of ['Ruler', '1000', '1120', 'From the laptop']) assert.ok(here.includes(one), `${one} is not in ${here}`);

    await write(desk, cells('B2', [8]));
    await write(laptop, cells('B2', [9]));
    await synced(laptop, id);
    const waits = await sync(desk, id);
    assert.deepEqual([waits.code, waits.status.state], [1, 'conflict'], JSON.stringify(waits));
    assert.deepEqual(waits.status.conflicts.map(({ label }) => label), ['Sales!B2']);
    await synced(desk, id, '--mine', waits.status.conflicts[0].path);
    await synced(laptop, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    assert.deepEqual([await read(laptop, 'B2'), await read(desk, 'B2')], [{ 2: [8] }, { 2: [8] }]);
    const page = await ctx.owner.load(url(id), { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
    const told = () => inFrame(page, `async (base) => (await fetch(base + '_api/session')).status`);
    assert.ok(await until(async () => (await told()) === 200, 30000), 'the workbook does not open on the site');
    await page.close();
  });

  /** The title's menu says how the person works on it; beside the title only live work shows, as an icon. */
  const TITLE = `document.querySelector('header button[aria-label="Artifact options"]')`;
  const LIVE = "document.querySelector('header [data-shell-live=on]')";
  const COPY = "document.querySelector('[data-shell-copy-mode=local]')";
  const HEAD = "document.querySelector('[role=menu] [data-work-head]')";
  const openTitle = async page => {
    await clickOn(page, TITLE, 'the title');
    assert.ok(await page.waitFor(HEAD, 10000), 'the menu does not say how one works on it');
    await sleep(200); // it fades in
  };
  /** What the open menu says: its first line, the steps under it, and what the title's button has beside its words. */
  const menuSays = page => page.evaluate(`({ head: ${HEAD}.textContent, work: [...document.querySelectorAll('[role=menu] [data-work]')].map(e => e.dataset.work), live: !!document.querySelector('header [data-shell-live]') })`);
  /** Picks the other way of working in the title's menu. */
  const pick = async (page, mode) => {
    await openTitle(page);
    await clickOn(page, `document.querySelector('[role=menu] [data-work=${mode}]')`, `${mode} in the menu`);
  };
  const modeOf = async (computer, id) => (await computer.view(id)).remote.mode;

  it("the title's menu says how one works on it and syncs, goes live on the site and comes back to the local copy, at the same place; only live work has an icon beside the title", T, async () => {
    const { desk, owner } = ctx;
    const { id, folder } = await desk.adopt(sample('slides', 'ferry'), 'slides', 'switched-deck');
    // Never published, it is on this computer only: the menu says nothing of copies and sites.
    const own = await owner.load(`${desk.url}/a/${id}`, { ready: TITLE, timeout: 45000, ignore: IGNORE });
    await clickOn(own, TITLE, 'the title');
    assert.ok(await own.waitFor("[...document.querySelectorAll('[role=menu] [role=menuitem]')].some(e => e.textContent === 'Share')", 10000), 'the menu did not open');
    assert.deepEqual(await own.evaluate(`[!!${HEAD}, !!document.querySelector('[role=menu] [data-work], [role=menu] [data-copy-step]'), !!document.querySelector('header [data-shell-live]')]`), [false, false, false]);
    await own.close();
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    const here = `${desk.url}/a/${id}`;
    const page = await owner.load(`${here}#slide-~timetable`, { ready: "document.querySelector('[data-shell-copy=synced]')", timeout: 45000, ignore: IGNORE });
    await openTitle(page);
    const local = await menuSays(page);
    assert.match(local.head, /^Local copy · synced /);
    assert.deepEqual([local.work, local.live], [['live'], false]);
    // Nothing in the bar speaks of the copy.
    assert.equal(await page.evaluate(`/local copy|sync/i.test(document.querySelector('header').innerText)`), false);
    await shots(page, 'title-local.png');

    // A change made while the menu is open shows there, and so does the sync, which leaves it open.
    edit(folder, slide('boarding'), 'Meet at the blue gate', 'Meet at the green gate');
    assert.ok(await page.waitFor(`/1 change not synced/.test(${HEAD}?.textContent)`, 20000), `the change is not said: ${JSON.stringify(await menuSays(page))}`);
    await shots(page, 'title-local-changed.png');
    await clickOn(page, "document.querySelector('[role=menu] [data-copy-step=sync]')", 'Sync now');
    assert.ok(await page.waitFor(`document.querySelector('[data-shell-copy=synced]') && /^Local copy · synced /.test(${HEAD}?.textContent)`, 30000), `not synced: ${await page.evaluate(`${HEAD}?.textContent`)}`);
    assert.equal(await page.evaluate("document.querySelectorAll('[data-toast]').length"), 0, 'a sync that went well needs no message');
    await page.press('Escape');

    // Live: this tab goes to the site's page, which has the icon, and nothing of this computer in its address.
    await pick(page, 'live');
    assert.ok(await page.waitFor(`location.origin === ${JSON.stringify(ctx.site.app)} && !!${LIVE}`, 45000), `not on the site: ${await page.evaluate('location.href')}`);
    assert.equal(await modeOf(desk, id), 'live');
    assert.equal(await page.evaluate('location.href'), `${url(id)}#slide-~timetable`);
    assert.match(await page.evaluate(`${TITLE}.getAttribute('aria-description')`), /^Live editing · connected to /);
    assert.ok(await shows(page, 'Meet at the green gate'), 'the synced words are not on the site');
    await shots(page, 'title-live.png');
    await openTitle(page);
    const live = await menuSays(page);
    assert.match(live.head, /^Live editing · connected to /);
    assert.deepEqual([live.work, live.live], [['local'], true]);
    await shots(page, 'title-live-menu.png');
    await page.press('Escape');

    // Back: what was changed on the site a moment ago is there.
    const site = ctx.site.relay.requests.length;
    await pick(page, 'local');
    assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${here}#slide-~timetable`)} && !!document.querySelector('[data-shell-copy=synced][data-shell-copy-mode=local]')`, 45000), `not back: ${await page.evaluate("location.href + ' ' + document.body.innerText.slice(0, 400)")}`);
    assert.ok(ctx.site.relay.requests.length > site, 'the copy was not brought up to date');
    assert.equal(await modeOf(desk, id), 'local');

    // The site's page opened by its own address knows the way too. From a copy already local, it is synced and opens.
    const direct = await owner.load(url(id), { ready: LIVE, timeout: 45000, ignore: IGNORE });
    await pick(direct, 'local');
    assert.ok(await direct.waitFor(`location.href.split('#')[0] === ${JSON.stringify(here)} && !!${COPY}`, 45000), `not back from the site's own address: ${await direct.evaluate('location.href')}`);
    await direct.close();

    // In a low window the menu scrolls to its last row.
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 420, deviceScaleFactor: 1, mobile: false });
    await openTitle(page);
    const fits = await page.evaluate(`(() => { const menu = document.querySelector('[role=menu]'); const last = [...menu.querySelectorAll('[role=menuitem]')].at(-1); last.scrollIntoView({ block: 'nearest' }); return { menu: menu.getBoundingClientRect().bottom, last: last.getBoundingClientRect().bottom, window: innerHeight }; })()`);
    assert.ok(fits.menu <= fits.window && fits.last <= fits.window, `the menu goes out of the window: ${JSON.stringify(fits)}`);
    await page.close();
  });

  it('the page that switches to a local copy waits for a press without the key of this computer, and says why when the site is away', T, async () => {
    const { desk, owner, site } = ctx;
    const { id, folder } = await desk.adopt(sample('slides', 'ferry'), 'slides', 'asked-deck');
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    await desk.ok(['sync', id, '--live']);
    assert.equal(await modeOf(desk, id), 'live');
    const state = "document.querySelector('main')?.dataset.state";
    const page = await owner.load(`${desk.url}/a/${id}?open_artifacts_work=local&open_artifacts_here_key=not-the-key#slide-~timetable`, { ready: `${state} === 'asks'`, timeout: 30000, ignore: IGNORE });
    await sleep(1500);
    assert.deepEqual([await page.evaluate(state), await modeOf(desk, id)], ['asks', 'live'], 'a link switched it by itself');
    await shots(page, 'mode-switch-asks.png');

    site.relay.cut();
    await clickOn(page, "document.querySelector('button.go')", 'Use a local copy');
    assert.ok(await page.waitFor(`${state} === 'failed' && /could not be brought to this computer/.test(document.querySelector('p').textContent) && document.querySelector('small').textContent.length > 10`, 60000), `no reason is given: ${await page.evaluate('document.body.innerText')}`);
    assert.equal(await modeOf(desk, id), 'live');
    await shots(page, 'mode-switch-failed.png');
    // Its page on the computer is still live work: the icon says that something is wrong, and the menu what.
    const away = await owner.load(`${desk.url}/a/${id}`, { ready: "document.querySelector('header [data-shell-live=wrong]')", timeout: 45000, ignore: IGNORE });
    await openTitle(away);
    const said = await menuSays(away);
    assert.match(said.head, /^Live editing · /);
    assert.deepEqual([said.work, await away.evaluate("!!document.querySelector('[role=menu] [data-work-refusal]')")], [[], true], 'it can be switched while the site is away');
    await shots(away, 'title-live-away.png');
    await away.close();
    site.relay.mend();
    // The daemon tries the site again after a moment.
    assert.ok(
      await until(async () => {
        if ((await page.evaluate(state)) === 'failed') await clickOn(page, "document.querySelector('button.again')", 'Try again').catch(() => {});
        return page.waitFor(`location.href === ${JSON.stringify(`${desk.url}/a/${id}#slide-~timetable`)} && !!${COPY}`, 5000);
      }, 60000, 1000),
      `not switched: ${await page.evaluate("location.href + ' ' + document.body.innerText.slice(0, 400)")}`,
    );
    assert.equal(await modeOf(desk, id), 'local');
    await page.close();
  });

  it('the site’s page in a browser that never came from the computer opens it on this computer, which asks before it makes a local copy; a phone has only words', T, async () => {
    const { desk, site } = ctx;
    const { id, folder } = await desk.adopt(sample('slides', 'ferry'), 'slides', 'found-deck');
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    await desk.ok(['sync', id, '--live']);
    // The address a daemon usually has is this one's in this browser: never the one of whoever runs the tests.
    const browser = await launch({ width: 1280, height: 860, args: [`--host-resolver-rules=MAP *:4800 127.0.0.1:${new URL(desk.url).port}`] });
    try {
      await site.signIn(browser);
      const page = await browser.load(`${url(id)}#slide-~timetable`, { ready: LIVE, timeout: 45000, ignore: IGNORE });
      const link = "[...document.querySelectorAll('[role=menu] a')].find(a => a.textContent.startsWith('Open on this computer'))";
      await openTitle(page);
      assert.ok(await page.waitFor(link, 10000), 'the menu does not lead to this computer');
      assert.deepEqual(
        await page.evaluate(`(a => [a.href, a.target, a.rel, document.querySelectorAll('[role=menu] [data-work]').length])(${link})`),
        [`http://127.0.0.1:4800/a/${id}?open_artifacts_work=local#slide-~timetable`, '_blank', 'noopener noreferrer', 0],
      );
      await shots(page, 'title-live-elsewhere.png');
      await clickOn(page, link, 'Open on this computer');
      const targets = async () => (await page.cdp('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.startsWith('http://127.0.0.1:4800/'));
      assert.ok(await until(async () => (await targets()).length === 1, 15000), 'no tab opened on this computer');
      const [{ targetId, url: opened }] = await targets();
      assert.equal(await page.evaluate('location.href'), `${url(id)}#slide-~timetable`, 'the site’s page went away');
      await page.cdp('Target.closeTarget', { targetId });

      // The tab it opened, where the test can press.
      const state = "document.querySelector('main')?.dataset.state";
      const asks = await browser.load(opened, { ready: `${state} === 'asks'`, timeout: 30000, ignore: IGNORE });
      await sleep(1500);
      assert.deepEqual([await asks.evaluate(state), await modeOf(desk, id)], ['asks', 'live'], 'the link switched it by itself');
      await clickOn(asks, "document.querySelector('button.go')", 'Use a local copy');
      assert.ok(await asks.waitFor(`location.href === ${JSON.stringify(`http://127.0.0.1:4800/a/${id}#slide-~timetable`)} && !!${COPY}`, 45000), `not switched: ${await asks.evaluate("location.href + ' ' + document.body.innerText.slice(0, 400)")}`);
      assert.equal(await modeOf(desk, id), 'local');
      await asks.close();

      // No Open Artifacts runs on a phone.
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await page.reload();
      assert.ok(await page.waitFor(`matchMedia('(hover: none) and (pointer: coarse)').matches && !!${LIVE}`, 45000), 'the page did not come back as on a phone');
      await openTitle(page);
      assert.ok(await page.waitFor("document.querySelector('[data-work-elsewhere]')", 10000), 'the menu does not say what to do');
      assert.equal(await page.evaluate("document.querySelectorAll('[role=menu] a').length"), 0);
      await shots(page, 'title-live-phone.png');
      await page.close();
    } finally {
      await browser.close();
    }
  });

  it('words typed in a doc on the site come home with the next sync, beside the ones written here', T, async () => {
    const { desk } = ctx;
    const { id, folder } = await desk.adopt(sample('docs', 'review'), 'docs', 'typed-doc');
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    const [tab] = fs.readdirSync(path.join(folder, 'doc', 'tabs'));
    const file = path.join(folder, 'doc', 'tabs', tab);
    const page = await ctx.owner.load(url(id), { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
    let at;
    const framed = async expression => (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null);
    assert.ok(await until(async () => (at = await framed("(() => { const r = document.querySelector('.doc-text p')?.getBoundingClientRect(); return r?.width ? [r.x + 40, r.y + r.height / 2] : undefined; })()")), 30000), 'the doc did not show on the site');
    const frame = await page.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()");
    await page.click(frame[0] + at[0], frame[1] + at[1]);
    await page.cdp('Input.insertText', { text: 'Typedthere' });
    await call(desk, id, 'update', { call: { ref: { object: 'node', id: path.basename(tab, '.json') }, payload: { ops: [{ op: 'replace', target: { kind: 'find', text: 'First week' }, source: { text: 'Written here' } }] } } });
    // The site numbers what is typed a moment after it is.
    assert.ok(await until(async () => (await synced(desk, id), fs.readFileSync(file, 'utf8').includes('Typedthere')), 30000, 1000), `the words did not come home\n${desk.log().slice(-1500)}`);
    assert.match(fs.readFileSync(file, 'utf8'), /Written here/);
    assert.ok(await shows(page, 'Written here'), 'the open page of the site does not show what was sent');
    await page.close();
  });

  it('a page’s own picture is on its card in the site’s library, light and dark, and follows the page when that is written again; nobody else is given it', T, async () => {
    const { desk, friend, owner, site } = ctx;
    // Each picture has a width of its own, to tell on the card which one it is.
    const picture = width => png([40, 120, 140], { width, height: 63 });
    const made = await desk.tool('artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Morning brief', open: 'never' });
    const id = /art_[0-9a-z]+/.exec(made.url)[0];
    const write = (file, bytes) => fs.writeFileSync(path.join(made.root, file), bytes);
    write('thumb.png', picture(120));
    write('thumb-dark.png', picture(121));
    write('index.html', '<!doctype html><title>Morning brief</title><link rel="artifact-thumbnail" href="thumb.png"><link rel="artifact-thumbnail" media="(prefers-color-scheme: dark)" href="thumb-dark.png"><h1>Tuesday</h1>');
    await desk.ok(['publish', id]);
    await synced(desk, id);

    const library = await owner.load(`${site.app}/`, { ready: `!!document.querySelector('[data-artifact="${id}"]')`, timeout: 45000, ignore: IGNORE });
    const onCard = `document.querySelector('[data-artifact="${id}"] img')`;
    const shown = width => library.waitFor(`${onCard}?.complete && ${onCard}.naturalWidth === ${width}`, 20000);
    const has = () => library.evaluate(`(e => e ? e.currentSrc + ' ' + e.naturalWidth : 'no picture')(${onCard})`);
    await library.colorScheme('light');
    assert.ok(await shown(120), `the card has not the page's picture: ${await has()}`);
    await library.colorScheme('dark');
    assert.ok(await shown(121), `in a dark browser the card has not the dark picture: ${await has()}`);
    await library.colorScheme('light');

    // The next day: the same address and the same file, and the library is still open.
    const was = await library.evaluate(`${onCard}.src`);
    write('thumb.png', picture(122));
    write('index.html', fs.readFileSync(path.join(made.root, 'index.html'), 'utf8').replace('Tuesday', 'Wednesday'));
    await synced(desk, id);
    assert.ok(await shown(122), `the card did not follow the page: ${await has()}`);

    // Bob may not open the page: he is told of no artifact, at the old address of the picture and at the new one.
    const bobs = await friend.browser.load(`${site.app}/`, { ready: "document.readyState === 'complete'", ignore: IGNORE });
    for (const address of [was, await library.evaluate(`${onCard}.src`)]) {
      const answer = await bobs.evaluate(`fetch(${JSON.stringify(address)}).then(async r => ({ status: r.status, type: r.headers.get('content-type') }))`);
      assert.equal(answer.status, 404, `Bob got ${JSON.stringify(answer)} for ${address}`);
      assert.match(answer.type, /json/);
    }
    await bobs.close();
    await library.close();
  });

  it('somebody else, made an editor, keeps a copy that syncs: both have all edits, and the site says who made them; when the role is lowered or taken away, nothing is lost', T, async () => {
    const { desk, friend, owner } = ctx;
    const bob = friend.computer;
    const { id, folder } = await desk.adopt(sample('slides', 'ferry'), 'slides', 'shared-deck');
    await desk.ok(['publish', folder]);
    await synced(desk, id);
    const home = await owner.load(`${ctx.site.app}/`, { ready: "document.readyState === 'complete'", ignore: IGNORE });
    // Invited by address, then changed as the member the site lists.
    let member = `email:${BOB}`;
    const share = async role => {
      const answer = await home.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ id, members: { [member]: role } }))} }).then(async r => ({ status: r.status, ...(await r.json()) }))`);
      const listed = answer.cloud?.members?.find(({ email }) => email === BOB);
      assert.deepEqual([answer.status, listed?.role], [200, role ?? undefined], `sharing with Bob as ${role}: ${JSON.stringify(answer)}`);
      if (listed) member = listed.id;
    };
    const refused = await bob.cli(['pull', url(id)]);
    assert.notEqual(refused.code, 0, `Bob got a copy of an artifact nobody shared with him: ${refused.stdout}`);

    // Its address in Import from link, on the home page of Bob's own computer: refused, then the same after it is shared.
    const library = await friend.browser.load(`${bob.url}/`, { ready: "!!document.querySelector('.oa-tools .oa-tool[aria-label=New]')", timeout: 45000, ignore: IGNORE });
    const dialog = '[data-testid=import-link-dialog]';
    await clickOn(library, "document.querySelector('.oa-tools .oa-tool[aria-label=New]')", 'New');
    await clickOn(library, "document.querySelector('.oa-menu [data-testid=import-link]')", 'Import from link');
    assert.ok(await library.waitFor(`!!document.activeElement?.closest('${dialog}')`, 10000), 'the dialog is open');
    await library.type(url(id));
    await library.press('Enter');
    assert.ok(await library.waitFor(`document.querySelector('${dialog} [role=alert]')?.textContent.startsWith('This is not an artifact you can open on a site you are connected to.')`, 30000), `the dialog says why: ${await library.evaluate(`document.querySelector('${dialog}')?.innerText`)}`);
    await share('editor');
    await clickOn(library, `document.querySelector('${dialog} button[type=submit]')`, 'Make a copy');
    assert.ok(await library.waitFor(`location.pathname === '/a/${id}'`, 45000), `the copy did not open: ${await library.evaluate("location.href + ' ' + document.body.innerText.slice(0, 600)")}`);
    await library.close();
    const pull = JSON.parse(await bob.ok(['pull', url(id), '--json']));
    assert.deepEqual([pull.id, pull.role, pull.created, pull.unlinked], [id, 'editor', false, undefined], JSON.stringify(pull));
    const there = (await bob.view(id)).root;
    assert.deepEqual(filesOf(there), filesOf(folder), "Bob's copy differs from the original");

    // One slide each, and one in two places; and a comment Bob writes on his own page.
    edit(there, slide('boarding'), 'Meet at the blue gate', "Meet at Bob's gate");
    edit(there, slide('route'), '</section>', '<p class="foot">A line of Bob</p></section>');
    edit(folder, slide('timetable'), '</section>', '<p class="foot">A line of the owner</p></section>');
    edit(folder, slide('route'), ROUTE_WORDS, `${ROUTE_WORDS} in the evening`);
    const local = await friend.browser.load(`${bob.url}/a/${id}`, { ready: LOCAL_DECK, timeout: 45000, ignore: IGNORE });
    const created = `fetch(location.origin + location.pathname + '_api/comments/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ input: { anchor: '{"slide":"boarding"}', label: 'Boarding', text: 'Is this the right gate?' } }))} }).then(async r => r.status + ' ' + (await r.text()))`;
    const commented = (await local.evaluateAll(`${LOCAL_DECK} ? ${created} : undefined`)).filter(Boolean);
    assert.match(commented.join(), /^200 /, 'the comment on the local page');
    await local.close();

    await synced(desk, id);
    const done = await synced(bob, id);
    assert.ok(done.sent.includes(slide('boarding')) && done.received.includes(slide('timetable')) && done.merged.includes(slide('route')), JSON.stringify(done));
    assert.deepEqual([done.status.owner?.name !== undefined, done.status.role], [true, 'editor'], JSON.stringify(done.status));
    const isHome = async () => {
      await synced(desk, id);
      return fs.existsSync(path.join(folder, 'comments.json')) && /Is this the right gate/.test(fs.readFileSync(path.join(folder, 'comments.json'), 'utf8'));
    };
    assert.ok(await until(isHome, 30000, 1000), "Bob's comment is not with the owner");
    await synced(bob, id);
    assert.deepEqual(filesOf(there), filesOf(folder));
    const route = fs.readFileSync(path.join(folder, slide('route')), 'utf8');
    assert.ok(route.includes('A line of Bob') && route.includes(`${ROUTE_WORDS} in the evening`), route);
    const thread = JSON.parse(fs.readFileSync(path.join(folder, 'comments.json'), 'utf8')).threads.at(-1);
    assert.deepEqual([thread.messages[0].author.kind, thread.messages[0].author.name], ['user', 'Bob']);

    // The site's own versions name him, not the owner.
    const page = await owner.load(url(id), { ready: "location.hostname.endsWith('.content.localhost') && document.querySelector('section')", timeout: 45000, ignore: IGNORE });
    const { versions } = await inFrame(page, `async (base) => (await fetch(base + '_api/history')).json()`);
    assert.ok(versions.some(({ author }) => author.name.includes('Bob')), JSON.stringify(versions.map(({ author }) => author)));
    await page.close();

    // He may only comment now: what changes there comes, what he changes stays with him, and is sent once he may edit again.
    await share('commenter');
    edit(there, slide('boarding'), "Meet at Bob's gate", 'Meet at the late gate');
    edit(folder, slide('timetable'), 'A line of the owner', 'Another line of the owner');
    await synced(desk, id);
    const held = await sync(bob, id);
    assert.deepEqual([held.code, held.status.state, held.received, held.sent], [0, 'read_only', [slide('timetable')], []], JSON.stringify(held));
    assert.match(fs.readFileSync(path.join(there, slide('boarding')), 'utf8'), /Meet at the late gate/);
    await share('editor');
    assert.deepEqual((await synced(bob, id)).sent, [slide('boarding')]);
    assert.deepEqual((await synced(desk, id)).received, [slide('boarding')]);

    // Not shared with him any more: his copy stays, with everything in it, and is an artifact of his computer.
    edit(there, slide('boarding'), 'Meet at the late gate', 'Meet at the last gate');
    const before = filesOf(there);
    await share(null);
    const ended = await sync(bob, id);
    assert.equal(ended.code, 0, JSON.stringify(ended));
    assert.ok(ended.ended, JSON.stringify(ended));
    assert.deepEqual(filesOf(there), before);
    assert.equal((await bob.view(id)).remote ?? null, null);
    const opened = await friend.browser.load(`${bob.url}/a/${id}`, { ready: `document.querySelector('[data-copy-ended]')`, timeout: 45000, ignore: IGNORE });
    assert.deepEqual(opened.problems, [], 'the page of the copy that ended');
    assert.match(await opened.evaluate(`document.querySelector('[data-copy-ended]').textContent`), /Owner/);
    await opened.close();
    await home.close();
    assert.ok(!filesOf(folder)[slide('boarding')] || !/last gate/.test(fs.readFileSync(path.join(folder, slide('boarding')), 'utf8')));
  });
}

// End-to-end test of pages that stay connected while an artifact's Durable Object hibernates, on the product Worker
// under `wrangler dev` (local workerd) with `OA_DEBUG_STATS=1`. The room's stats (`/__open-artifacts/stats?id=`) name
// the object's instance (`instance.id`, a new one after a hibernation) and how many sockets it took over from the one
// before (`instance.resumedSockets`). Reading them wakes the object, so a test sleeps, then reads them once.
//
// (i) Ada shares a whiteboard with Bob by name; both have a WebSocket open. The object hibernates and wakes: both
//     sockets are taken over by the new instance. Ada removes Bob: his socket is closed (1000, as a refresh closes a
//     type server page); hers stays open and hears the next write.
// (ii) Bob reaches a second whiteboard only through the viewer link of Ada's collection. The object hibernates; Ada
//     sets the collection to restricted while it sleeps. The site hub's refresh queue and alarm wake the room, and
//     Bob's socket is closed.
// (iii) Ada and Bob say where they are (presence); the object hibernates; Cy joins and hears both, as they said it.
//
// A case whose object did not hibernate within its tries (workerd decides when) is skipped and says so; the idle suite
// (`cloudflare-idle.test.mjs`) asserts that a WebSocket left alone does hibernate.
//
// Skipped (with the reason) when deploy/cloudflare has no node_modules, or before `npm run build`. No browser needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { buildWorkers, d1, freePort, sqlValue, startWrangler, tokenHash, wranglerMissing, zipFolder } from './lib/cloudflare.mjs';
import { until } from './lib/http.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const SAMPLE = path.join(repoRoot, 'test-artifacts', 'whiteboard', 'elements');
const OWNER_KEY = `owner-${randomBytes(12).toString('hex')}`;
const SIGNING_KEY = randomBytes(32).toString('hex');
/** How long to leave the object alone before looking whether it hibernated, ms (workerd hibernates after about 10 s). */
const SLEEP_MS = 20_000;
/** Tries at that before a case says the runtime did not hibernate (each look wakes it, so each try starts over). */
const TRIES = 3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  const missing = wranglerMissing();
  if (missing) return missing;
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/support.js'];
  const absent = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return absent.length ? `the host's pages are not built (npm run build): no ${absent.join(', ')}` : false;
}

/** Cookies a response set, as `name=value` pairs. */
const setCookies = res => (res.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]);

describe('cloudflare: pages connected while the object hibernates', { skip: skip() }, () => {
  let s = null;

  /** A signed-in person: `as(route, init)` with their cookies (more are kept as responses set them). */
  const person = (name) => {
    const user = { id: `usr_e2e${randomBytes(6).toString('hex')}`, name, token: randomBytes(32).toString('base64url') };
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 86400_000).toISOString();
    d1(s.state, `INSERT INTO users (id, name, email, email_verified, site_role, created_at) VALUES (${[user.id, name, `${name.toLowerCase()}@example.com`, 1, 'member', now].map(sqlValue).join(', ')}); INSERT INTO sessions (id_hash, user_id, created_at, seen_at, expires_at) VALUES (${[tokenHash(user.token), user.id, now, now, later].map(sqlValue).join(', ')});`);
    user.cookies = [`oa_session=${user.token}`];
    user.as = async (route, init = {}) => {
      const headers = { cookie: user.cookies.join('; '), ...(init.headers ?? {}) };
      if (init.body !== undefined && typeof init.body === 'string') {
        headers['content-type'] ??= 'application/json';
        headers.origin ??= s.app;
      }
      const res = await fetch(route.startsWith('http') ? route : `${s.app}${route}`, { redirect: 'manual', ...init, headers });
      for (const pair of setCookies(res)) {
        const name = pair.split('=')[0];
        user.cookies = [...user.cookies.filter(c => c.split('=')[0] !== name), pair];
      }
      return res;
    };
    user.post = (route, body) => user.as(route, { method: 'POST', body: JSON.stringify(body) });
    return user;
  };

  /** Imports a whiteboard as `owner`; answers its id. */
  const whiteboard = async owner => {
    const imported = await owner.as('/api/open-artifacts.artifacts.import', { method: 'POST', headers: { 'content-type': 'application/zip', origin: s.app }, body: await zipFolder(SAMPLE) });
    assert.equal(imported.status, 201, await imported.clone().text());
    return (await imported.json()).id;
  };

  /** `who`'s page of artifact `id`: its URL, its origin, and its room's stats. */
  const pageOf = async (who, id) => {
    const res = await who.as(`/api/open-artifacts.artifacts.boot?id=${id}`);
    assert.equal(res.status, 200, await res.clone().text());
    const page = (await res.json()).pageUrl;
    assert.match(page, /^http:\/\/.*\.content\.localhost:\d+\/whiteboard\/[^/]+\/$/);
    return { url: page, origin: new URL(page).origin };
  };

  const stats = async id => {
    const res = await fetch(`${s.app}/__open-artifacts/stats?id=${id}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.room && !body.room.error, JSON.stringify(body.room));
    return body.room;
  };

  /**
   * Opens a page's WebSocket; answers `{ messages, closing(), closed, isOpen(), close() }`. `closing()`: the server's
   * Close frame came (the client is past OPEN). `closed`: the close event, with its code. Under `wrangler dev` a
   * hibernatable socket the server closes sends its Close frame at once, but the connection under it ends only some
   * 10–13 s later (measured with a raw client: the frame after ~15 ms, the TCP close after ~13 s; with `accept()` both
   * within 25 ms), so a test waits for `closing()` to see when the room acted, and for `closed` for the code.
   */
  const socket = async (page, client) => {
    const ws = new WebSocket(`${page.url.replace(/^http/, 'ws')}_api/events?client=${client}`);
    const messages = [];
    let ended = null;
    ws.addEventListener('message', e => messages.push(JSON.parse(String(e.data))));
    const closed = new Promise(resolve => ws.addEventListener('close', e => resolve((ended = { code: e.code, reason: e.reason })), { once: true }));
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('the WebSocket did not open')), { once: true });
    });
    return { messages, closed, closing: () => ws.readyState !== WebSocket.OPEN, isOpen: () => ended === null && ws.readyState === WebSocket.OPEN, close: () => ws.close(), events: name => messages.filter(m => m.event === name) };
  };

  const presence = async (page, client, patch) => {
    const res = await fetch(`${page.url}_api/presence`, { method: 'POST', headers: { 'content-type': 'application/json', origin: page.origin }, body: JSON.stringify({ client, patch }) });
    assert.equal(res.status, 200, await res.clone().text());
  };

  const write = async (page, client, name) => {
    const res = await fetch(`${page.url}_api/db/write`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: page.origin },
      body: JSON.stringify({ client, writes: [{ op: 'set', path: `elements/${name}`, data: { type: 'note', x: 0, y: 0, text: name } }] }),
    });
    assert.equal(res.status, 200, await res.clone().text());
  };

  /**
   * Leaves artifact `id`'s object alone until it hibernates: reading its stats (which wakes it) tells whether a new
   * instance took over. Answers the stats then, or null when it never did in {@link TRIES}.
   */
  const hibernate = async (id, before) => {
    for (let i = 0; i < TRIES; i++) {
      await sleep(SLEEP_MS);
      const now = await stats(id);
      if (now.instance.id !== before.instance.id) return now;
      before = now;
    }
    return null;
  };
  /** The lines of wrangler's log about rooms and the hub (what a failure shows). */
  const roomLog = () => s.server.log().split('\n').filter(l => /room|hub|refresh|resum/i.test(l)).slice(-40).join('\n');
  const notHibernated = `workerd did not hibernate the object within ${TRIES} tries of ${SLEEP_MS / 1000} s`;

  before(async () => {
    buildWorkers();
    const port = await freePort();
    s = { port, app: `http://localhost:${port}`, state: tmpDir('cloudflare-hibernation') };
    s.server = await startWrangler({
      port,
      state: s.state,
      vars: {
        OA_APP_ORIGIN: s.app,
        OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
        OA_SIGNING_KEYS: SIGNING_KEY,
        OA_OWNER_KEY: OWNER_KEY,
        OA_DEBUG_STATS: '1',
      },
      ready: async origin => (await fetch(`${origin}/__open-artifacts/health`)).status === 200,
    });
  }, T);
  after(async () => {
    await s?.server.stop();
    removeTmp();
  });

  it('(i) a socket taken over after a hibernation is closed when its person is removed; the owner\'s stays', T, async t => {
    const ada = person('Ada');
    const bob = person('Bob');
    const id = await whiteboard(ada);
    const shared = await ada.post('/api/open-artifacts.artifact.share', { id, members: { [`user:${bob.id}`]: 'editor' } });
    assert.equal(shared.status, 200, await shared.clone().text());
    const adaWs = await socket(await pageOf(ada, id), 'ada-i');
    const bobPage = await pageOf(bob, id);
    const bobWs = await socket(bobPage, 'bob-i');
    try {
      assert.ok(await until(async () => (await stats(id)).connections === 2, 10000, 200), 'both pages connected');
      const first = await stats(id);
      const woken = await hibernate(id, first);
      if (!woken) return t.skip(notHibernated);
      // The look woke it: a new instance took both sockets over, as they were.
      assert.equal(woken.instance.resumedSockets, 2, JSON.stringify(woken.instance));
      assert.equal(woken.connections, 2);
      assert.ok(adaWs.isOpen() && bobWs.isOpen());
      // Removed while the new instance runs: the change reaches it (the hub's queue) and closes his socket.
      const removed = await ada.post('/api/open-artifacts.artifact.share', { id, members: { [`user:${bob.id}`]: null } });
      assert.equal(removed.status, 200, await removed.clone().text());
      const removedAt = Date.now();
      assert.ok(await until(() => bobWs.closing(), 5000, 50), `Bob's socket was not closed within 5 s of his removal:\n${roomLog()}`);
      const took = Date.now() - removedAt;
      const after = await stats(id);
      assert.equal(after.instance.id, woken.instance.id, 'the close came from the instance that took the sockets over');
      assert.equal(after.connections, 1);
      const bobClosed = await Promise.race([bobWs.closed, sleep(30000).then(() => null)]);
      console.log(`# cloudflare-hibernation: (i) the room closed Bob's resumed socket ${took} ms after his removal; close event ${JSON.stringify(bobClosed)}`);
      assert.equal(bobClosed?.code, 1000, JSON.stringify(bobClosed));
      // His page can do nothing more; hers is open and hears a write.
      const refused = await fetch(`${bobPage.url}_api/db/write`, { method: 'POST', headers: { 'content-type': 'application/json', origin: bobPage.origin }, body: JSON.stringify({ client: 'bob-i', writes: [{ op: 'set', path: 'elements/bob', data: { type: 'note' } }] }) });
      assert.ok(refused.status === 403 || refused.status === 404, `Bob's write answered ${refused.status}`);
      const from = adaWs.messages.length;
      // (Written from another tab of hers: a page does not hear its own writes back.)
      await write(await pageOf(ada, id), 'ada-other-tab', 'after-removal');
      assert.ok(await until(() => adaWs.messages.slice(from).some(m => m.event === 'db' && JSON.stringify(m.data).includes('after-removal')), 5000, 100), `Ada did not hear the write (open: ${adaWs.isOpen()}): ${JSON.stringify(adaWs.messages.slice(from)).slice(0, 1500)}; room ${JSON.stringify((await stats(id)).instance)}`);
      assert.ok(adaWs.isOpen());
    } finally {
      adaWs.close();
      bobWs.close();
    }
  });

  it('(ii) a collection set to restricted while the object sleeps closes the socket of someone in only by its link', T, async t => {
    const ada = person('Ana');
    const bob = person('Ben');
    const id = await whiteboard(ada);
    const made = await ada.post('/api/open-artifacts.site.collections.create', { title: 'Boards', items: [{ artifact: id }] });
    assert.equal(made.status, 201, await made.clone().text());
    const collection = (await made.json()).collection.id;
    const opened = await ada.post('/api/open-artifacts.site.collection.share', { id: collection, access: 'link', links: { viewer: true } });
    assert.equal(opened.status, 200, await opened.clone().text());
    const link = (await opened.json()).links?.viewer?.url;
    assert.ok(link, 'no viewer link');
    // Ben opens the link signed in: the collection lets him in as a viewer of what it holds, and nothing else does.
    // (A signed-in person's GET that is not a top-level navigation asks first; the button posts back.)
    const joined = await bob.as(link.startsWith('http') ? link : `${s.app}${link}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
    assert.ok(joined.status < 400, `the link answered ${joined.status}`);
    const benWs = await socket(await pageOf(bob, id), 'ben-ii');
    const anaWs = await socket(await pageOf(ada, id), 'ana-ii');
    try {
      assert.ok(await until(async () => (await stats(id)).connections === 2, 10000, 200), 'both pages connected');
      const first = await stats(id);
      // Left alone, then restricted while (as the stats read after shows) it slept: the hub's queue and alarm wake the
      // room, which checks every socket again before anything else.
      await sleep(SLEEP_MS);
      const restricted = await ada.post('/api/open-artifacts.site.collection.share', { id: collection, access: 'restricted' });
      assert.equal(restricted.status, 200, await restricted.clone().text());
      const restrictedAt = Date.now();
      assert.ok(await until(() => benWs.closing(), 10000, 50), `Ben's socket was not closed within 10 s of the collection going restricted:\n${roomLog()}`);
      const took = Date.now() - restrictedAt;
      assert.ok(anaWs.isOpen(), 'the owner\'s socket was closed');
      const now = await stats(id);
      assert.equal(now.connections, 1);
      const benClosed = await Promise.race([benWs.closed, sleep(30000).then(() => null)]);
      console.log(`# cloudflare-hibernation: (ii) Ben's socket closed ${took} ms after the collection went restricted (instance ${now.instance.id === first.instance.id ? 'the same: it did not sleep' : 'new: it slept'}); close event ${JSON.stringify(benClosed)}`);
      assert.equal(benClosed?.code, 1000, JSON.stringify(benClosed));
      if (now.instance.id === first.instance.id) return t.skip(`closed, but workerd did not hibernate the object in ${SLEEP_MS / 1000} s, so this did not test a sleeping one`);
      assert.equal(now.instance.resumedSockets, 1, `only the owner's socket is taken over: ${JSON.stringify(now.instance)}`);
    } finally {
      anaWs.close();
      benWs.close();
    }
  });

  it('(iii) presence comes back after a hibernation: a third page hears both', T, async t => {
    const ada = person('Ava');
    const bob = person('Bo');
    const cy = person('Cy');
    const id = await whiteboard(ada);
    const shared = await ada.post('/api/open-artifacts.artifact.share', { id, members: { [`user:${bob.id}`]: 'editor', [`user:${cy.id}`]: 'viewer' } });
    assert.equal(shared.status, 200, await shared.clone().text());
    const avaPage = await pageOf(ada, id);
    const boPage = await pageOf(bob, id);
    const avaWs = await socket(avaPage, 'ava-iii');
    const boWs = await socket(boPage, 'bo-iii');
    let cyWs = null;
    try {
      await presence(avaPage, 'ava-iii', { cursor: { x: 11, y: 12 } });
      await presence(boPage, 'bo-iii', { cursor: { x: 21, y: 22 } });
      const both = peers => ['ava-iii', 'bo-iii'].every(c => peers.some(p => p.id === c && p.state?.cursor?.x));
      assert.ok(await until(() => avaWs.events('peers').some(m => both(m.data)), 5000, 100), 'presence did not reach the pages');
      const first = await stats(id);
      // Cy's socket is what wakes it: no look before.
      let woken = null;
      for (let i = 0; i < TRIES && !woken; i++) {
        await sleep(SLEEP_MS);
        cyWs?.close();
        cyWs = await socket(await pageOf(cy, id), `cy-iii-${i}`);
        const now = await stats(id);
        if (now.instance.id !== first.instance.id && now.instance.resumedSockets >= 2) woken = now;
        else first.instance.id = now.instance.id;
      }
      if (!woken) return t.skip(notHibernated);
      assert.ok(await until(() => cyWs.events('peers').some(m => both(m.data)), 5000, 100), `Cy did not hear both: ${JSON.stringify(cyWs.events('peers'))}`);
      const last = cyWs.events('peers').findLast(m => both(m.data)).data;
      assert.deepEqual(last.find(p => p.id === 'ava-iii').state.cursor, { x: 11, y: 12 });
      assert.deepEqual(last.find(p => p.id === 'bo-iii').state.cursor, { x: 21, y: 22 });
    } finally {
      avaWs.close();
      boWs.close();
      cyWs?.close();
    }
  });
});

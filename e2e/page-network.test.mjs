// End-to-end test of a page shared on the local network, in Chrome: a real daemon (in this process, from source, in a
// temporary home) with one `page` artifact, and three guests who open their links at this computer's own network address
// (plain http, no `*.localhost` names, not a secure context). Skipped on a computer with no network.
//
// - The owner presses Share on this network's card. An editor, a commenter and a viewer join, each in a browser of
//   their own; the page runs at another port than the shell around it, and learns their names.
// - What each may do: the editor writes the database, the commenter comments, the viewer reads. None has the owner's
//   model, media or embeds.
// - The editor changes the page's file: every open view shows it, what the owner had allowed the page is taken back,
//   and the agent's read says that someone else wrote in it.
// - A removed guest is told at once that it is not shared with them; stopping closes the page's port and the shell's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const J = JSON.stringify;
/** In the page's own frame, wherever it is served. */
const IN_PAGE = '!!window.__poll';
/** The comment layer of the shell around it. */
const LAYER = "document.querySelector('[data-comment-layer]')?.shadowRoot";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!Object.values(networkInterfaces()).flat().some(a => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))) return 'no network address to share at';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** A TCP port nobody listens on now. */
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

const PAGE = heading => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Lunch poll</title><style>
body{margin:0;padding:48px;font:16px/1.5 system-ui,sans-serif;background:#faf7f2;color:#222}main{max-width:640px;margin:auto}
button{margin:0 8px 8px 0;padding:10px 18px;font:inherit;border:1px solid #c9bfae;border-radius:10px;background:#fff}li{padding:6px 0}</style></head>
<body><main><h1 id="title">${heading}</h1><p id="who"></p><div><button>Noodles</button><button>Tacos</button><button>Curry</button></div><ul id="votes"></ul></main>
<script>window.__poll={};(async()=>{const oa=window.openArtifacts,db=await oa.use('db'),user=await oa.use('user');
const me=await user.me();window.__poll.name=me.name;document.getElementById('who').textContent=me.name?'You are '+me.name+'.':'';
db.collection('votes').onSnapshot(s=>{document.getElementById('votes').replaceChildren(...s.docs.map(d=>{const li=document.createElement('li'),b=document.createElement('b');b.textContent=d.data().dish;li.append((d.data().name||'The owner')+': ',b);return li}))});
document.querySelectorAll('button').forEach(b=>{b.onclick=()=>db.collection('votes').add({dish:b.textContent,name:me.name}).then(()=>{window.__poll.vote='saved'},e=>{window.__poll.vote=e.code})});
window.__poll.ready=true})()</script></body></html>`;

describe('a page shared on the local network', { skip: skip() }, () => {
  const ctx = { guests: {}, browsers: [] };
  const shot = screenshots();
  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const until = async (read, expected, what, ms = 20000) => {
    const end = Date.now() + ms;
    let last;
    do {
      last = await read();
      if (J(last) === J(expected)) return;
      await new Promise(r => setTimeout(r, 120));
    } while (Date.now() < end);
    assert.deepEqual(last, expected, what);
  };
  const share = async (body, query) => {
    const res = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifact.share${query ? `?id=${ctx.id}` : ''}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${ctx.daemon.token}`, 'content-type': 'application/json' },
      ...(body ? { body: J({ id: ctx.id, ...body }) } : {}),
    });
    const out = await res.json();
    assert.equal(res.status, 200, J(out));
    return out;
  };
  const join = async (role, name, links) => {
    const browser = await launch({ width: 1100, height: 760, pooled: false });
    ctx.browsers.push(browser);
    const page = await browser.load(links[role].url, { ready: "!!document.querySelector('form input[name=name]')", ignore: [/favicon\.ico/] });
    if (role === 'editor') await shot(page, 'network-join.png');
    await page.evaluate(`(() => { const i = document.querySelector('form input[name=name]'); i.value = ${J(name)}; i.form.requestSubmit(); return 1; })()`);
    await until(() => inPage(page, 'window.__poll.ready'), true, `${name}'s page is up`);
    ctx.guests[role] = page;
  };

  before(async () => {
    const tmp = tmpDir('page-network');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    const caller = { harness: 'dsh', session: 'e2e-page-network', workspace };
    ctx.tool = async (args, name = 'Artifact') => {
      const out = await ctx.daemon.tools.call(name, args, caller);
      assert.equal(out.error, undefined, J(out.error));
      return out;
    };
    const made = await ctx.tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Lunch poll', capabilities: { db: {}, user: { scopes: ['profile'] }, comments: {}, sample: {}, media: {} }, open: 'never' });
    ctx.url = made.url;
    ctx.id = ctx.daemon.store.require(made.url).id;
    await ctx.tool({ action: 'publish', url: made.url, files: { 'index.html': PAGE('Where shall we eat?') } });
    const browser = await launch({ width: 1280, height: 860, pooled: false });
    ctx.browsers.push(browser);
    ctx.owner = await browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `(${IN_PAGE}) && window.__poll.ready`, ignore: [/favicon\.ico/, /open-artifacts\.artifact\.share/] });
  });

  after(async () => {
    for (const browser of ctx.browsers) await browser.close().catch(() => undefined);
    await ctx.daemon?.close();
    removeTmp();
  });

  it('the owner shares it from the Share panel, and three people join by their links', T, async () => {
    const card = "document.querySelector('[data-share-card=\"local\"]')";
    await clickOn(ctx.owner, "document.querySelector('header button[aria-label=\"Share\"]')", 'Share');
    assert.ok(await ctx.owner.waitFor(`!!${card}?.querySelector('[data-share-begin="local"]')`, 15000), 'this network offers Share');
    assert.equal(await ctx.owner.evaluate(`${card}.querySelector('[data-share-summary]').textContent.trim()`), 'Only this computer');
    await clickOn(ctx.owner, `${card}.querySelector('[data-share-begin="local"]')`, 'Share on this network');
    await until(async () => (await share(null, true)).lan, true, 'it is shared');
    await until(() => ctx.owner.evaluate(`${card}?.querySelector('[data-share-summary]')?.textContent.trim()`), '1 link on', 'and the card says so: the viewers’ link');
    await shot(ctx.owner, 'network-owner-panel.png');
    ctx.links = (await share({ links: { editor: true, commenter: true } })).links;
    await Promise.all([join('editor', 'Edda', ctx.links), join('commenter', 'Carl', ctx.links), join('viewer', 'Vera', ctx.links)]);
    for (const [role, name] of [['editor', 'Edda'], ['commenter', 'Carl'], ['viewer', 'Vera']]) {
      const page = ctx.guests[role];
      const shell = new URL(await page.evaluate('location.origin'));
      const own = new URL(await inPage(page, 'location.origin'));
      assert.equal(own.hostname, shell.hostname);
      assert.notEqual(own.port, shell.port, 'the page is at a port of its own');
      assert.deepEqual(await inPage(page, "[isSecureContext, /^[0-9a-f-]{36}$/.test(crypto.randomUUID()), document.cookie]"), [false, true, '']);
      assert.equal(await inPage(page, 'window.__poll.name'), name);
      assert.deepEqual(page.problems, [], `${name}'s page has no problems`);
    }
  });

  it('each does what their role lets them, and none uses what is the owner’s', T, async () => {
    const vote = async (role, dish) => {
      await inPage(ctx.guests[role], `([...document.querySelectorAll('button')].find(b => b.textContent === ${J(dish)}).click(), 1)`);
      let said;
      await until(async () => !!(said = await inPage(ctx.guests[role], 'window.__poll.vote')), true, `${role} was answered`);
      return said;
    };
    assert.equal(await vote('editor', 'Noodles'), 'saved');
    assert.notEqual(await vote('viewer', 'Tacos'), 'saved');
    const votes = page => inPage(page, "document.getElementById('votes').innerText.trim()");
    for (const page of [ctx.owner, ...Object.values(ctx.guests)]) await until(() => votes(page), 'Edda: Noodles', 'every open view shows it');
    ctx.daemon.models.grants.allow('all', { artifactId: ctx.id, typeId: 'page' }, 'key', false);
    for (const page of Object.values(ctx.guests)) {
      assert.deepEqual(
        await page.evaluateAll(`(${IN_PAGE}) ? (async () => { const oa = window.openArtifacts, s = await oa.use('sample'); return [await s('hi').then(() => 'answered', e => e.code), (await oa.use('media')) === null, (await oa.use('embed')) === null]; })() : undefined`).then(all => all.find(Array.isArray)),
        ['tools_unavailable', true, true],
      );
    }
    ctx.daemon.models.grants.revoke({ scope: 'all' });
  });

  it('a commenter leaves a comment on the page, which the owner’s agent reads as theirs', T, async () => {
    const page = ctx.guests.commenter;
    const button = "document.querySelector('[data-comments-button]')?.shadowRoot.querySelector('button[aria-label=Comments]')";
    assert.equal(await ctx.guests.viewer.evaluate(`!!${button}`), false, 'a viewer has no comments');
    await clickOn(page, button, 'the comments button');
    const at = await inPage(page, "(() => { const r = document.getElementById('title').getBoundingClientRect(); return [r.x + 60, r.y + r.height / 2]; })()");
    const frame = await page.evaluate("(() => { const r = document.querySelector('#stage iframe:last-of-type').getBoundingClientRect(); return [r.x, r.y]; })()");
    await page.click(at[0] + frame[0], at[1] + frame[1]);
    assert.ok(await page.waitFor(`!!${LAYER}?.querySelector('textarea[aria-label=Comment]')`, 10000), 'the composer opened');
    await page.type('Is Friday still right?');
    await shot(page, 'network-commenter.png');
    await page.press('Enter');
    await until(async () => (await ctx.tool({ action: 'read', url: ctx.url }, 'ArtifactComments')).threads?.length ?? 0, 1, 'the comment is saved');
    const { threads } = await ctx.tool({ action: 'read', url: ctx.url }, 'ArtifactComments');
    assert.match(J(threads), /Is Friday still right\?/);
    assert.match(J(threads), /Carl/);
  });

  it('an editor changes the page: every view shows it, and what the owner allowed it is taken back', T, async () => {
    const allowed = () => ctx.daemon.models.grants.lookup(ctx.id, 'page', false).state;
    ctx.daemon.models.grants.allow('artifact', { artifactId: ctx.id, typeId: 'page' }, 'key', false);
    assert.equal(allowed(), 'granted');
    const publish = page => page.evaluateAll(`(${IN_PAGE}) ? window.openArtifacts.use('artifact').then(a => a.publish(${J(PAGE('Friday: noodles it is'))})).then(() => 'published', e => e.code) : undefined`).then(all => all.find(v => typeof v === 'string'));
    assert.equal(await publish(ctx.guests.viewer), 'not_writer');
    assert.equal(allowed(), 'granted', 'a refused change takes nothing back');
    await publish(ctx.guests.editor);
    for (const page of [ctx.owner, ...Object.values(ctx.guests)]) await until(() => inPage(page, "document.getElementById('title').textContent"), 'Friday: noodles it is', 'every open view shows it');
    assert.equal(allowed(), 'none');
    assert.match((await ctx.tool({ action: 'read', url: ctx.url })).third_party_notice ?? '', /network/);
    await shot(ctx.guests.editor, 'network-editor.png');
    await shot(ctx.guests.viewer, 'network-viewer.png');
    await shot(ctx.owner, 'network-owner.png');
  });

  it('who is removed is told so at once, and stopping closes both ports', T, async () => {
    const ports = [await ctx.guests.viewer.evaluate('location.origin'), await inPage(ctx.guests.viewer, 'location.origin')];
    for (const at of ports) assert.equal(typeof (await fetch(at)).status, 'number', 'both ports answer while it is shared');
    const edda = (await share(null, true)).guests.find(p => p.name === 'Edda');
    await share({ guests: { [edda.id]: null } });
    const said = page => page.evaluate('document.body.innerText');
    await until(async () => /not shared with you/i.test(await said(ctx.guests.editor).catch(() => '')), true, 'Edda is out');
    assert.ok(await inPage(ctx.guests.viewer, 'window.__poll.ready'), 'Vera is not');
    await share({ lan: false });
    for (const at of ports) await assert.rejects(fetch(at), 'both ports are closed');
    assert.ok(await inPage(ctx.owner, 'window.__poll.ready'), 'the owner’s page stays');
    await shot(ctx.guests.editor, 'network-removed.png');
  });
});

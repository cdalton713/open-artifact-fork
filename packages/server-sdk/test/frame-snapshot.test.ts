/**
 * frame-host's `snapshot` (frame/snapshot-action.ts): local only (the core's `frameActions`, which a hosted site
 * serves, has none), the same arguments and errors as the built-in types', a one-time credential that is a read-only
 * viewer nobody else sees, and `_agent/snapshots/` inert. With Chrome on this computer, real pictures: the colour
 * scheme, an empty artifact and a page that throws, a page that writes on load, and an open view that sees nothing.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { archiveIncludes, installedTypeCsp, linkSynced, PREVIEW_ACTION } from '@openartifactsai/protocol';
import { FrameSite, frameActions, mountFrameSite } from '../src/frame/index.ts';
import { localFrameActions, SNAPSHOTS_KEPT } from '../src/frame/snapshot-action.ts';
import { TypeApi, TypeServer } from '../src/index.ts';
import { findChrome, startSharedChrome, type SharedChrome } from '../src/snapshot.ts';
import { zipEntries } from '../src/zip.ts';
import { readPng } from './png.ts';

const SECRET = 'test-secret-0123456789';
const MAIN = 'art_snapmain01';
const OTHER = 'art_snapother1';
const COLOR = 'art_snapcolor1';
const EMPTY = 'art_snapempty1';
const THROWS = 'art_snapthrow1';
const WRITES = 'art_snapwrite1';
const RESTRICTED = 'art_snaprestr1';
const HOLDS = 'art_snapholds1';
const STUCK = 'art_snapstuck1';
const CUTS = 'art_snapcuts01';
const TABS = 'art_snaptabs01';
const LONG = 'art_snaplong01';
const CHROME = findChrome();
const WITH_CHROME = { skip: CHROME ? false : 'no Chrome, Chromium or Edge on this computer' };

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function http(port: number, opts: { method?: string; path: string; host?: string; headers?: Record<string, string | number>; body?: unknown }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: { Host: opts.host ?? `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** An SSE stream on the inner shell's origin: its events as they come, until `close()`. */
function stream(port: number, path: string): Promise<{ status: number; events: any[]; close(): void }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Promise((resolve, reject) => {
    const events: unknown[] = [];
    const req = request({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, Accept: 'text/event-stream' } }, (res) => {
      let buf = '';
      res.on('data', (c: Buffer) => {
        buf += c.toString('utf8');
        let at: number;
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, at);
          buf = buf.slice(at + 2);
          for (const line of block.split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
        }
      });
      res.on('error', () => undefined);
      const close = (): void => void req.destroy();
      if (res.statusCode !== 200) {
        res.resume();
        resolve({ status: res.statusCode ?? 0, events, close });
        return;
      }
      const started = Date.now();
      const wait = (): void => {
        if (events.length || Date.now() - started > 3000) resolve({ status: 200, events, close });
        else setTimeout(wait, 10);
      };
      wait();
    });
    req.on('error', (error) => (req.destroyed ? undefined : reject(error)));
    req.end();
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** What an open view heard that a snapshot would have caused: a peer that is not an ordinary view, or a reload. */
const heard = (events: any[]): unknown[] => // eslint-disable-line @typescript-eslint/no-explicit-any
  events.slice(1).filter((e) => e.t !== 'peers' || e.peers.some((p: { peer: string }) => !p.peer.startsWith('ownerclient')));

const marker = (root: string, capabilities: Record<string, unknown>): void =>
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: 'x', type: 'page', capabilities }));

/** Every file under `dir` with its bytes and mtime, `_agent/` left out: what "the artifact did not change" compares. */
function tree(dir: string, base = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    const rel = file.slice(base.length + 1);
    if (rel === '_agent' || rel.startsWith('.artifact-server.')) continue; // the server's own run file and log
    const st = statSync(file);
    if (st.isDirectory()) tree(file, base, out);
    else out[rel] = `${st.mtimeMs}:${readFileSync(file).toString('base64')}`;
  }
  return out;
}

// #anim-box steps 7 degrees round the colour wheel every 40 ms, so each tick draws a new colour and none comes back
// for 14.4 s: two pictures any after_ms apart differ. A box toggling between two colours drew the same picture
// whenever an even number of toggles fell between them, which a slower computer's longer gap could make happen.
const LONG_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Long</title><style>' +
  'html,body{margin:0;padding:0}' +
  '.band{width:100%;height:300px;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden}' +
  '#b1{background:rgb(200,40,40)}#b2{background:rgb(40,180,60)}#b3{background:rgb(40,90,220)}' +
  '#hover-card{width:160px;height:120px;background:rgb(220,140,20)}' +
  '#hover-card:hover{background:rgb(160,30,210)}' +
  '#edge-wrap{position:absolute;top:0;left:0;width:400px;height:40px;overflow:hidden}' +
  '#edge-track{width:640px;height:40px;position:relative}' +
  '#edge-left{position:absolute;left:0;top:0;width:40px;height:40px;background:rgb(200,40,40)}' +
  '#edge-btn{position:absolute;left:340px;top:6px;width:48px;height:28px;border:0;background:rgb(255,255,255);color:transparent}' +
  '#edge-btn[data-on="1"]{background:rgb(0,220,200);color:transparent}' +
  '#anim-box{width:120px;height:120px;background:rgb(255,255,255)}' +
  '</style></head><body>' +
  '<section id="b1" class="band"><div id="edge-wrap"><div id="edge-track"><div id="edge-left"></div><button id="edge-btn" type="button">Go</button></div></div><div id="hover-card">Hover me</div></section>' +
  '<section id="b2" class="band"><div id="anim-box"></div></section>' +
  '<section id="b3" class="band"><p>Bottom band</p></section>' +
  '<script>let tick=0;setInterval(()=>{tick++;document.getElementById("anim-box").style.background="hsl("+(tick*7)%360+" 70% 50%)";},40);' +
  'document.getElementById("edge-btn").addEventListener("click",(e)=>{e.currentTarget.dataset.on="1";if(document.getElementById("edge-wrap").scrollLeft>0)document.getElementById("edge-left").style.background="rgb(255,0,255)";});</script>' +
  '</body></html>';

const COLOR_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Colours</title><style>html,body{margin:0;height:100%;background:rgb(10,200,30)}' +
  '@media (prefers-color-scheme: dark){html,body{background:rgb(20,30,140)}}</style></head><body></body></html>';
// It asks the inner shell to hold its reveal, and never lets go.
const HOLDING_PAGE =
  '<!doctype html><html><head><title>Holds</title><script>parent.postMessage({ __frame_reveal_hold: true }, "*")</script>' +
  '<style>html,body{margin:0;height:100%;background:rgb(10,200,30)}</style></head><body></body></html>';
// The image request stays pending, so the page can paint but never reaches its load event.
const STUCK_PAGE =
  '<!doctype html><html><head><title>Stuck</title><style>html,body{margin:0;height:100%;background:rgb(10,200,30)}</style></head>' +
  '<body><img src="/stalled.png" hidden></body></html>';
// A paragraph whose box is too short for its words, and a script that throws once the page has drawn.
const CUTTING_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Cuts</title><style>body{margin:0;font:16px/20px sans-serif}' +
  '.card{width:200px;height:20px;overflow:hidden;margin:20px}</style></head><body><main><h1>Plans</h1>' +
  '<p class="card">One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.</p></main>' +
  '<script>throw new Error("late boom")</script></body></html>';
/**
 * Two tabs, the second hidden until it is clicked (its panel magenta, the first's green), named with a zero-width space
 * and a right-to-left override; a missing picture, a font only its stylesheet names, a console error, and a script
 * from a site nobody answers at (`closed`: a port of this computer just closed). That script blocks the page until it
 * fails, so its failure is in before the picture wherever refusing a connection takes a while (Windows retries).
 */
const tabsPage = (closed: string): string =>
  '<!doctype html><html><head><meta charset="utf-8"><title>Tabs</title><style>@font-face{font-family:Gone;src:url(fonts/gone.woff2)}' +
  'html,body{margin:0;height:100%;font:16px/20px Gone,sans-serif}[role=tablist]{display:flex;gap:8px;padding:8px;height:40px}' +
  '.panel{position:absolute;top:60px;left:0;right:0;bottom:0}#one{background:rgb(10,200,30)}#two{background:rgb(200,20,160)}</style>' +
  `<script src="${closed}/lib.js"></script></head><body>` +
  '<div role="tablist"><button role="tab" id="t1" aria-selected="true">First</button><button role="tab" id="t2" aria-selected="false">Second\u200b\u202e</button></div>' +
  '<div class="panel" id="one"></div><div class="panel" id="two" hidden></div><img src="images/missing.png" alt="">' +
  '<script>console.error("oops from the page");' +
  'const show = (n) => { for (const [i, id] of ["one", "two"].entries()) document.getElementById(id).hidden = i !== n;' +
  ' for (const [i, id] of ["t1", "t2"].entries()) document.getElementById(id).setAttribute("aria-selected", String(i === n)); };' +
  // Only a real press opens a tab here, as in many tab widgets: a script's el.click() would not.
  'document.getElementById("t1").addEventListener("mousedown", () => show(0)); document.getElementById("t2").addEventListener("mousedown", () => show(1));' +
  '</script></body></html>';
const THROWING_PAGE = '<!doctype html><html><head><title>Throws</title><script>throw new Error("boom on load")</script></head><body>never</body></html>';
// It writes on load, then paints what came back: green when the write was refused, red when it went through.
const WRITING_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Writes</title><style>html,body{margin:0;height:100%;background:#888}</style></head><body><script>' +
  '(async () => { const db = await window.openArtifacts.use("db"); let wrote = true;' +
  ' try { await db.collection("votes").doc("snap").set({ n: 1 }); } catch (e) { wrote = false; }' +
  ' document.body.style.background = wrote ? "rgb(220,10,10)" : "rgb(10,200,30)"; })();' +
  '</script></body></html>';

describe('frame-host snapshot', () => {
  let tmp: string;
  let typeDir: string;
  const roots = new Map<string, string>();
  let daemon: Server;
  let server: TypeServer;
  let port: number;
  let sharedChrome: SharedChrome | null = null;
  const prevSettle = process.env.OPEN_ARTIFACTS_SNAPSHOT_SETTLE_MS;
  const sites = new Map<string, FrameSite>();
  const pages = new Map<string, string>();
  const calls: { path: string; body: unknown }[] = [];
  /** An address of this computer nobody answers at: a port that was just closed. */
  let closed: string;

  before(async () => {
    process.env.OPEN_ARTIFACTS_SNAPSHOT_SETTLE_MS = '250';
    if (CHROME) {
      const started = Date.now();
      sharedChrome = await startSharedChrome(CHROME);
      console.log(`Chrome's first start took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
    const gone = createServer();
    await new Promise<void>((r) => gone.listen(0, '127.0.0.1', r));
    closed = `http://127.0.0.1:${(gone.address() as AddressInfo).port}`;
    await new Promise((r) => gone.close(r));
    tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-snapshot-'));
    typeDir = join(tmp, 'page');
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(join(typeDir, 'artifact-type.json'), JSON.stringify({ name: 'Page', openArtifacts: { style: 'page' } }));
    writeFileSync(join(typeDir, 'SKILL.md'), '---\nname: page\ndescription: test\n---\n');
    const all = { db: true, assets: {}, room: {}, user: { scopes: ['profile'] }, comments: true };
    const make = (id: string, caps: Record<string, unknown>, html?: string): void => {
      const root = join(tmp, id);
      mkdirSync(root, { recursive: true });
      marker(root, caps);
      if (html !== undefined) writeFileSync(join(root, 'index.html'), html);
      roots.set(id, root);
    };
    make(MAIN, all, '<!doctype html><html><head><title>Main</title></head><body><p>main</p></body></html>');
    mkdirSync(join(tmp, MAIN, 'db', 'votes'), { recursive: true });
    writeFileSync(join(tmp, MAIN, 'db', 'votes', 'first.json'), JSON.stringify({ choice: 'noodles' }));
    make(OTHER, all, '<!doctype html><html><head><title>Other</title></head><body>other</body></html>');
    make(COLOR, {}, COLOR_PAGE);
    make(EMPTY, {});
    make(THROWS, {}, THROWING_PAGE);
    make(WRITES, { db: true }, WRITING_PAGE);
    make(RESTRICTED, {}, COLOR_PAGE);
    make(HOLDS, {}, HOLDING_PAGE);
    make(STUCK, {}, STUCK_PAGE);
    make(CUTS, {}, CUTTING_PAGE);
    make(TABS, {}, tabsPage(closed));
    make(LONG, {}, LONG_PAGE);

    // The daemon records every call: a snapshot makes none that tell anyone (no touch, wake, view or read mark).
    daemon = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const url = new URL(req.url ?? '/', 'http://x');
        calls.push({ path: url.pathname, body });
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/open-artifacts.type.artifact') return res.end(JSON.stringify({ id: url.searchParams.get('id'), agentName: 'Agent' }));
        if (url.pathname === '/api/open-artifacts.type.presence') return res.end(JSON.stringify({ presence: 'online', canSend: true, canSendSession: true, busy: false, agentName: 'Agent' }));
        res.end('{}');
      });
    });
    await new Promise<void>((r) => daemon.listen(0, '127.0.0.1', r));

    server = new TypeServer({
      mountSite: async (r, ctx) => {
        // One artifact's type is restricted (installed, or a project not trusted yet): its CSP and sandbox stay its own.
        const site = await mountFrameSite(r, { ...ctx, typeDir, page: true, ...(r.endsWith(RESTRICTED) ? { restricted: true, contentSecurityPolicy: installedTypeCsp([]), allowedNetworkOrigins: [] } : {}) });
        if (ctx.id === STUCK) {
          const serveContent = site.content.bind(site);
          site.content = async (req, res) => {
            if (req.url === '/stalled.png') return; // Chrome drops the pending request when the snapshot visit ends.
            await serveContent(req, res);
          };
        }
        sites.set(r, site);
        return site;
      },
      actions: localFrameActions,
      type: 'page',
      port: 0,
      secret: SECRET,
      idleMs: 0,
      contentHosts: true,
      archive: true,
      daemon: new TypeApi({ url: `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`, token: 'type-token' }),
      log: () => undefined,
    });
    await server.listen();
    port = server.port;
    for (const [id, root] of roots) {
      const r = await http(port, { method: 'POST', path: '/__open-artifacts/open', headers: { Authorization: `Bearer ${SECRET}` }, body: { id, root, title: 'Untitled page' } });
      assert.equal(r.status, 200, r.text);
      pages.set(id, new URL(r.json.url).pathname);
    }
  });

  after(async () => {
    await sharedChrome?.close();
    if (prevSettle === undefined) delete process.env.OPEN_ARTIFACTS_SNAPSHOT_SETTLE_MS;
    else process.env.OPEN_ARTIFACTS_SNAPSHOT_SETTLE_MS = prevSettle;
    server.close();
    await new Promise((r) => daemon.close(r));
    rmSync(tmp, { recursive: true, force: true });
  });

  const site = (id: string): FrameSite => sites.get(roots.get(id)!)!;
  const action = (name: string, id: string, args: Record<string, unknown> = {}): Promise<Reply> =>
    http(port, { method: 'POST', path: `/__open-artifacts/actions/${name}`, headers: { Authorization: `Bearer ${SECRET}` }, body: { id, args } });
  /** The inner shell's API under a path prefix (a snapshot visit's `/snapshot/<credential>/`, or the page's own). */
  const api = (prefix: string, name: string, body?: unknown): Promise<Reply> =>
    http(port, { method: body === undefined ? 'GET' : 'POST', path: `${prefix}api/frame/${name}`, headers: { Origin: `http://127.0.0.1:${port}` }, body });
  const visitPrefix = (url: string): string => new URL(url).pathname;

  // ---- local only, and the contract -------------------------------------------------------------------------------

  it('the core’s frameActions (what a hosted site serves) has no snapshot; frame-host’s has it, a read', async () => {
    assert.equal(Object.hasOwn(frameActions, 'snapshot'), false);
    assert.equal(localFrameActions.snapshot!.effect, 'read');
    for (const name of Object.keys(frameActions)) assert.equal(localFrameActions[name], frameActions[name], name);
    const listed = await http(port, { path: '/__open-artifacts/actions', headers: { Authorization: `Bearer ${SECRET}` } });
    const snap = listed.json.actions.find((a: { name: string }) => a.name === 'snapshot');
    assert.ok(snap, JSON.stringify(listed.json));
    assert.equal(snap.effect, 'read');
    assert.deepEqual(Object.keys(snap.schema.properties).sort(), ['after_ms', 'clicks', 'compare_capture', 'height', 'hovers', 'scheme', 'screens', 'scroll', 'wait_ms', 'width']);
    assert.deepEqual(snap.schema.properties.scheme.enum, ['light', 'dark']);
    assert.equal(snap.schema.properties.clicks.maxItems, 10);
    assert.equal(snap.schema.additionalProperties, false);
    assert.equal(Object.hasOwn(frameActions, PREVIEW_ACTION), false);
    assert.equal(localFrameActions[PREVIEW_ACTION].effect, 'read');
    assert.equal(listed.json.actions.some((a: { name: string }) => a.name === PREVIEW_ACTION), false);
  });

  it('refuses a size out of range or not an integer, and a scheme that is not light or dark, before Chrome', async () => {
    for (const args of [{ width: 319 }, { width: 3841 }, { height: 239 }, { height: 2161 }, { width: 400.5 }, { width: '400' }]) {
      const r = await action('snapshot', COLOR, args);
      assert.equal(r.status, 400, JSON.stringify(args));
      assert.equal(r.json.code, 'invalid_argument');
      assert.equal(r.json.message, 'snapshot: width is 320 to 3840 pixels, height 240 to 2160.');
    }
    for (const scheme of ['system', 'DARK', 1]) {
      const r = await action('snapshot', COLOR, { scheme });
      assert.equal(r.status, 400, String(scheme));
      assert.equal(r.json.code, 'invalid_argument');
    }
    for (const clicks of ['#a', [1], [''], ['  '], Array(11).fill('#a'), ['x'.repeat(501)]]) {
      const r = await action('snapshot', COLOR, { clicks });
      assert.equal(r.status, 400, JSON.stringify(clicks).slice(0, 80));
      assert.equal(r.json.code, 'invalid_argument');
      assert.equal(r.json.message, 'snapshot: clicks is a list of at most 10 selectors (strings), clicked in turn.');
    }
    for (const bad of [
      { scroll: -1 },
      { scroll: 1.5 },
      { scroll: '' },
      { screens: 0 },
      { screens: 13 },
      { screens: 'all' },
      { compare_capture: 'yes' },
      { hovers: ['#a'], clicks: Array(10).fill('#b') },
      { screens: true, clicks: ['#a'] },
      { compare_capture: true, scroll: 100 },
      { wait_ms: -1 },
      { wait_ms: 5001 },
      { after_ms: 50 },
      { after_ms: 5001 },
    ]) {
      const r = await action('snapshot', COLOR, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.code, 'invalid_argument', JSON.stringify(bad));
    }
    const missingCapture = await action('snapshot', COLOR, { compare_capture: true });
    assert.equal(missingCapture.status, 404);
    assert.equal(missingCapture.json.code, 'not_found');
    assert.equal(site(COLOR).snapshotVisits, 0);
  });

  it('with no Chrome, says unsupported and how to fix it; no visit is started', async () => {
    const before = process.env.OPEN_ARTIFACTS_CHROME;
    // A browser named that is not there is no browser (findChrome looks nowhere else then).
    process.env.OPEN_ARTIFACTS_CHROME = join(tmp, 'no-such-browser');
    try {
      assert.equal(findChrome(), null);
      const r = await action('snapshot', COLOR, {});
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.code, 'unsupported');
      assert.equal(r.json.fix, "Install Google Chrome, or set OPEN_ARTIFACTS_CHROME to a Chromium-based browser's path. Until then, ask the person to look at the page.");
      assert.equal(site(COLOR).snapshotVisits, 0);
      const preview = await action(PREVIEW_ACTION, COLOR);
      assert.equal(preview.status, 400, preview.text);
      assert.equal(preview.json.code, 'no_browser');
      assert.equal(site(COLOR).snapshotVisits, 0, 'a failed preview ends the visit');
    } finally {
      if (before === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
      else process.env.OPEN_ARTIFACTS_CHROME = before;
    }
  });

  // ---- the credential -------------------------------------------------------------------------------------------

  it('the credential is a read-only viewer of this artifact only, gone when the visit ends', async () => {
    const visit = site(MAIN).beginSnapshot();
    const prefix = visitPrefix(visit.url);
    assert.match(prefix, /^\/snapshot\/[A-Za-z0-9_-]{32}\/$/);
    try {
      const s = await api(prefix, 'session');
      assert.equal(s.status, 200, s.text);
      assert.equal(s.json.snapshot, true);
      assert.equal(s.json.id, MAIN);
      assert.deepEqual(s.json.comments, { available: false, count: 0 });
      assert.equal(s.json.agent.available, false);
      // The owner's level and name, so the page draws as the person sees it.
      const own = await api(pages.get(MAIN)!, 'session');
      assert.equal(own.json.snapshot, undefined, 'an ordinary view is not one');
      assert.deepEqual(s.json.grants, own.json.grants);
      assert.equal(s.json.me.name, own.json.me.name);
      // The inner shell's page itself answers under the credential.
      const shell = await http(port, { path: prefix });
      assert.equal(shell.status, 200);
      // Another artifact's address does not take this credential.
      const elsewhere = await api(`${pages.get(OTHER)}${prefix.slice(1)}`, 'session');
      assert.equal(elsewhere.status, 404);
      // A credential nobody was given is no visit.
      assert.equal((await api(`/snapshot/${'A'.repeat(32)}/`, 'session')).status, 404);
    } finally {
      visit.end();
    }
    assert.equal((await api(prefix, 'session')).status, 404, 'refused once the visit ended');
    assert.equal((await http(port, { path: prefix })).status, 404);
    assert.equal(site(MAIN).snapshotVisits, 0);
  });

  it('a restricted type keeps its sandbox and CSP under a snapshot', async () => {
    const own = await api(pages.get(RESTRICTED)!, 'session');
    assert.ok(own.json.sandbox, JSON.stringify(own.json));
    // Somebody else's type on this computer: the shell opens no link to another site for its page.
    assert.equal(own.json.outsideLinks, false);
    assert.equal('outsideLinks' in (await api(pages.get(MAIN)!, 'session')).json, false, 'the person\'s own type: links open');
    const index = (): Promise<Reply> =>
      http(port, { path: `/_f/${own.json.ver}/`, host: `${RESTRICTED}.frame.localhost:${port}`, headers: { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site', Referer: `http://127.0.0.1:${port}/` } });
    const csp = (await index()).headers['content-security-policy'];
    assert.ok(csp, 'a restricted page has a CSP');
    const visit = site(RESTRICTED).beginSnapshot();
    try {
      const s = await api(visitPrefix(visit.url), 'session');
      assert.equal(s.json.snapshot, true);
      assert.equal(s.json.sandbox, own.json.sandbox);
      assert.equal(s.json.contentOrigin, own.json.contentOrigin);
      assert.equal((await index()).headers['content-security-policy'], csp);
    } finally {
      visit.end();
    }
  });

  it('every write is refused, nothing changes, and nobody is told; reads still answer', async () => {
    const root = roots.get(MAIN)!;
    const was = tree(root);
    calls.length = 0;
    const visit = site(MAIN).beginSnapshot();
    const prefix = visitPrefix(visit.url);
    try {
      const gen = (await api(prefix, 'session')).json.brokerGen;
      const cap = async (c: string, method: string, arg: unknown): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
        const r = await api(prefix, 'cap', { cap: c, method, args: [arg], client: 'snapclient01', brokerGen: gen });
        assert.equal(r.status, 200, r.text);
        return r.json;
      };
      const writes: [string, string, unknown, string][] = [
        ['db', 'set', { path: 'votes/snap', data: { n: 1 } }, 'invalid_argument'],
        ['db', 'update', { path: 'votes/first', data: { n: 1 } }, 'invalid_argument'],
        ['db', 'delete', { path: 'votes/first' }, 'invalid_argument'],
        ['db', 'add', { path: 'votes', data: { n: 1 } }, 'invalid_argument'],
        ['db', 'acquire', { path: 'votes/first' }, 'invalid_argument'],
        ['db', 'release', { path: 'votes/first' }, 'invalid_argument'],
        ['artifact', 'publish', { files: { 'notes.txt': { text: 'n' } } }, 'not_writer'],
        ['artifact', 'publish', { html: '<p>replaced</p>' }, 'not_writer'],
        ['artifact', 'edit', {}, 'not_writer'],
        ['assets', 'delete', { id: 'x' }, 'not_writer'],
        ['comments', 'create', { body: 'hi', anchor: {} }, 'forbidden'],
        ['comments', 'reply', { id: 'x', body: 'hi' }, 'forbidden'],
        ['comments', 'resolve', { id: 'x' }, 'forbidden'],
        ['comments', 'move', { id: 'x' }, 'forbidden'],
        ['comments', 'delete', { id: 'x' }, 'forbidden'],
        ['comments', 'sendToAgent', { id: 'x' }, 'forbidden'],
        ['room', 'emit', { topic: 't', data: 1 }, 'not_permitted'],
        ['room', 'presence', { state: { x: 1 } }, 'not_permitted'],
        ['room', 'sendToAgentSession', { text: 'hi' }, 'not_permitted'],
        ['permissions', 'manage', {}, 'not_permitted'],
      ];
      for (const [c, method, arg, code] of writes) {
        const r = await cap(c, method, arg);
        assert.equal(r.error?.code, code, `${c}.${method}: ${JSON.stringify(r)}`);
      }
      // The inner shell's own writes: an upload, a title, the agent.
      const upload = await http(port, { method: 'POST', path: `${prefix}api/frame/upload`, headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'image/png' }, body: 'x' });
      assert.equal(upload.json?.error?.code, 'not_granted', upload.text);
      assert.deepEqual((await api(prefix, 'title', { title: 'Renamed' })).json, { applied: false });
      assert.equal((await api(prefix, 'agent', { text: 'hello' })).status, 403);
      assert.deepEqual((await api(prefix, 'activity', {})).json, { working: false, available: false });
      // Reads answer as usual.
      const read = await cap('db', 'get', { path: 'votes/first' });
      assert.ok(!read.error, JSON.stringify(read));
      assert.deepEqual(JSON.stringify(read.result).includes('noodles'), true);
      assert.ok(!(await cap('artifact', 'metadata', {})).error);
      assert.ok(!(await cap('room', 'peers', {})).error);
    } finally {
      visit.end();
    }
    assert.deepEqual(tree(root), was, 'the artifact folder is as it was');
    assert.ok(!existsSync(join(root, '_blobs')) || readdirSync(join(root, '_blobs')).length === 0, 'no asset stored');
    const told = calls.filter((c) => !['/api/open-artifacts.type.artifact', '/api/open-artifacts.type.presence'].includes(c.path));
    assert.deepEqual(told, [], 'the daemon was told nothing');
  });

  it('its event stream says hello with no peers, and an open view never sees it', async () => {
    const own = await stream(port, `${pages.get(MAIN)}api/frame/events?c=ownerclient01`);
    assert.equal(own.status, 200);
    assert.equal(own.events[0].t, 'hello');
    const visit = site(MAIN).beginSnapshot();
    try {
      const quiet = await stream(port, `${visitPrefix(visit.url)}api/frame/events?c=snapclient01`);
      assert.equal(quiet.status, 200);
      assert.deepEqual(quiet.events, [{ t: 'hello', ver: site(MAIN).ver, brokerGen: site(MAIN).brokerGen, peers: [], count: 0 }]);
      await sleep(300);
      quiet.close();
    } finally {
      visit.end();
    }
    await sleep(200);
    assert.deepEqual(heard(own.events), [], 'no snapshot peer, files or rewired event for the open view');
    own.close();
  });

  // ---- _agent/ is inert --------------------------------------------------------------------------------------------

  it('_agent/snapshots/ is inert: no new version, no event, not served, listed, archived or synced', async () => {
    const root = roots.get(MAIN)!;
    const s = site(MAIN);
    const ver = s.ver;
    const gen = s.brokerGen;
    const own = await stream(port, `${pages.get(MAIN)}api/frame/events?c=ownerclient02`);
    mkdirSync(join(root, '_agent', 'snapshots'), { recursive: true });
    const name = 'snapshot-2026-01-01T00-00-00-000Z.png';
    writeFileSync(join(root, '_agent', 'snapshots', name), 'png');
    s.noteChanges([`_agent/snapshots/${name}`, '_agent/snapshots', '_agent']);
    assert.equal(s.filesChanged(), false, 'the manifest is the same');
    assert.equal(s.ver, ver);
    assert.equal(s.brokerGen, gen);
    await sleep(200);
    assert.deepEqual(heard(own.events), [], 'no reload');
    own.close();
    // Not served on the page's origin, nor on the inner shell's.
    const host = `${MAIN}.frame.localhost:${port}`;
    for (const path of [`/_f/${ver}/_agent/snapshots/${name}`, `/_f/v/_agent/snapshots/${name}`]) {
      assert.equal((await http(port, { path, host })).status, 404, path);
    }
    assert.equal((await http(port, { path: `${pages.get(MAIN)}_agent/snapshots/${name}` })).status, 404);
    // Not among `info`'s files.
    const info = await action('info', MAIN);
    assert.ok(!info.json.info.files.some((f: { path: string }) => f.path.startsWith('_agent')), JSON.stringify(info.json.info.files));
    // Not in the archive (export, duplicate from a site), and never Link-synced.
    const zip = await new Promise<Buffer>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: `/__open-artifacts/archive?id=${MAIN}`, headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${SECRET}` } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('error', reject);
      req.end();
    });
    const names = zipEntries(zip).entries.map((e) => e.name);
    assert.ok(names.some((n) => n.endsWith('index.html')), names.join(','));
    assert.ok(!names.some((n) => n.includes('_agent')), names.join(','));
    assert.equal(archiveIncludes(`_agent/snapshots/${name}`), false);
    assert.equal(linkSynced(`_agent/snapshots/${name}`), false);
  });

  // ---- with Chrome ---------------------------------------------------------------------------------------------

  it('the internal preview returns only an inline JPEG and leaves no files or visits behind', WITH_CHROME, async () => {
    const root = roots.get(WRITES)!;
    const before = tree(root);
    const result = await action(PREVIEW_ACTION, WRITES, { width: 400, height: 300 });
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(Object.keys(result.json), ['image']);
    assert.match(result.json.image, /^data:image\/jpeg;base64,\/9j\//);
    const jpeg = Buffer.from(result.json.image.split(',')[1], 'base64');
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    assert.ok(frame >= 0, 'baseline JPEG frame');
    assert.deepEqual([jpeg.readUInt16BE(frame + 7), jpeg.readUInt16BE(frame + 5)], [1100, 680]);
    assert.deepEqual(tree(root), before, 'the page’s write on load was refused');
    assert.equal(existsSync(join(root, '_agent', 'snapshots')), false);
    assert.equal(site(WRITES).snapshotVisits, 0, 'the preview ends the visit');
  });

  it('the internal preview turns through a long page by the screen, and says when there is no such screen', WITH_CHROME, async () => {
    const [first, second, past] = await Promise.all([
      action(PREVIEW_ACTION, LONG, { page: 1 }),
      action(PREVIEW_ACTION, LONG, { page: 2 }),
      action(PREVIEW_ACTION, LONG, { page: 3 }),
    ]);
    assert.equal(first.status, 200, first.text);
    assert.equal(second.status, 200, second.text);
    // Three bands of 300 px in a window 680 px high.
    assert.deepEqual([first.json.page, first.json.count, second.json.page, second.json.count], [1, 2, 2, 2]);
    assert.notEqual(first.json.image, second.json.image);
    assert.deepEqual([past.status, past.json.code], [400, 'no_page']);
    for (const page of [0, 1.5, '2']) assert.equal((await action(PREVIEW_ACTION, LONG, { page })).json.code, 'invalid_argument');
    assert.equal(site(LONG).snapshotVisits, 0, 'every preview ends its visit');
  });

  it('draws the page in the light scheme by default and in the dark one when asked', WITH_CHROME, async () => {
    const light = await action('snapshot', COLOR, { width: 400, height: 300 });
    assert.equal(light.status, 200, light.text);
    assert.equal(light.json.scheme, 'light');
    assert.equal(light.json.width, 400);
    assert.match(light.json.image, /[/\\]_agent[/\\]snapshots[/\\]snapshot-[0-9TZ-]+\.png$/);
    assert.equal(light.json.bytes, statSync(light.json.image).size);
    let png = readPng(readFileSync(light.json.image));
    assert.deepEqual([png.width, png.height], [400, 300]);
    assert.deepEqual(png.pixel(200, 150).slice(0, 3), [10, 200, 30]);
    const dark = await action('snapshot', COLOR, { width: 400, height: 300, scheme: 'dark' });
    assert.equal(dark.status, 200, dark.text);
    assert.equal(dark.json.scheme, 'dark');
    png = readPng(readFileSync(dark.json.image));
    assert.deepEqual(png.pixel(200, 150).slice(0, 3), [20, 30, 140]);
    assert.equal(site(COLOR).snapshotVisits, 0, 'the visit ended');
  });

  it('answers with an outline of what the page shows and the problems a person would see', WITH_CHROME, async () => {
    const [r, clean] = await Promise.all([
      action('snapshot', CUTS, { width: 400, height: 300 }),
      action('snapshot', COLOR, { width: 400, height: 300 }),
    ]);
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.outline, /^Scrolled to 0 of \d+/);
    assert.match(r.json.outline, /"Plans"/);
    const problems: string[] = r.json.problems;
    assert.ok(problems.some((p) => p.startsWith('script error:') && p.includes('late boom')), problems.join('\n'));
    assert.ok(problems.some((p) => p.startsWith('text is cut off in ') && p.includes('p')), problems.join('\n'));
    assert.match(r.json.note, /outline is what the page shows/);
    assert.equal(clean.status, 200, clean.text);
    assert.equal(typeof clean.json.outline, 'string');
    assert.deepEqual(clean.json.problems, []);
  });

  it('names the files the page asked for that did not load and its console errors, never the runtime\'s own', WITH_CHROME, async () => {
    const [r, clean] = await Promise.all([
      action('snapshot', TABS, { width: 600, height: 400 }),
      action('snapshot', COLOR, { width: 400, height: 300 }),
    ]);
    assert.equal(r.status, 200, r.text);
    const problems: string[] = r.json.problems;
    const all = problems.join('\n');
    assert.ok(problems.includes('failed to load: image images/missing.png (404 Not Found)'), all);
    // A file only the stylesheet names counts too.
    assert.ok(problems.includes('failed to load: font fonts/gone.woff2 (404 Not Found)'), all);
    assert.ok(problems.some((p) => /^console error: oops from the page \(at index\.html:\d+\)$/.test(p)), all);
    // Another site this computer did not reach is named, and marked as not the page's doing.
    const away = problems.find((p) => p.startsWith(`failed to load: script ${closed}/lib.js (net::ERR_CONNECTION_REFUSED: this computer did not reach that site`));
    assert.ok(away, all);
    assert.ok(!/_runtime|_files\.json/.test(all), all);
    assert.deepEqual(r.json.images, [r.json.image]);
    // A page with nothing wrong has no problems: nothing of the viewer around it, or of the runtime, is the page's.
    assert.deepEqual(clean.json.problems, []);
  });

  it('lists what can be clicked, clicks in turn with a picture after each, and ends the list at the first click that fails', WITH_CHROME, async () => {
    const r = await action('snapshot', TABS, { width: 600, height: 400, clicks: ['role=tab[name="Second"]', '#nothing-here', 'role=tab[name="First"]'] });
    assert.equal(r.status, 200, r.text);
    const lines = String(r.json.clickable).split('\n');
    assert.ok(lines.includes('role=tab[name="First"] — selected'), r.json.clickable);
    // The page's words are shown with what hides in them written out.
    assert.ok(lines.includes('role=tab[name="Second\\u200b\\u202e"]'), r.json.clickable);
    assert.ok(!/[\u200b\u202e]/.test(r.text), 'no character that shows nothing is left in the answer');
    const images: string[] = r.json.images;
    assert.equal(images.length, 2, JSON.stringify(images));
    assert.equal(images[0], r.json.image);
    assert.match(images[1]!, /snapshot-.*-1\.png$/);
    assert.deepEqual(readPng(readFileSync(images[0]!)).pixel(300, 300), [10, 200, 30], 'the first tab before the clicks');
    assert.deepEqual(readPng(readFileSync(images[1]!)).pixel(300, 300), [200, 20, 160], 'the second tab after its click');
    assert.equal(r.json.problems[0], 'click 2 did not work, and the clicks after it were not made: #nothing-here (nothing on screen matches it)');
    assert.match(r.json.note, /images holds every picture/);
    assert.equal(site(TABS).snapshotVisits, 0, 'the visit ended');
    // What the page shows and offers after the click that worked is in the answer too, beside the view before it.
    assert.ok(String(r.json.clickable_after).split('\n').some((line) => /^role=tab\[name="Second.*"\] — selected$/.test(line)), r.json.clickable_after);
    assert.ok(!String(r.json.clickable_after).split('\n').includes('role=tab[name="First"] — selected'), r.json.clickable_after);
    assert.equal(typeof r.json.outline_after, 'string');
    assert.match(r.json.note, /outline_after and clickable_after/);
    // Without hovers or clicks there is no after.
    const still = await action('snapshot', TABS, { width: 600, height: 400 });
    assert.ok(!('outline_after' in still.json) && !('clickable_after' in still.json) && !/outline_after/.test(still.json.note));
  });

  it('clicks what shows some words (text=), the innermost element that has them', WITH_CHROME, async () => {
    const r = await action('snapshot', TABS, { width: 600, height: 400, clicks: ['text=second', 'text="First"', 'text=No such words'] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.images.length, 3, JSON.stringify(r.json.images));
    assert.deepEqual(readPng(readFileSync(r.json.images[1]!)).pixel(300, 300), [200, 20, 160], 'the second tab, by a part of its words whatever their case');
    assert.deepEqual(readPng(readFileSync(r.json.images[2]!)).pixel(300, 300), [10, 200, 30], 'the first tab, by its whole words');
    assert.equal(r.json.problems[0], 'click 3 did not work, and the clicks after it were not made: text=No such words (nothing on screen matches it)');
  });

  it('supports scroll, screens, compare_capture, hovers, and after_ms motion verification', WITH_CHROME, async () => {
    // 1. Multi-screen capture of 3 stacked 300px bands
    const multi = await action('snapshot', LONG, { width: 400, height: 300, screens: 3 });
    assert.equal(multi.status, 200, multi.text);
    assert.deepEqual(multi.json.screen_offsets, [0, 300, 600]);
    assert.equal(multi.json.images.length, 3);
    assert.deepEqual(readPng(readFileSync(multi.json.images[0])).pixel(20, 20), [200, 40, 40], 'band 1 red');
    assert.deepEqual(readPng(readFileSync(multi.json.images[1])).pixel(20, 20), [40, 180, 60], 'band 2 green');
    assert.deepEqual(readPng(readFileSync(multi.json.images[2])).pixel(20, 20), [40, 90, 220], 'band 3 blue');

    // 1b. When screens < total screens, offsets space evenly from top (0) to bottom (600) so the bottom is covered
    const sampled = await action('snapshot', LONG, { width: 400, height: 300, screens: 2 });
    assert.equal(sampled.status, 200, sampled.text);
    assert.deepEqual(sampled.json.screen_offsets, [0, 600]);
    assert.deepEqual(readPng(readFileSync(sampled.json.images[0])).pixel(20, 20), [200, 40, 40], 'top band red');
    assert.deepEqual(readPng(readFileSync(sampled.json.images[1])).pixel(20, 20), [40, 90, 220], 'bottom band blue');

    // 2. Scroll to selector + after_ms motion check on animated band 2
    const moving = await action('snapshot', LONG, { width: 400, height: 300, scroll: '#b2', after_ms: 400 });
    assert.equal(moving.status, 200, moving.text);
    assert.equal(moving.json.images.length, 2);
    assert.deepEqual(moving.json.motion, { after_ms: 400, changed: true });

    // Static page with after_ms reports changed: false
    const still = await action('snapshot', COLOR, { width: 320, height: 240, after_ms: 250 });
    assert.equal(still.status, 200, still.text);
    assert.deepEqual(still.json.motion, { after_ms: 250, changed: false });

    // 3. Real CSS :hover verification
    const hovered = await action('snapshot', LONG, { width: 400, height: 300, hovers: ['#hover-card'] });
    assert.equal(hovered.status, 200, hovered.text);
    assert.equal(hovered.json.images.length, 2);
    assert.deepEqual(readPng(readFileSync(hovered.json.images[0])).pixel(200, 150), [220, 140, 20], 'before hover');
    assert.deepEqual(readPng(readFileSync(hovered.json.images[1])).pixel(200, 150), [160, 30, 210], 'after hover');

    // 3b. Clicking a right-edge button inside an overflow:hidden box must not scroll that box sideways
    const edgeClick = await action('snapshot', LONG, { width: 400, height: 300, clicks: ['#edge-btn'] });
    assert.equal(edgeClick.status, 200, edgeClick.text);
    assert.equal(edgeClick.json.images.length, 2);
    assert.deepEqual(readPng(readFileSync(edgeClick.json.images[1])).pixel(360, 20), [0, 220, 200], 'edge button clicked');
    assert.deepEqual(readPng(readFileSync(edgeClick.json.images[1])).pixel(20, 20), [200, 40, 40], 'overflow:hidden container did not scroll sideways');

    // 4. compare_capture pairs original screens with current offsets and runs carry-over check
    const capDir = join(roots.get(LONG)!, '_agent', 'capture', 'screens');
    mkdirSync(capDir, { recursive: true });
    writeFileSync(join(capDir, '01.png'), 'orig1');
    writeFileSync(join(capDir, '02.png'), 'orig2');
    writeFileSync(
      join(roots.get(LONG)!, '_agent', 'capture', 'capture.json'),
      JSON.stringify({
        source: 'https://orig.example/post',
        url: 'https://orig.example/post',
        width: 400,
        height: 300,
        screens: [
          { path: join(capDir, '01.png'), y: 0, width: 400, height: 300 },
          { path: join(capDir, '02.png'), y: 600, width: 400, height: 300 },
        ],
        written: [{ path: 'assets/css/site.css', url: 'https://orig.example/site.css', kind: 'stylesheet' }],
      }),
    );
    const cmp = await action('snapshot', LONG, { compare_capture: true });
    assert.equal(cmp.status, 200, cmp.text);
    assert.equal(cmp.json.pairs.length, 2);
    assert.equal(cmp.json.pairs[0].y, 0);
    assert.equal(cmp.json.pairs[1].y, 600);
    assert.deepEqual(readPng(readFileSync(cmp.json.pairs[1].current)).pixel(20, 20), [40, 90, 220], 'paired second shot scrolled to y=600');
    assert.ok(cmp.json.problems.some((p: string) => p.includes('capture saved 1 stylesheet(s) under assets/css/')), JSON.stringify(cmp.json.problems));
    rmSync(join(roots.get(LONG)!, '_agent', 'capture'), { recursive: true, force: true });
  });

  it('an artifact with no index.html, a page that throws on load, and a restricted page answer before the snapshot deadline', WITH_CHROME, async () => {
    await Promise.all(
      [EMPTY, THROWS, RESTRICTED].map(async (id) => {
        const started = Date.now();
        const r = await action('snapshot', id, { width: 400, height: 300 });
        const took = Date.now() - started;
        assert.equal(r.status, 200, `${id}: ${r.text}`);
        // Allow headless Chrome to start on a busy runner while keeping the check below its 45-second deadline.
        assert.ok(took < 25_000, `${id} took ${took} ms`);
        assert.ok(existsSync(r.json.image));
      }),
    );
  });

  it('captures the page after its reveal hold, and the problem card when a page never signals ready', WITH_CHROME, async () => {
    const capture = async (id: string, waitMs: number) => {
      const started = performance.now();
      const r = await action('snapshot', id, { width: 400, height: 300 });
      const took = Math.round(performance.now() - started);
      assert.equal(r.status, 200, `${id}: ${r.text}`);
      assert.ok(took >= waitMs && took < 45_000, `${id} took ${took} ms (the shell waits ${waitMs} ms)`);
      return readPng(readFileSync(r.json.image));
    };
    const [held, stuck] = await Promise.all([capture(HOLDS, 5_000), capture(STUCK, 8_000)]);
    assert.deepEqual(held.pixel(0, 0), [10, 200, 30], 'the held page is visible');
    const tint = stuck.pixel(0, 0);
    // The overlay blends the shell and page backgrounds. Allow for rounding in Chrome's compositor.
    assert.ok([221, 243, 219].every((expected, i) => Math.abs(tint[i]! - expected) <= 2), `expected the problem overlay, got rgb(${tint.join(', ')})`);
  });

  it('a page that writes on load is refused, and the store is unchanged; an open view sees nothing', WITH_CHROME, async () => {
    const root = roots.get(WRITES)!;
    const was = tree(root);
    calls.length = 0;
    const own = await stream(port, `${pages.get(WRITES)}api/frame/events?c=ownerclient03`);
    const r = await action('snapshot', WRITES, { width: 400, height: 300 });
    assert.equal(r.status, 200, r.text);
    const png = readPng(readFileSync(r.json.image));
    assert.deepEqual(png.pixel(200, 150).slice(0, 3), [10, 200, 30], 'the page saw its write refused');
    assert.deepEqual(tree(root), was, 'nothing written');
    assert.ok(!existsSync(join(root, 'db', 'votes', 'snap.json')));
    await sleep(200);
    assert.deepEqual(heard(own.events), [], 'no peer joined, no reload');
    own.close();
    const told = calls.filter((c) => !['/api/open-artifacts.type.artifact', '/api/open-artifacts.type.presence'].includes(c.path));
    assert.deepEqual(told, [], 'the daemon was told nothing');
  });

  it('afterwards no visit is under way and no snapshot stream is left open (the site is not kept mounted by it)', WITH_CHROME, async () => {
    const entries = (server as unknown as { byId: Map<string, { streams: number }> }).byId;
    const deadline = Date.now() + 5000;
    const open = (): string[] => [COLOR, EMPTY, THROWS, RESTRICTED, HOLDS, STUCK, CUTS].filter((id) => entries.get(id)!.streams !== 0 || site(id).snapshotVisits !== 0);
    while (open().length && Date.now() < deadline) await sleep(50);
    assert.deepEqual(open(), []);
  });

  it(`keeps the last ${SNAPSHOTS_KEPT} snapshots`, async () => {
    const dir = join(roots.get(COLOR)!, '_agent', 'snapshots');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < SNAPSHOTS_KEPT + 3; i++) writeFileSync(join(dir, `snapshot-2000-01-01T00-00-${String(i).padStart(2, '0')}-000Z.png`), 'x');
    if (!CHROME) return;
    const r = await action('snapshot', COLOR, { width: 320, height: 240 });
    assert.equal(r.status, 200, r.text);
    const left = readdirSync(dir).filter((n) => n.endsWith('.png'));
    assert.equal(left.length, SNAPSHOTS_KEPT);
    assert.ok(left.includes(r.json.image.split(/[/\\]/).pop()), 'the new one is kept');
  });
});

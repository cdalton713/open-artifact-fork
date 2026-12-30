/**
 * Optional HTTPS access to the person's library from another device (`owner-access.ts`, `open-artifacts access …`),
 * against an in-process daemon, the in-process command line and a certificate made here for `library.test`: signing in
 * with a code, what a signed-in browser may and may not reach, when codes and sessions end, and what a restart, a
 * disable, a bad certificate and a damaged port map leave.
 *
 * The browser's part (the sign-in page, the Access settings, an editor and a frame on ports of their own, a live
 * change) is `e2e/owner-access.test.mjs`.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { artifactIdOf, type LibraryAccessStatus, type RemoteDevice } from '@openartifactsai/protocol';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { OwnerAccess, type OwnerStatus } from '../src/owner-access.ts';
import { deviceOf } from '../src/owner-devices.ts';
import { selfSignedCert } from '../../../e2e/lib/self-signed-cert.mjs';

const slidesBuilt = fs.existsSync(path.join(import.meta.dirname, '..', '..', '..', 'artifact-types', 'slides', 'scripts', 'cli.mjs'));

/** Two ports of this computer in a row: the first free, the one above it kept in use. Outside the usual range of ports given to clients. */
async function reservePorts(): Promise<{ port: number; busy: net.Server }> {
  const listen = (port: number): Promise<net.Server> =>
    new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server));
    });
  for (let i = 0; i < 20; i++) {
    const port = randomInt(17000, 30000);
    const library = await listen(port).catch(() => null);
    if (!library) continue;
    const busy = await listen(port + 1).catch(() => null);
    await new Promise((resolve) => library.close(resolve));
    if (busy) return { port, busy };
  }
  throw new Error('Could not reserve two adjacent test ports.');
}

interface Answer {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  text: string;
}
interface Ask {
  headers?: OutgoingHttpHeaders;
  body?: string;
  method?: string;
}

describe('the name of a signed-in browser', () => {
  const webkit = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0';
  const cases: Array<[agent: string | undefined, name: ReturnType<typeof deviceOf>]> = [
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) ${webkit} Version/27.1 Mobile/15E148 Safari/604.1`, { browser: 'Safari', system: 'iPhone' }],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) ${webkit} CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1`, { browser: 'Chrome', system: 'iPhone' }],
    [`Mozilla/5.0 (iPad; CPU OS 27_1 like Mac OS X) ${webkit} FxiOS/148.0 Mobile/15E148 Safari/605.1.15`, { browser: 'Firefox', system: 'iPad' }],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Version/27.1 Safari/605.1.15`, { browser: 'Safari', system: 'Mac' }],
    [`Mozilla/5.0 (Linux; Android 10; K) ${chrome} Mobile Safari/537.36`, { browser: 'Chrome', system: 'Android' }],
    [`Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, { browser: 'Samsung Internet', system: 'Android' }],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/143.0.0.0`, { browser: 'Edge', system: 'Windows' }],
    [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${chrome} Safari/537.36`, { browser: 'Chrome', system: 'ChromeOS' }],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:148.0) Gecko/20100101 Firefox/148.0', { browser: 'Firefox', system: 'Linux' }],
    ['<b>curl</b>/8.9', {}],
    [undefined, {}],
  ];
  for (const [agent, name] of cases) it(`${name.browser ?? 'nothing'} on ${name.system ?? 'nothing'}`, () => assert.deepEqual(deviceOf(agent), name));
});

describe('HTTPS owner library', () => {
  let daemon: Daemon;
  let origin: string;
  let cert: string;
  let key: string;
  let ca: string;
  let port: number;
  let busy: net.Server;
  let homeDir: string;
  let shellDir: string;

  const start = (): Promise<Daemon> => startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null, shellDir, homeDir });
  const access = (...args: string[]) => runTestCli(['access', ...args]);
  const cli = async (...args: string[]): Promise<OwnerStatus> => {
    const result = await access(...args, '--json');
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout) as OwnerStatus;
  };
  /** A request to `library.test`, which only this function knows to be this computer. */
  const send = (address: string, { headers, body, method = body ? 'POST' : 'GET' }: Ask = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const lookup: net.LookupFunction = (_name, options, done) => (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
      const request = https.request(address, { method, headers, servername: 'library.test', agent: false, ca, lookup }, (res) => {
        let text = '';
        res.on('data', (data) => (text += data));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      request.on('error', reject);
      request.end(body);
    });
  const login = (code: string, { keep = false, ...headers }: { keep?: boolean; cookie?: string; 'user-agent'?: string } = {}): Promise<Answer> =>
    send(origin, { headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: 'code=' + code + (keep ? '&keep=1' : '') });
  const cookieOf = (signed: Answer): string => signed.headers['set-cookie']![0]!.split(';')[0]!;
  /** Signs a browser in with a new code: its session's cookie. `keep`: with "Stay signed in on this device" ticked. */
  const signIn = async (as: Parameters<typeof login>[1] = {}): Promise<string> => cookieOf(await login((await cli('code')).loginCode!, as));
  const devices = async (): Promise<RemoteDevice[]> => (await cli('devices')).devices!;
  const devicesFile = (): string => path.join(TEST_HOME, 'owner-devices.json');
  const restart = async (): Promise<void> => {
    daemon.close();
    await daemon.drained();
    daemon = await start();
  };
  const artifacts = async (cookie: string): Promise<Answer> => send(api('artifacts'), { headers: { cookie } });
  const api = (route: string): string => origin + '/api/open-artifacts.' + route;
  const postAs = (cookie: string) => (route: string, body: unknown, extra: OutgoingHttpHeaders = {}) =>
    send(api(route), { headers: { cookie, origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
  const daemonLog = (): string => fs.readFileSync(path.join(TEST_HOME, 'logs', 'daemon.log'), 'utf8');

  before(async () => {
    const tmp = tempDir('open-artifacts-owner-access-');
    cert = path.join(tmp, 'cert.pem');
    key = path.join(tmp, 'key.pem');
    const pem = selfSignedCert(['library.test']);
    fs.writeFileSync(cert, pem.cert);
    fs.writeFileSync(key, pem.key);
    ca = pem.cert;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = path.join(tmp, 'servers');
    shellDir = path.join(tmp, 'shell');
    homeDir = path.join(tmp, 'home-ui');
    fs.mkdirSync(shellDir);
    fs.mkdirSync(path.join(homeDir, 'library'), { recursive: true });
    fs.writeFileSync(path.join(homeDir, 'library', 'index.html'), '<!doctype html><title>Library</title>');
    daemon = await start();
    ({ port, busy } = await reservePorts());
    origin = `https://library.test:${port}`;
    assert.deepEqual(await cli('status'), { enabled: false });
    const invalid = await access('enable', '--host', '127.0.0.1', '--name', 'mismatch.test', '--port', String(port), '--cert', cert, '--key', key);
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /certificate must be valid/);
    assert.deepEqual(await cli('status'), { enabled: false });
    const enabled = await cli('enable', '--host', '127.0.0.1', '--port', String(port), '--name', 'library.test', '--cert', cert, '--key', key);
    assert.equal(enabled.origin, origin);
    assert.ok(enabled.loginCode);
  });

  after(async () => {
    busy?.close();
    daemon?.close();
    await daemon?.drained();
  });

  it('only one use per code. No daemon control, no auth by Host or a loopback token', async () => {
    const listUrl = api('artifacts');
    assert.equal((await send(listUrl)).status, 401);
    assert.equal((await send(listUrl, { headers: { authorization: 'Bearer ' + daemon.token } })).status, 401);
    assert.equal((await send(listUrl, { headers: { host: 'localhost:' + port } })).status, 421);
    assert.equal((await login('incorrect')).status, 401);
    const first = await cli('code');
    // Twelve characters in groups of four, without the letters people mistake for digits.
    assert.match(first.loginCode!, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    const second = await cli('code');
    assert.equal((await login(first.loginCode!)).status, 401);
    // Typed back on a phone: lower case, spaces for dashes, O for 0 and I or L for 1 all work.
    const typed = second.loginCode!.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
    const signed = await login(encodeURIComponent(typed));
    assert.equal(signed.status, 303);
    assert.match(signed.headers['set-cookie']![0]!, /HttpOnly; Secure; SameSite=Strict/);
    const cookie = cookieOf(signed);
    assert.equal((await login(second.loginCode!)).status, 401);
    assert.equal((await send(listUrl, { headers: { cookie } })).status, 200);
    assert.equal((await send(listUrl, { headers: { cookie, origin: 'https://elsewhere.invalid' } })).status, 403);
    for (const route of ['/mcp', '/__harness', '/api/open-artifacts.owner.access', '/api/open-artifacts.tools.call', '/api/open-artifacts.config.set']) {
      assert.equal((await send(origin + route, { headers: { cookie } })).status, 404, route);
    }
    assert.equal((await cli('status')).loginCode, undefined);
    assert.ok(!daemonLog().includes(second.loginCode!));
  });

  it("media settings reach the library over HTTPS for the person; an agent's session is refused there too", async () => {
    const cookie = await signIn();
    const post = postAs(cookie);
    const listed = await send(api('media.list'), { headers: { cookie } });
    assert.equal(listed.status, 200, listed.text);
    assert.ok(Array.isArray(JSON.parse(listed.text).kinds));
    const set = await post('media.set', { limits: { image: 7 } });
    assert.equal(set.status, 200, set.text);
    assert.equal(JSON.parse(set.text).limits.image, 7);
    const agent = { 'x-open-artifacts-agent': 'dsh session e2e-owner' };
    for (const [route, body] of [
      ['media.set', { limits: { image: 1 } }],
      ['media.tools', {}],
      ['media.artifact', { id: 'art_x', kind: 'image' }],
      ['grants.answer', { id: 'x', answer: 'allow' }],
    ] as const) {
      const refused = await post(route, body, agent);
      assert.equal(refused.status, 403, `${route}: ${refused.text}`);
      assert.equal(JSON.parse(refused.text).code, 'not_granted', route);
    }
    assert.equal(JSON.parse((await send(api('media.list'), { headers: { cookie } })).text).limits.image, 7, 'nothing the agent sent was kept');
  });

  it("send targets reach the library over HTTPS, but for a sign-in, which is this computer's", async () => {
    const cookie = await signIn();
    const post = postAs(cookie);
    const set = await post('send.set', { name: 'gdocs', target: { provider: 'google', settings: { clientId: 'x.apps.googleusercontent.com' }, secrets: { clientSecret: 'owner-secret-0123456789' } } });
    assert.equal(set.status, 200, set.text);
    assert.ok(!set.text.includes('owner-secret-0123456789'));
    const refused = await post('send.signin', { name: 'gdocs' });
    assert.equal(refused.status, 403, refused.text);
    assert.match(JSON.parse(refused.text).message, /on the computer Open Artifacts runs on/);
    assert.equal((await send(api('send.callback') + '?code=x&state=y', { headers: { cookie } })).status, 404);
    assert.equal((await post('send.remove', { name: 'gdocs' }, { 'x-open-artifacts-agent': 'dsh session e2e-owner' })).status, 403);
    const targets = JSON.parse((await send(api('send.list'), { headers: { cookie } })).text).targets as Array<{ name: string }>;
    assert.deepEqual(targets.map((t) => t.name), ['gdocs']);
    assert.equal((await post('send.remove', { name: 'gdocs' })).status, 200);
  });

  it('cancels a code after five wrong tries', async () => {
    const { loginCode } = await cli('code');
    for (let i = 0; i < 5; i++) {
      const wrong = await login('ZZZZ-ZZZZ-ZZZ' + i);
      assert.equal(wrong.status, 401);
      assert.match(wrong.text, /role=alert/);
    }
    assert.equal((await login(loginCode!)).status, 401, 'the code must stop working after five wrong tries');
    assert.match(daemonLog(), /sign-in code was cancelled after 5 wrong tries/);
    assert.equal((await login((await cli('code')).loginCode!)).status, 303);
  });

  it('signs out only this browser and shows connection status without secrets', async () => {
    const first = { cookie: await signIn() };
    const other = { cookie: await signIn() };
    const status = api('access.status');
    assert.deepEqual(JSON.parse((await send(status, { headers: first })).text), { agentAccess: 'protected', remote: { origin, signedIn: true } });
    const here = (await (await fetch(`${daemon.origin}/api/open-artifacts.access.status`)).json()) as LibraryAccessStatus;
    assert.deepEqual({ ...here.remote, devices: here.remote!.devices!.length > 1 }, { origin, signedIn: false, devices: true });
    const signOut = origin + '/_open-artifacts/sign-out';
    assert.equal((await send(signOut, { headers: first })).status, 403);
    assert.equal((await send(signOut, { headers: { ...first, origin: 'https://other.invalid' }, method: 'POST' })).status, 403);
    const signedOut = await send(signOut, { headers: { ...first, origin }, method: 'POST' });
    assert.equal(signedOut.status, 303);
    assert.match(signedOut.headers['set-cookie']![0]!, /Max-Age=0/);
    assert.equal((await send(status, { headers: first })).status, 401);
    assert.equal((await send(status, { headers: other })).status, 200);
    assert.equal((await cli('status')).enabled, true);
  });

  it('expires unused codes after five minutes and browser sessions after twelve hours', async (t) => {
    const first = await cli('code');
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    clock += 5 * 60_000;
    assert.equal((await login(first.loginCode!)).status, 401);
    const signed = await login((await cli('code')).loginCode!);
    assert.equal(signed.status, 303);
    const headers = { cookie: cookieOf(signed) };
    assert.equal((await send(api('artifacts'), { headers })).status, 200);
    clock += 12 * 60 * 60_000;
    assert.equal((await send(api('artifacts'), { headers })).status, 401);
  });

  // Issue #238, 2026-12-30: a phone had to be signed in again after 12 hours and after every restart, with a code from
  // the computer it was away from.
  it('a browser that chose to stay signed in does so over restarts, until 30 days without use', async (t) => {
    assert.match((await send(origin)).text, /<input type=checkbox name=keep value=1>/, 'offered, and not ticked by itself');
    const kept = await login((await cli('code')).loginCode!, { keep: true });
    assert.match(kept.headers['set-cookie']![0]!, /HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
    const cookie = cookieOf(kept);
    const visit = await login((await cli('code')).loginCode!);
    assert.match(visit.headers['set-cookie']![0]!, /Max-Age=43200$/);

    await restart();
    assert.equal((await artifacts(cookie)).status, 200, 'still signed in after a restart');
    assert.equal((await artifacts(cookieOf(visit))).status, 401, 'one that did not choose it is not');

    let clock = Date.now();
    const day = 24 * 60 * 60_000;
    t.mock.method(Date, 'now', () => clock);
    clock += 29 * day;
    const used = await artifacts(cookie);
    assert.equal(used.status, 200);
    assert.equal(cookieOf(used), cookie, 'the browser is told to keep the same cookie for another 30 days');
    assert.match(used.headers['set-cookie']![0]!, /Max-Age=2592000$/);
    assert.equal((await artifacts(cookie)).headers['set-cookie'], undefined, 'once an hour is enough');
    // The use counts after a restart too.
    clock += 29 * day;
    await restart();
    assert.equal((await artifacts(cookie)).status, 200, '30 days count from the last use');
    clock += 30 * day;
    assert.equal((await artifacts(cookie)).status, 401);
    await restart();
    assert.equal((await artifacts(cookie)).status, 401);
    assert.deepEqual(await devices(), []);
  });

  it('keeps no secret of a remembered browser on disk, only what names it', async () => {
    const cookie = await signIn({ keep: true, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1' });
    const visit = await signIn({ 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:148.0) Gecko/20100101 Firefox/148.0' });
    const saved = fs.readFileSync(devicesFile(), 'utf8');
    const ticket = cookie.split('=')[1]!;
    assert.ok(!saved.includes(ticket) && !daemonLog().includes(ticket));
    assert.equal(JSON.parse(saved).devices.length, 1, 'a sign-in for a visit is not written');
    if (process.platform !== 'win32') assert.equal(fs.statSync(devicesFile()).mode & 0o777, 0o600);
    // What is on disk signs nobody in.
    assert.equal((await artifacts('__Host-oa-owner=' + JSON.parse(saved).devices[0].hash)).status, 401);

    const listed = await devices();
    assert.deepEqual(listed.map((d) => [d.browser, d.system, d.remembered]), [['Firefox', 'Linux', false], ['Safari', 'iPhone', true]]);
    for (const d of listed) assert.ok(Date.now() - Date.parse(d.lastUsedAt) < 60_000 && Date.parse(d.signedInAt) <= Date.parse(d.lastUsedAt), JSON.stringify(d));
    assert.ok(!JSON.stringify(listed).includes(ticket) && !JSON.stringify(listed).includes('hash'));
    const shown = await access('devices');
    assert.equal(shown.code, 0, shown.stderr);
    assert.match(shown.stdout, new RegExp(`Safari on iPhone.*${listed[1]!.id}|${listed[1]!.id}.*Safari on iPhone`));

    for (const { id } of listed) await cli('logout', id);
    assert.equal((await artifacts(cookie)).status, 401);
    assert.equal((await artifacts(visit)).status, 401);
  });

  it("signs one browser out from this computer, for good; not from the other browsers, nor by an agent", async () => {
    const lost = await signIn({ keep: true });
    const other = await signIn({ keep: true });
    const [mine, theirs] = await devices();
    const local = (extra: Record<string, string> = {}) => ({ origin: daemon.origin, 'content-type': 'application/json', ...extra });
    const signOut = (headers: Record<string, string>, device: unknown) => fetch(`${daemon.origin}/api/open-artifacts.access.signout`, { method: 'POST', headers, body: JSON.stringify({ device }) });
    const status = async (headers: Record<string, string> = {}) => (await (await fetch(`${daemon.origin}/api/open-artifacts.access.status`, { headers })).json()) as LibraryAccessStatus;

    // The remembered browsers neither see each other nor sign each other out.
    assert.equal((JSON.parse((await send(api('access.status'), { headers: { cookie: other } })).text) as LibraryAccessStatus).remote!.devices, undefined);
    assert.equal((await postAs(other)('access.signout', { device: theirs!.id })).status, 404);
    // An agent's session, and a page of another site.
    const agent = { 'x-open-artifacts-agent': 'dsh session e2e-owner' };
    assert.equal((await status(agent)).remote!.devices, undefined);
    assert.equal((await signOut(local(agent), theirs!.id)).status, 403);
    assert.equal((await signOut(local({ origin: 'https://elsewhere.invalid' }), theirs!.id)).status, 403);
    for (const act of [{ action: 'devices' }, { action: 'logout', device: theirs!.id }]) {
      const refused = await fetch(`${daemon.origin}/api/open-artifacts.owner.access`, { method: 'POST', headers: { ...agent, 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` }, body: JSON.stringify(act) });
      assert.equal(refused.status, 403, act.action);
    }
    assert.equal((await artifacts(lost)).status, 200, 'nobody was signed out by any of that');

    // Settings on this computer lists both and signs the lost one out; what it had open closes.
    const ids = (list: RemoteDevice[] = []) => list.map((d) => d.id).sort();
    assert.deepEqual(ids((await status()).remote!.devices), ids([mine!, theirs!]));
    const stream = await new Promise<IncomingMessage>((resolve, reject) => {
      https.get(`https://127.0.0.1:${port}/api/open-artifacts.events`, { ca, headers: { cookie: lost, host: new URL(origin).host }, agent: false }, resolve).on('error', reject);
    });
    const closed = new Promise((resolve) => stream.once('close', resolve));
    stream.on('error', () => undefined);
    stream.resume();
    assert.equal((await signOut(local(), theirs!.id)).status, 200);
    await closed;
    assert.equal((await artifacts(lost)).status, 401);
    assert.equal((await artifacts(other)).status, 200);
    const unknown = await access('logout', theirs!.id);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /access devices/);

    await restart();
    assert.equal((await artifacts(lost)).status, 401);
    assert.equal((await artifacts(other)).status, 200);
    // Its own Sign out ends it for good as well.
    assert.equal((await send(origin + '/_open-artifacts/sign-out', { headers: { cookie: other, origin }, method: 'POST' })).status, 303);
    await restart();
    assert.equal((await artifacts(other)).status, 401);
    assert.deepEqual(await devices(), []);
  });

  it('signing in again in the same browser takes the place of its last sign-in', async () => {
    const first = await signIn({ keep: true });
    const second = await signIn({ keep: true, cookie: first });
    assert.notEqual(first, second);
    assert.equal((await artifacts(first)).status, 401);
    const [only, ...others] = await devices();
    assert.deepEqual(others, []);
    await cli('logout', only!.id);
  });

  it('a damaged list of remembered browsers signs them out and leaves remote access on', async () => {
    const cookie = await signIn({ keep: true });
    fs.writeFileSync(devicesFile(), '{');
    await restart();
    assert.equal((await cli('status')).enabled, true);
    assert.equal((await artifacts(cookie)).status, 401);
    const again = await signIn({ keep: true });
    await restart();
    assert.equal((await artifacts(again)).status, 200);
    await cli('logout', (await devices())[0]!.id);
  });

  it('restores the address after restart without keeping codes or sessions', { timeout: 90_000 }, async () => {
    // A page and a deck opened from the other device: each editor gets a port of its own, which stays its own.
    const caller = { harness: 'dsh', session: 'e2e-owner', workspace: null };
    const urls: string[] = [];
    const tool = async (args: Record<string, unknown>): Promise<string> => {
      const result = await daemon.tools.call('Artifact', args, caller);
      assert.equal(result.error, undefined, JSON.stringify(result.error));
      return String(result.url);
    };
    const content: Record<string, Record<string, string>> = {
      page: { 'index.html': '<!doctype html><title>Remote page</title><h1>Remote page</h1>' },
      slides: {
        'project/deck.json': JSON.stringify({ v: 5, lists: 'css', size: '16:9', title: 'Remote deck', order: ['cover'], cover: 'cover', format: { v: 1, shared: [] }, sections: {}, faces: {}, designSystems: [] }),
        'project/slides/cover.html': '<section id="cover"><h1>Remote deck</h1></section>',
      },
    };
    for (const type of ['page', ...(slidesBuilt ? ['slides'] : [])]) {
      const url = await tool({ action: 'publish', type_url: `open-artifacts://type/${type}`, title: `Remote ${type}`, open: 'never' });
      await tool({ action: 'publish', url, files: content[type] });
      urls.push(url);
    }
    const cookie = await signIn();
    const pages = async (headers: OutgoingHttpHeaders): Promise<Map<string, string>> => {
      const entries = JSON.parse((await send(api('artifacts'), { headers })).text).artifacts as Array<{ id: string }>;
      const found = new Map<string, string>();
      for (const { id } of entries) {
        const view = await send(api('artifacts.boot') + '?id=' + id, { headers });
        assert.equal(view.status, 200, view.text);
        const boot = JSON.parse(view.text) as { problem: unknown; page: string };
        assert.equal(boot.problem, null);
        assert.ok(boot.page, view.text);
        found.set(id, boot.page);
      }
      return found;
    };
    const opened = await pages({ cookie });
    assert.deepEqual([...opened.keys()].sort(), urls.map((url) => artifactIdOf(url)!).sort());
    const { loginCode } = await cli('code');
    const before = (await cli('status')).listening!;
    assert.ok(before.length > 1, JSON.stringify(before));
    assert.ok(!before.includes(port + 1), 'the occupied port must be skipped');
    for (const at of before.filter((other) => other !== port)) assert.equal((await send(`https://library.test:${at}`)).status, 401, 'an editor’s port needs the sign-in too');
    assert.equal((await send(api('artifacts'), { headers: { cookie } })).status, 200);

    await restart();
    const status = await cli('status');
    assert.equal(status.origin, origin);
    assert.deepEqual(status.listening, [port]);
    assert.equal((await login(loginCode!)).status, 401);
    assert.equal((await send(api('artifacts'), { headers: { cookie } })).status, 401);
    const again = await pages({ cookie: await signIn() });
    assert.deepEqual([...again.keys()].sort(), [...opened.keys()].sort());
    for (const [id, page] of again) {
      const at = new URL(page);
      assert.equal(at.hostname, 'library.test');
      assert.ok(before.includes(Number(at.port)), page);
      assert.equal(at.origin, new URL(opened.get(id)!).origin, 'the same address as before the restart');
    }
  });

  it('disabling closes every listener and leaves the local daemon working', async () => {
    const { listening } = await cli('status');
    const cookie = await signIn({ keep: true });
    const stream = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = https.get(`https://127.0.0.1:${port}/api/open-artifacts.events`, { ca, headers: { cookie, host: new URL(origin).host }, agent: false }, resolve);
      req.on('error', reject);
    });
    assert.equal(stream.statusCode, 200);
    const closed = new Promise((resolve) => stream.once('close', resolve));
    stream.on('error', () => undefined); // the daemon ends it, which a reader may see as a reset
    stream.resume();
    assert.deepEqual(await cli('disable'), { enabled: false });
    await closed;
    for (const at of listening!) await assert.rejects(send(`https://library.test:${at}`));
    assert.equal((await fetch(daemon.origin)).status, 200);
    // Nobody stays signed in: not after it is turned on again either.
    assert.equal(fs.existsSync(devicesFile()), false);
    await cli('enable', '--host', '127.0.0.1', '--port', String(port), '--name', 'library.test', '--cert', cert, '--key', key);
    assert.equal((await artifacts(cookie)).status, 401);
    assert.deepEqual(await cli('disable'), { enabled: false });
  });

  it('cancels a pending enable when the daemon closes', async () => {
    const owner = new OwnerAccess({ log: () => undefined } as unknown as ConstructorParameters<typeof OwnerAccess>[0]);
    const opening = owner.command('enable', { host: '127.0.0.1', name: 'library.test', port, lastPort: port + 10, cert, key });
    owner.close();
    await assert.rejects(opening, /disabled/);
    assert.deepEqual(await owner.command('status'), { enabled: false });
    assert.equal(fs.existsSync(path.join(TEST_HOME, 'owner-access.json')), false);
    await assert.rejects(send(origin), { code: 'ECONNREFUSED' });
  });

  it('an invalid certificate or damaged origin map leaves only the local daemon running', async () => {
    const broken = async (): Promise<string> => {
      await restart();
      assert.equal((await fetch(daemon.origin)).status, 200);
      const status = await cli('status');
      assert.equal(status.enabled, false);
      await assert.rejects(send(origin), { code: 'ECONNREFUSED' });
      return status.problem!;
    };
    await cli('enable', '--host', '127.0.0.1', '--name', 'library.test', '--port', String(port), '--cert', cert, '--key', key);
    fs.writeFileSync(path.join(TEST_HOME, 'owner-ports.json'), '{"7":"bad"}');
    assert.match(await broken(), /Invalid owner port assignment/);
    fs.unlinkSync(cert);
    assert.match(await broken(), /Cannot read --cert .*ENOENT/);
    // Settings says why remote access is off, on this computer.
    const status = await (await fetch(`${daemon.origin}/api/open-artifacts.access.status`)).json();
    assert.deepEqual(status.remote, { origin: null, signedIn: false, problem: (await cli('status')).problem });
    fs.writeFileSync(path.join(TEST_HOME, 'owner-access.json'), '{');
    assert.match(await broken(), /--host|settings|JSON/i);
    assert.deepEqual(await cli('disable'), { enabled: false });
    assert.equal(fs.existsSync(path.join(TEST_HOME, 'owner-access.json')), false);
  });
});

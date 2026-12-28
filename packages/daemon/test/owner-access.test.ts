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
import { artifactIdOf } from '@openartifactsai/protocol';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { OwnerAccess, type OwnerStatus } from '../src/owner-access.ts';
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
  const login = (code: string): Promise<Answer> => send(origin, { headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'code=' + code });
  const cookieOf = (signed: Answer): string => signed.headers['set-cookie']![0]!.split(';')[0]!;
  /** Signs a browser in with a new code: its session's cookie. */
  const signIn = async (): Promise<string> => cookieOf(await login((await cli('code')).loginCode!));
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
    assert.deepEqual(await (await fetch(`${daemon.origin}/api/open-artifacts.access.status`)).json(), { agentAccess: 'protected', remote: { origin, signedIn: false } });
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

    daemon.close();
    await daemon.drained();
    daemon = await start();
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
    const cookie = await signIn();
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
    const restart = async (): Promise<string> => {
      daemon.close();
      await daemon.drained();
      daemon = await start();
      assert.equal((await fetch(daemon.origin)).status, 200);
      const status = await cli('status');
      assert.equal(status.enabled, false);
      await assert.rejects(send(origin), { code: 'ECONNREFUSED' });
      return status.problem!;
    };
    await cli('enable', '--host', '127.0.0.1', '--name', 'library.test', '--port', String(port), '--cert', cert, '--key', key);
    fs.writeFileSync(path.join(TEST_HOME, 'owner-ports.json'), '{"7":"bad"}');
    assert.match(await restart(), /Invalid owner port assignment/);
    fs.unlinkSync(cert);
    assert.match(await restart(), /Cannot read --cert .*ENOENT/);
    // Settings says why remote access is off, on this computer.
    const status = await (await fetch(`${daemon.origin}/api/open-artifacts.access.status`)).json();
    assert.deepEqual(status.remote, { origin: null, signedIn: false, problem: (await cli('status')).problem });
    fs.writeFileSync(path.join(TEST_HOME, 'owner-access.json'), '{');
    assert.match(await restart(), /--host|settings|JSON/i);
    assert.deepEqual(await cli('disable'), { enabled: false });
    assert.equal(fs.existsSync(path.join(TEST_HOME, 'owner-access.json')), false);
  });
});

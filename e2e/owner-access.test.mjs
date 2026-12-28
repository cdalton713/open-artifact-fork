// The same library on another device, in Chrome: TLS, signing in with a code, and editor origins on separate ports of one
// name. Codes, sessions, routes, restarts and a bad certificate are checked without a browser in
// packages/daemon/test/owner-access.test.ts.
import assert from 'node:assert/strict';
import { createHash, randomInt, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { run } from './lib/cli.mjs';
import { selfSignedCert } from './lib/self-signed-cert.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const skip = skipFor('slides') || (browserOff || !findChrome() ? 'no Chrome' : false);

// Keep a port occupied immediately above the library. Stay outside the usual client ephemeral port range.
async function reservePorts() {
  const listen = (port) => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject).listen(port, '127.0.0.1', () => resolve(s));
  });
  for (let i = 0; i < 20; i++) {
    const port = randomInt(17000, 30000);
    const library = await listen(port).catch(() => null);
    if (!library) continue;
    const busy = await listen(port + 1).catch(() => null);
    await new Promise(resolve => library.close(resolve));
    if (busy) return { port, busy };
  }
  throw new Error('Could not reserve two adjacent test ports.');
}

describe('HTTPS owner library', { skip }, () => {
  let daemon, tmp, origin, cert, key, ca, port, busy, cliEnv;
  const caller = { harness: 'dsh', session: 'e2e-owner', workspace: null };
  const tool = async (args) => {
    const result = await daemon.tools.call('Artifact', args, caller);
    assert.equal(result.error, undefined, JSON.stringify(result.error));
    return result;
  };
  const cli = async (...args) => {
    const result = await run(path.join(repoRoot, 'packages/daemon/src/bin/open-artifacts.ts'), ['access', ...args, '--json'], { env: cliEnv });
    assert.equal(result.code, 0, result.stderr);
    return result.json;
  };
  /** The status `address` answers a browser that is not signed in. */
  const statusOf = (address) => new Promise((resolve, reject) => {
    const request = https.request(address, {
      servername: 'library.test', agent: false, ca, lookup: (_name, opts, cb) => opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4),
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    request.on('error', reject);
    request.end();
  });
  before(async () => {
    tmp = tmpDir('owner-access');
    cert = path.join(tmp, 'cert.pem');
    key = path.join(tmp, 'key.pem');
    const pem = selfSignedCert(['library.test']);
    fs.writeFileSync(cert, pem.cert);
    fs.writeFileSync(key, pem.key);
    ca = pem.cert;
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'), OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'), OPEN_ARTIFACTS_HOME_WORKSPACE: path.join(tmp, 'library'),
      OPEN_ARTIFACTS_BROWSER: 'none',
    });
    const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
    cliEnv = { ...process.env };
    for (const name of agentVariables([path.join(repoRoot, 'packages/daemon/harnesses')]).keys()) delete cliEnv[name];
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null });
    ({ port, busy } = await reservePorts());
    origin = `https://library.test:${port}`;
    await cli('enable', '--host', '127.0.0.1', '--port', String(port), '--name', 'library.test', '--cert', cert, '--key', key);
  });
  after(async () => {
    busy?.close();
    daemon?.close();
    await daemon?.drained();
    removeTmp();
  });

  it('signs in, changes delegation, opens slides and a frame page and receives a live change', T, async () => {
    const spki = new X509Certificate(ca).publicKey.export({ format: 'der', type: 'spki' });
    const pin = createHash('sha256').update(spki).digest('base64');
    const chrome = await launch({ args: ['--host-resolver-rules=MAP library.test 127.0.0.1', '--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin] });
    const report = async tab => JSON.stringify([tab.problems, await tab.evaluateAll('[location.href, document.body?.innerText.slice(0, 220)]')]);
    try {
      const { loginCode } = await cli('code');
      const home = await chrome.load(origin + '/#settings/access', { ready: '!!document.querySelector("input[name=code]")' });
      await home.evaluate(`document.querySelector('input').value = ${JSON.stringify(loginCode)}; document.querySelector('form').requestSubmit()`);
      assert.ok(await home.waitFor('!!document.querySelector("#oa-agent-access")', 15000), await report(home));
      await home.evaluate("const menu = document.querySelector('#oa-agent-access'); menu.value = 'sharing'; menu.dispatchEvent(new Event('change', { bubbles: true }))");
      assert.equal(daemon.settings.agentAccess, 'protected');
      await home.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Save permissions').click()");
      assert.ok(await home.waitFor("!!document.querySelector('#oa-agent-detail ~ [role=status]') && document.querySelector('#oa-agent-access').value === 'sharing'", 6000), await report(home));
      assert.equal(daemon.settings.agentAccess, 'sharing');
      assert.deepEqual(home.problems, []);
      assert.ok(await home.waitFor(`!!document.querySelector('[data-testid=remote-access][data-state=signed-in] form[action="/_open-artifacts/sign-out"] button')`, 5000));

      const deck = await tool({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Remote deck', open: 'never' });
      await tool({ action: 'publish', url: deck.url, files: {
        'project/deck.json': JSON.stringify({ v: 5, lists: 'css', size: '16:9', title: 'Remote deck', order: ['cover'], cover: 'cover', format: { v: 1, shared: [] }, sections: {}, faces: {}, designSystems: [] }),
        'project/slides/cover.html': '<section id="cover"><h1>Remote deck</h1></section>',
      } });
      const page = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Remote page', open: 'never' });
      const update = word => tool({ action: 'publish', url: page.url, files: { 'index.html': `<!doctype html><title>Remote</title><h1 id="word">${word}</h1>` } });
      await update('first');
      const open = artifact => chrome.load(origin + '/a/' + daemon.store.require(artifact.url).id, { ignore: [/favicon\.ico/, /open-artifacts\.artifact\.share/] });
      const slides = await open(deck);
      assert.ok(await slides.waitFor("!!document.querySelector('[data-open-artifacts-thumbs] [data-slide-index]')", 15000), await report(slides));
      // The editor asks the Shell for both capabilities. Each request crosses from the library to the editor's port.
      const [limits] = (await slides.evaluateAll(`(async () => {
        if (!document.querySelector('[data-open-artifacts-thumbs] [data-slide-index]')) return null;
        const read = async name => {
          try { return await (await window.openartifacts.use(name)).limits(); }
          catch (e) { return { code: e.code, message: e.message }; }
        };
        return { media: await read('media'), sample: await read('sample') };
      })()`)).filter(Boolean);
      assert.equal(limits?.media.image, null, JSON.stringify(limits));
      assert.ok(limits.sample.maxPromptBytes > 0, JSON.stringify(limits));
      // Exercise the Shell broker's cross-port JSON write (including a real credential-free CORS preflight).
      const edit = await slides.evaluate(`(async () => {
        const editor = document.querySelector('iframe[name="open-artifacts-shell"]').src;
        const response = await fetch(new URL('_api/publish', editor), {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client: 'owner-browser', files: {
            'project/slides/cover.html': { content: '<section id="cover"><h1>Saved remotely</h1></section>' },
          } }),
        });
        return [response.status, await response.text()];
      })()`);
      assert.equal(edit[0], 200, JSON.stringify(edit));
      assert.match(fs.readFileSync(path.join(daemon.store.require(deck.url).root, 'project/slides/cover.html'), 'utf8'), /Saved remotely/);
      assert.deepEqual(slides.problems, []);
      await slides.close();
      const tab = await open(page);
      assert.ok(await tab.waitFor("document.getElementById('word')?.textContent === 'first'", 15000), await report(tab));
      const origins = new Set(await tab.evaluateAll('location.origin'));
      assert.equal(origins.size, 3, await report(tab));
      for (const at of origins) {
        assert.equal(new URL(at).hostname, 'library.test');
        assert.notEqual(Number(new URL(at).port), port + 1, 'the occupied port must be skipped');
        if (at !== origin) assert.equal(await statusOf(at), 401);
      }
      await update('second');
      assert.ok(await tab.waitFor("document.getElementById('word')?.textContent === 'second'", 15000), await report(tab));
      assert.deepEqual(tab.problems, []);
      await tab.close();
      await home.evaluate(`document.querySelector('form[action="/_open-artifacts/sign-out"] button').click()`);
      assert.ok(await home.waitFor('!!document.querySelector("input[name=code]")', 10000), await report(home));
      await home.close();
    } finally {
      await chrome.close();
    }
  });
});

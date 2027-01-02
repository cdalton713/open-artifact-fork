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
import { until } from './lib/http.mjs';
import { selfSignedCert } from './lib/self-signed-cert.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const skip = skipFor('slides') || skipFor('docs') || (browserOff || !findChrome() ? 'no Chrome' : false);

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
  let daemon, start, tmp, origin, cert, key, ca, port, busy, cliEnv;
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
    start = () => startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null });
    daemon = await start();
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

  /** Chrome on the other device: it finds `library.test` here and trusts its certificate. */
  const otherDevice = () => {
    const spki = new X509Certificate(ca).publicKey.export({ format: 'der', type: 'spki' });
    const pin = createHash('sha256').update(spki).digest('base64');
    return launch({ args: ['--host-resolver-rules=MAP library.test 127.0.0.1', '--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin] });
  };
  const report = async tab => JSON.stringify([tab.problems, await tab.evaluateAll('[location.href, document.body?.innerText.slice(0, 220)]')]);
  /** Signs in on `page`, which shows the sign-in page, with a new code. */
  const signIn = async page => {
    const { loginCode } = await cli('code');
    await page.evaluate(`document.querySelector('input[name=code]').value = ${JSON.stringify(loginCode)}; document.querySelector('form').requestSubmit()`);
  };

  it('signs in, changes delegation, opens slides and a frame page and receives a live change', T, async () => {
    const chrome = await otherDevice();
    try {
      const home = await chrome.load(origin + '/#settings/access', { ready: '!!document.querySelector("input[name=code]")' });
      await signIn(home);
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

  const lock = '!!document.querySelector("input[name=code]")';
  const signedOut = "!!document.querySelector('[data-page-ended=signed-out] [data-page-sign-in]')";
  const words = "[...document.querySelectorAll('.doc-text p')].find(p => p.textContent.includes('before the restart'))";
  /** Which face the mark by the doc's name shows: `kept` while its edits are only in this browser. */
  const mark = "document.querySelector('[data-testid=offline-pill]')?.dataset.face";
  // What a page logs while the daemon is away and while it is signed out.
  const expected = { ignore: [/Failed to fetch|net::ERR_|status of 40[134]|EventSource|favicon\.ico/] };
  /** A doc with a line to type after, and what of it is on disk. */
  const newDoc = async (title) => {
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/docs', title, open: 'never' });
    const call = (name, args) => tool({ action: 'call', url: made.url, name, args: { call: args } });
    await call('create', { name: title, doc: { markdown: `# ${title}\n\nWritten before the restart.` } });
    const saved = async () => {
      const [file] = (await call('read', {})).files;
      return JSON.stringify(await call('read', { ref: { object: 'node', id: file.id }, payload: { kind: 'markdown' } }));
    };
    return { address: () => origin + '/a/' + daemon.store.require(made.url).id, saved };
  };
  const typeAtEnd = async (doc, text) => {
    const [x, y] = (await doc.evaluateAll(`(() => { const r = ${words}?.getBoundingClientRect(); return r && [r.right - 4, r.top + r.height / 2]; })()`)).find(Boolean);
    const [fx, fy] = await doc.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()");
    await doc.click(fx + x, fy + y);
    await doc.press('End');
    await doc.type(text);
  };
  /** The person goes to this tab: the one they leave is hidden, as on a phone. */
  const goTo = page => page.cdp('Page.bringToFront');
  // Headless Chrome does not say that it is Chrome.
  const phone = { ...expected, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' };
  const restart = async () => {
    daemon.close();
    await daemon.drained();
    daemon = await start();
  };

  // Issue #238, 2026-12-30: a restart of the daemon ends a sign-in that was not kept. The doc left open said that its
  // edits wait and to keep it open, but signing in again in another tab did not help: they were saved only once somebody
  // opened that doc anew. Nor did it say that it was signed out.
  it('a doc left open over a restart says it is signed out, and saves what was typed once the person has signed in again in another tab', T, async () => {
    const chrome = await otherDevice();
    try {
      const notes = await newDoc('Trip notes');
      const home = await chrome.load(origin + '/', { ready: lock, ...expected });
      await signIn(home);
      assert.ok(await home.waitFor("document.body.innerText.includes('Trip notes')", 15000), await report(home));
      const doc = await chrome.load(notes.address(), expected);
      assert.ok(await doc.waitFor(`!!${words}`, 20000), await report(doc));

      await restart();
      await typeAtEnd(doc, ' Typed on the phone.');
      assert.ok(await doc.waitFor(`${mark} === 'kept'`, 10000), await report(doc));

      assert.ok(await doc.waitFor(signedOut, 20000), await report(doc));
      // The library's own tab, which held the event stream for both, becomes the sign-in page once the person looks at it.
      assert.equal(await home.evaluate(lock), false, 'not behind their back');
      await goTo(home);
      assert.ok(await home.waitFor(lock, 20000), await report(home));
      assert.ok(!(await notes.saved()).includes('Typed on the phone.'), 'nothing is saved while signed out');
      await signIn(home);
      assert.ok(await home.waitFor("document.body.innerText.includes('Trip notes')", 15000), await report(home));
      await goTo(doc);
      assert.ok(await until(async () => (await notes.saved()).includes('Typed on the phone.'), 40000), `not saved: ${await report(doc)}`);
      assert.ok(await doc.waitFor(`!!document.querySelector('.doc-text')?.isContentEditable && !['kept', 'offline'].includes(${mark})`, 10000), await report(doc));
      assert.equal(await doc.evaluate(signedOut), false, 'the line is gone');
    } finally {
      await chrome.close();
    }
  });

  it('a device that stays signed in goes on over a restart, until the person signs it out on the computer', T, async () => {
    const chrome = await otherDevice();
    try {
      const notes = await newDoc('Packing list');
      const home = await chrome.load(origin + '/', { ready: lock, ...phone });
      assert.equal(await home.evaluate("document.querySelector('input[name=keep]').checked"), false, 'the person chooses it');
      await home.evaluate("document.querySelector('input[name=keep]').click()");
      await signIn(home);
      assert.ok(await home.waitFor("document.body.innerText.includes('Packing list')", 15000), await report(home));
      const doc = await chrome.load(notes.address(), phone);
      assert.ok(await doc.waitFor(`!!${words}`, 20000), await report(doc));

      await restart();
      await typeAtEnd(doc, ' Typed on the tablet.');
      assert.ok(await until(async () => (await notes.saved()).includes('Typed on the tablet.'), 40000), `not saved: ${await report(doc)}`);
      assert.deepEqual([await doc.evaluate(signedOut), await home.evaluate(lock)], [false, false], 'nobody was asked to sign in');

      // On the computer itself, where nobody signs in.
      const row = '[data-testid=remote-devices] [data-remote-device]';
      const computer = await chrome.load(daemon.origin + '/#settings/access', { ready: `!!document.querySelector('${row}')`, ...expected });
      assert.match(await computer.evaluate(`document.querySelector('${row}').innerText`), /Chrome on Android\n.*Stays signed in/);
      assert.equal(await home.evaluate("fetch('/api/open-artifacts.access.status').then(r => r.json()).then(s => 'devices' in s.remote)"), false, 'the device itself does not see the list');
      await computer.evaluate(`document.querySelector('${row} button').click()`);
      assert.ok(await computer.waitFor(`!!document.querySelector('[data-testid=remote-devices]') && !document.querySelector('${row}')`, 10000), await report(computer));
      assert.ok(await doc.waitFor(signedOut, 20000), await report(doc));
      await goTo(home);
      assert.ok(await home.waitFor(lock, 20000), await report(home));

      // A device that signs in shows up on the computer by itself.
      await signIn(home);
      assert.ok(await computer.waitFor(`/Chrome on Android\\n.*For up to 12 hours/.test(document.querySelector('${row}')?.innerText)`, 10000), await report(computer));
      await goTo(doc);
      assert.ok(await doc.waitFor(`!(${signedOut})`, 10000), await report(doc));
    } finally {
      await chrome.close();
    }
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { boardShown, clickOn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const shot = screenshots();
const selector = value => 'document.querySelector(' + JSON.stringify(value) + ')';
const note = { type: 'note', color: 'yellow', w: 200, h: 150, tilt: 0, x: 0, y: 0, text: 'Plan ahead' };

function put(root, pathInDb, body) {
  const file = path.join(root, 'db', pathInDb + '.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body));
}

function mount(root, items, extras = {}) {
  put(root, 'board/meta', { v: 1, title: 'Team room', order: Object.keys(items) });
  for (const [id, item] of Object.entries(items)) put(root, 'elements/' + id, item);
  for (const [key, data] of Object.entries(extras)) put(root, key, data);
}

describe('whiteboard room and shared pages', { skip: skipFor('whiteboard') || browserOff || !findChrome(), timeout: 120000 }, () => {
  let browser, runner;
  before(async () => {
    const { dir } = install(typePath('whiteboard'));
    runner = cli(dir, { HOME: tmpDir('wb-room-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('wb-room-state') });
    browser = await launch({ width: 1200, height: 800 });
    await browser.downloadsTo(tmpDir('wb-room-download'));
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  async function board(t, items, extras) {
    const root = tmpDir('wb-room');
    mount(root, items, extras);
    const { url } = await runner.json(['open', root, '--type', 'whiteboard', '--json']);
    const address = new URL(url);
    address.searchParams.set('open_artifacts_bench', '1');
    const pages = new Set();
    t.after(async () => {
      for (const page of pages) await page.close();
      await runner.run(['stop', root]);
    });
    return {
      root,
      async visit(at, options) {
        const page = await browser.load(address.href, { ready: boardShown(selector(at)), ...options });
        pages.add(page);
        assert.deepEqual(page.problems, []);
        return page;
      },
      address,
    };
  }

  it('keeps meeting records dormant on ordinary opens and projects a recorded chart when requested', async t => {
    const record = {
      at: new Date().toISOString(), cover: { title: 'Commuting survey', line: 'June responses' },
      stops: [{ id: 'modes', title: 'Alternatives', blocks: [{ form: 'bars', head: 'Share', items: [
        { text: 'Tram', value: '12,5%' }, { text: 'Walking', value: '25%' },
      ] }] }], decided: ['Add bicycle racks'], next: [{ who: 'Chris', text: 'Check prices' }],
    };
    const { visit, address, root } = await board(t, { plan: note }, { 'layout/1': record });
    const ordinary = await visit('#wb-plan');
    assert.equal(await ordinary.evaluate('document.body.innerText.includes("Commuting survey")'), false);
    address.searchParams.set('meeting', '1');
    const meeting = await visit('#wb-plan');
    for (const text of ['Commuting survey', 'Tram', '12,5%', 'Walking', '25%', 'Chris']) {
      assert.ok(await meeting.waitFor('document.body.innerText.includes(' + JSON.stringify(text) + ')', 5000), text);
    }
    assert.ok(await meeting.evaluate(`(() => {
      const bounds = text => [...document.querySelectorAll('.wb-el')].find(node => node.innerText.trim() === text).getBoundingClientRect();
      return bounds('Commuting survey').bottom <= bounds('June responses').top;
    })()`), 'the subtitle clears the headline');
    const file = path.join(root, 'db/layout/1.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
    await shot(meeting, 'whiteboard-room-chart.png');
    assert.ok(await until(() => fs.existsSync(path.join(root, 'db/board/layout.json')), 12000));
    address.searchParams.delete('meeting');
    const reopened = await visit('#wb-plan');
    assert.ok(await reopened.waitFor('document.body.innerText.includes("Commuting survey")'));
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
    assert.deepEqual(meeting.problems, []);
    assert.deepEqual(reopened.problems, []);
  });

  it('adds only the remaining steps to an existing meeting and keeps them across a reload', async t => {
    const { address, visit, root } = await board(t, { plan: note }, {
      'board/layout': { step: 6, count: 1, taken: {}, top: 260 },
      'layout/6': { cover: { title: 'Old workshop' }, next: ['Retired subject'] },
      'layout/7': { decided: ['Print catalogues'] },
    });
    address.searchParams.set('meeting', '1');
    const page = await visit('#wb-plan');
    const ready = `document.body.innerText.includes('Print catalogues')`;
    assert.ok(await page.waitFor(ready));
    const saved = path.join(root, 'db/board/layout.json');
    assert.ok(await until(() => JSON.parse(fs.readFileSync(saved)).afterStep === 6, 12000));
    await page.reload({ ready: boardShown(ready) });
    assert.equal(await page.evaluate(`document.body.innerText.includes('Old workshop')`), false);
    assert.equal(await page.evaluate(`document.body.innerText.split('Print catalogues').length - 1`), 1);
    assert.deepEqual(page.problems, []);
  });

  it('keeps a paused meeting visible and announces each resume on the same step', async t => {
    const step = { at: new Date().toISOString(), cover: { title: 'Route review' } };
    const { address, visit, root } = await board(t, { plan: note }, { 'layout/1': step, 'layout/paused': {} });
    address.searchParams.set('meeting', '1');
    const page = await visit('#wb-plan', { beforeLoad: `
      window.noteStarts = 0;
      new MutationObserver(records => {
        for (const record of records) {
          if (!record.target.classList?.contains('wb-announcer')) continue;
          if ([...record.addedNodes].some(node => node.textContent === 'The agent is taking notes')) window.noteStarts++;
        }
      }).observe(document, { childList: true, subtree: true });
    ` });
    assert.ok(await page.waitFor('document.body.innerText.includes("Route review")'));
    const projection = path.join(root, 'db/board/layout.json');
    const marker = path.join(root, 'db/layout/paused.json');
    assert.ok(await until(() => fs.existsSync(projection), 12000));
    const saved = fs.readFileSync(projection, 'utf8');
    assert.equal('paused' in JSON.parse(saved), false);
    assert.equal(await page.evaluate('window.noteStarts'), 0);
    await page.evaluate(`(async () => {
      window.receivedPause = false;
      const db = await window.openartifacts.use('db');
      db.onChange(({ changes }) => {
        if (changes['layout/paused']) window.receivedPause = true;
      });
    })()`);
    fs.unlinkSync(marker);
    assert.ok(await page.waitFor('window.noteStarts === 1', 12000));
    put(root, 'layout/paused', { active: false });
    assert.ok(await page.waitFor('window.receivedPause', 12000));
    assert.equal(await page.evaluate('window.noteStarts'), 1);
    fs.unlinkSync(marker);
    assert.ok(await page.waitFor('window.noteStarts === 2', 12000));
    assert.equal(fs.readFileSync(projection, 'utf8'), saved);
    assert.deepEqual(page.problems, []);
  });

  it('follows page aliases and clears the cursor on leave', async t => {
    const { address, visit } = await board(t, { first: note, second: { ...note, page: 'p2', text: 'Summary' } }, {
      'board/pages': { pages: { p1: { name: 'Plan', at: 1 }, p2: { name: 'Summary', at: 2 } } },
    });
    address.hash = 'page-e3c000f0c675';
    const page = await visit('#wb-second');
    assert.equal(await page.evaluate('!!document.querySelector("#wb-first")'), false);
    await page.evaluate('location.hash = "page-p1"');
    assert.ok(await page.waitFor(selector('#wb-first')));
    await page.hover(440, 420);
    await page.evaluate(`(() => {
      const send = window.fetch;
      window.leavingPatches = [];
      window.fetch = function(input, init) {
        if (String(input).includes('/presence') && init?.body) window.leavingPatches.push(JSON.parse(init.body).patch);
        return send.call(this, input, init);
      };
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    })()`);
    assert.ok(await page.waitFor('window.leavingPatches.some(patch => patch.pointer === null)', 5000));
    await page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))");
    assert.ok(await page.waitFor('window.leavingPatches.some(patch => patch.viewport)', 5000));
    assert.deepEqual(page.problems, []);
  });

  it('keeps an offline note edit while another writer changes the same line', { timeout: 110000 }, async t => {
    const { root, visit } = await board(t, { plan: note });
    const page = await visit('#wb-plan', {
      ignore: [/net::ERR_INTERNET_DISCONNECTED/, /Failed to fetch/, /WebSocket connection to .* failed/, /ERR_NETWORK_CHANGED/],
    });
    const read = () => JSON.parse(fs.readFileSync(path.join(root, 'db/elements/plan.json')));
    const network = offline => page.cdp('Network.emulateNetworkConditions', {
      offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await clickOn(page, selector('#wb-plan'));
    await page.press('F2');
    assert.ok(await page.waitFor('document.activeElement.isContentEditable'));
    await page.evaluate('getSelection().selectAllChildren(document.activeElement); getSelection().collapseToEnd()');
    await page.cdp('Network.enable', {});
    await network(true);
    try {
      assert.ok(await page.waitFor('!navigator.onLine'));
      await page.type(' for Friday');
      await page.press('Escape');
      assert.ok(await page.waitFor(`${selector('#wb-plan')}.textContent.includes('Plan ahead for Friday')`));
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="status"]')].some(el => el.getAttribute('aria-label')?.includes('Not saved yet'))`, 20000));
      assert.equal(read().text, 'Plan ahead');
    } finally {
      await network(false);
    }
    const key = () => Object.keys(read()).find(field => field.startsWith('late_'));
    assert.ok(await until(() => !!key(), 18000), JSON.stringify(read()));
    assert.deepEqual(read()[key()], ['Plan ahead for Friday', 'Plan ahead']);
    await runner.json(['write-db', root, JSON.stringify([{ op: 'update', path: 'elements/plan', data: { text: 'Please plan ahead', x: 24 } }])]);
    assert.ok(await until(() => !key(), 62000), 'merged the versions after reconnect');
    assert.deepEqual([read().text, read().x], ['Please plan ahead for Friday', 24]);
    assert.ok(await page.waitFor(`${selector('#wb-plan')}.textContent.includes('Please plan ahead for Friday')`));
    assert.deepEqual(page.problems, []);
  });

  for (const blocked of [false, true]) it(`saves an embed and exports pixels ${blocked ? 'with the inbox worker blocked' : 'through the inbox worker'}`, async t => {
    const html = `<!doctype html><style>body{margin:0}</style><script>
      boardEmbed.onGesture(() => {});
      boardEmbed.onSelect(chosen => {
        if (!chosen) return;
        requestAnimationFrame(() => {
          document.body.style.background = 'rgb(21, 173, 105)';
          for (let i = 0; i < 14; i++) boardEmbed.save({ ready: i });
        });
      });
    </script>`;
    const { visit, root } = await board(t, {
      live: { type: 'html', x: 0, y: 0, w: 400, h: 260, html },
      report: { type: 'link', x: 470, y: 0, title: 'Agenda', href: 'open-artifacts://artifact/art_1234567890' },
    });
    const page = await visit('#wb-live .wb-html-frame', { beforeLoad: `
      window.inboxStarted = false;
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (options?.name === 'whiteboard-inbox' && ${blocked}) throw new Error('disabled');
          super(url, options);
          if (options?.name === 'whiteboard-inbox') this.addEventListener('message', event => {
            if (event.data === 'ready') window.inboxStarted = true;
          });
        }
      };` });
    await clickOn(page, selector('#wb-live'));
    const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'db/elements/live.json'))).state;
    assert.ok(await until(() => saved() === '{"ready":13}', 7000), 'the last save made it to disk');
    assert.equal(await page.evaluate('window.inboxStarted'), !blocked);
    const colored = await page.evaluate(`(async () => {
      const encoded = await window.__openArtifactsWhiteboard.picture('png');
      const result = new Image();
      result.src = 'data:image/png;base64,' + encoded;
      await result.decode();
      const context = new OffscreenCanvas(result.width, result.height).getContext('2d');
      context.drawImage(result, 0, 0);
      const pixels = context.getImageData(0, 0, result.width, result.height).data;
      let n = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 21 && pixels[i + 1] === 173 && pixels[i + 2] === 105) n++;
      return n;
    })()`, { timeout: 30000 });
    assert.ok(colored > 10000, String(colored));
    assert.deepEqual(page.problems, []);
  });

  it('stops a noisy embed without interrupting the other frame', async t => {
    const frame = { type: 'html', x: 0, y: 0, w: 280, h: 190 };
    const { visit, root } = await board(t, {
      loud: { ...frame, html: '<script>for(let n=0;n<2100;n++)boardEmbed.save({n})</script>' },
      quiet: { ...frame, x: 315, html: '<script>boardEmbed.onSelect(on => { if(on) boardEmbed.save({ok:true}) })</script>' },
    });
    const page = await visit('#wb-quiet .wb-html-frame');
    assert.ok(await page.waitFor(selector('#wb-loud .wb-html-stopped'), 8000));
    await clickOn(page, selector('#wb-quiet'));
    const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'db/elements/quiet.json'))).state;
    assert.ok(await until(() => saved() === '{"ok":true}', 7000));
    assert.deepEqual(page.problems, []);
  });

  it('fits an unscaled page and a tall part of another board, undoing each switch in one move', async () => {
    const env = {
      OPEN_ARTIFACTS_HOME: tmpDir('wb-card-home'), OPEN_ARTIFACTS_USER_TYPES: tmpDir('wb-card-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('wb-card-server'), OPEN_ARTIFACTS_BROWSER: 'none',
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    let host, tab;
    try {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      host = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null, builtinTypesDir: path.dirname(typePath('whiteboard')) });
      const caller = { harness: 'e2e', session: 'room-card', workspace: tmpDir('wb-card-client') };
      const publish = async (type, title) => {
        const entry = await host.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/' + type, title, open: 'never' }, caller);
        assert.equal(entry.error, undefined);
        return host.store.require(entry.url);
      };
      const page = await publish('page', 'Weekly poll');
      fs.writeFileSync(path.join(page.root, 'index.html'), `<!doctype html><style>html,body{height:190px;margin:0}</style><body><main>Result</main></body>`);
      const canvas = await publish('whiteboard', 'Weekly meeting');
      mount(canvas.root, {
        poll: { type: 'link', kind: 'slides', x: 0, y: 0, href: 'open-artifacts://artifact/' + page.id, title: 'Earlier label' },
      });
      const saved = () => JSON.parse(fs.readFileSync(path.join(canvas.root, 'db/elements/poll.json'))).preview;
      const label = selector('#wb-poll .al-title');
      tab = await browser.load(host.origin + '/a/' + canvas.id, { ready: label });
      const wait = (test) => until(async () => (await tab.evaluateAll(test)).some(Boolean), 9000);
      assert.ok(await wait(label + '?.textContent === "Weekly poll"'));
      assert.ok(await wait(selector('#wb-poll .al-sub') + '?.textContent === "Artifact"'), 'the page no longer displays a Slides label');
      const press = async (target, shift) => {
        assert.ok(await wait('!!' + target));
        const box = (await tab.evaluateAll(`(() => {
          const r = ${target}?.getBoundingClientRect();
          return r && [r.x + r.width / 2, r.y + r.height / 2];
        })()`)).find(Boolean);
        const top = await tab.evaluate("document.querySelector('iframe').getBoundingClientRect().top");
        await tab.click(box[0], top + box[1], { shift });
      };
      await press(label, true);
      await press(selector('[data-wb-card-switch]'), false);
      assert.ok(await wait(`!!document.querySelector('.wb-linked-preview iframe[allow="fullscreen"]')`));
      assert.ok(await until(() => saved()?.h === 248, 10000), JSON.stringify(saved()));
      assert.equal(saved().w, 560);
      await shot(tab, 'whiteboard-room-live.png');
      await tab.press('z', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
      assert.ok(await until(() => saved() === undefined, 6000), 'undo returns to the original card');
      assert.deepEqual(tab.problems, []);
      await tab.close();

      const poster = await publish('whiteboard', 'Poster');
      mount(poster.root, { strip: { type: 'shape', kind: 'rect', color: 'blue', x: 0, y: 0, w: 200, h: 900 } });
      const view = await publish('whiteboard', 'Poster detail');
      mount(view.root, { poll: { type: 'link', x: 0, y: 0, href: 'open-artifacts://artifact/' + poster.id + '#element=strip' } });
      const detail = () => JSON.parse(fs.readFileSync(path.join(view.root, 'db/elements/poll.json'))).preview;
      tab = await browser.load(host.origin + '/a/' + view.id, { ready: label });
      assert.ok(await wait(label + '?.textContent === "Poster"'));
      await press(label, true);
      await press(selector('[data-wb-card-switch]'), false);
      assert.ok(await wait('!!document.querySelector("#wb-strip")'));
      assert.ok(await until(() => detail()?.w === 200, 10000), JSON.stringify(detail()));
      assert.ok(detail().h > 360 && detail().h <= 504);
      assert.ok(await wait('document.querySelector(".wb-linked-preview iframe")?.offsetWidth === 320'));
      assert.ok(await wait(`(() => {
        const page = document.querySelector('#wb-poll .wb-linked-preview')?.getBoundingClientRect();
        const tools = document.querySelector('.wb-foot')?.getBoundingClientRect();
        return page && tools && page.bottom <= tools.top;
      })()`), 'the grown selection clears the toolbar');
      await shot(tab, 'whiteboard-room-portrait.png');
      await tab.press('z', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
      assert.ok(await until(() => detail() === undefined, 6000), 'undo restores the card before both dimensions changed');
      assert.deepEqual(tab.problems, []);
    } finally {
      await tab?.close();
      await host?.close();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

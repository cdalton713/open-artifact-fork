// The pages of the Shell's Share dialog, on a real daemon (in this process, from source, folders of its own) with the
// built Docs type, in Chrome.
//
//  (a) The title row has the doc's title and Copy private link, which copies the address on this computer; the foot has
//      Export. The foot stays in place while the cards load, and opened with the keyboard, no tooltip
//      covers the cards. The title row stays where it is from page to page, 24px high like its buttons.
//  (b) Export lists three formats, one row each, and More formats and apps the rest, the whole folder last, then the
//      services to connect. Back returns to the page before, with the keyboard on the row it came from; Escape closes.
//  (c) PDF has one row: pressing it exports the paper it names, its menu exports the other. Escape closes the menu
//      alone.
//  (d) Connect opens Settings with that service chosen.
//  (e) Turn into lists the other types and asks the agent for a new artifact of the one picked: skipped while the Shell
//      hides it (`TURN_INTO_SHOWN`).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { exportOptions, listExports, pickExport } from './lib/export-panel.mjs';
import { TURN_INTO_SHOWN } from '../packages/shell/src/shell/model.ts';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 120000 };

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('docs');
  if (missing) return missing;
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

describe('The Share panel’s pages', { skip: skip() }, () => {
  const ctx = {};
  const PANEL = '[data-share-pop]:not([data-ending-style])';
  const step = name => `${PANEL} [data-share-step=${name}]`;

  const clickOn = async selector => {
    const element = `document.querySelector(${JSON.stringify(selector)})`;
    assert.ok(await ctx.page.waitFor(`!!${element}`, 10000), `nothing to press at ${selector}: ${await ctx.page.evaluate("document.querySelector('[data-share-pop]')?.innerText")}`);
    let last = '';
    for (let i = 0; i < 100; i++) {
      const at = await ctx.page.evaluate(`(() => { const e = ${element}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (at && String(at) === last) return ctx.page.click(...at);
      last = String(at);
      await new Promise(done => setTimeout(done, 50));
    }
    assert.fail(`${selector} does not stay`);
  };
  const has = selector => ctx.page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 10000);
  const heading = () => ctx.page.evaluate(`document.querySelector('${PANEL} h2')?.textContent ?? null`);
  const closePanel = async () => {
    if (await ctx.page.evaluate(`!!document.querySelector('${PANEL}')`)) await ctx.page.press('Escape');
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-share-pop]')", 5000), 'Escape did not close the panel');
  };
  const openPanel = async () => {
    await closePanel();
    await clickOn('header button[aria-label="Share"]');
    assert.ok(await has(step('export')), 'the panel has no Export');
  };

  before(async () => {
    ctx.root = tmpDir('shell-share-pages');
    ctx.downloads = path.join(ctx.root, 'Downloads');
    const env = {
      HOME: ctx.root,
      USERPROFILE: ctx.root,
      OPEN_ARTIFACTS_HOME: path.join(ctx.root, 'oa-home'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(ctx.root, 'type-server'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(ctx.root, 'types'),
      OPEN_ARTIFACTS_BROWSER: 'none',
    };
    ctx.previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    const { birth } = await import('../packages/type-server/src/docs/calls.ts');
    const { docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const doc = path.join(ctx.root, 'field-notes');
    fs.mkdirSync(doc);
    assert.equal(birth(docDirOf(doc), { name: 'Field notes', doc: { markdown: '# Field notes\n\nTwo herons on the weir.\n' } }, { id: 'owner', name: 'Owner' }).status, 200);
    ctx.daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, builtinTypesDir: path.dirname(typePath('docs')) });
    ctx.id = ctx.daemon.store.create({ root: doc, type: 'docs', title: 'Field notes' }).id;
    ctx.browser = await launch({ width: 1280, height: 900 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `!!document.querySelector('header button[aria-label="Share"]')`, ignore: [/favicon/] });
    assert.ok(await until(async () => (await ctx.page.evaluateAll("!!document.querySelector('.ProseMirror')").catch(() => [])).includes(true), 30000), 'the doc did not show');
  }, T);

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    for (const [key, value] of Object.entries(ctx.previous ?? {})) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (ctx.root) removeTmp(ctx.root);
  });

  it('keeps its foot in place while the cards load, and covers no card with a tooltip when the keyboard opens it', T, async () => {
    // Every answer takes a while; `offsetTop`, unlike what is on screen, is not part of the opening animation.
    await ctx.page.evaluate(`(() => {
      const fetch = window.quickFetch = window.fetch;
      window.fetch = async (...call) => { await new Promise(done => setTimeout(done, 400)); return fetch(...call); };
      window.places = [];
      const look = () => {
        if (!window.places) return;
        const foot = document.querySelector('[data-share-foot]');
        if (foot) window.places.push([document.querySelector('[data-share-loading]') ? 'loading' : 'cards', foot.offsetTop].join(' '));
        requestAnimationFrame(look);
      };
      look();
      document.querySelector('header button[aria-label="Share"]').focus();
    })()`);
    await ctx.page.press('Enter');
    assert.ok(await has(step('export')), 'Enter did not open the panel');
    assert.ok(await ctx.page.waitFor(`document.querySelector('${PANEL}').contains(document.activeElement)`, 3000), 'the keyboard is not in the panel');
    assert.ok(await has(`${PANEL} [data-share-targets]`), 'no cards came');
    // Longer than a tooltip waits.
    await new Promise(done => setTimeout(done, 1200));
    const places = await ctx.page.evaluate('(() => { const seen = [...new Set(window.places)]; window.places = null; window.fetch = window.quickFetch; return seen; })()');
    assert.deepEqual(places.map(place => place.split(' ')[0]), ['loading', 'cards'], `the foot moved: ${places}`);
    assert.equal(places[0].split(' ')[1], places[1].split(' ')[1], `the foot moved: ${places}`);
    assert.ok(await ctx.page.evaluate(`(() => {
      const button = document.querySelector('${PANEL} [data-share-step=settings]').getBoundingClientRect();
      return !!document.elementFromPoint(button.x + button.width / 2, button.bottom + 14)?.closest('[data-share-pop]');
    })()`), 'a tooltip lies over the panel');
  });

  it('has the title and Copy private link at the top, Export at the foot', T, async () => {
    await openPanel();
    assert.equal(await heading(), 'Field notes');
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-share-foot] [data-share-step]')].map(row => row.textContent)"), TURN_INTO_SHOWN ? ['Export', 'Turn into'] : ['Export']);
    await ctx.page.evaluate("Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { window.copied = text } })");
    assert.ok(await has(`${PANEL} [data-share-link]`));
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-share-link]').textContent"), 'Copy private link');
    const WIDTH = "document.querySelector('[data-share-link]').offsetWidth";
    const wide = await ctx.page.evaluate(WIDTH);
    await clickOn(`${PANEL} [data-share-link]`);
    assert.ok(await ctx.page.waitFor('window.copied', 5000), 'nothing was copied');
    assert.equal(new URL(await ctx.page.evaluate('window.copied')).pathname, `/a/${ctx.id}`);
    // "Copied" is over the label, in a button that stays as wide.
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-share-link]').innerText.trim()"), 'Copied');
    assert.equal(await ctx.page.evaluate(WIDTH), wide, 'the button changed its width');
  });

  it('is a dialog in the middle of the window whose title row keeps its place', T, async () => {
    await openPanel();
    // It grows a little as it opens.
    assert.ok(await ctx.page.waitFor(`document.querySelector('${PANEL}').getBoundingClientRect().width === 520`, 3000), 'the dialog is not 520 wide');
    const look = () => ctx.page.evaluate(`(() => {
      const box = selector => { const r = document.querySelector('${PANEL}' + selector).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
      const [x, y, width] = box('');
      return { x, y, width, middle: Math.abs(x + width / 2 - innerWidth / 2) <= 1, title: box(' h2').slice(3), close: box(' [aria-label=Close]') };
    })()`);
    const share = await look();
    assert.deepEqual([share.middle, share.title, share.close.slice(2)], [true, [24], [24, 24]], JSON.stringify(share));
    await clickOn(step('export'));
    assert.ok(await has(`${PANEL} [data-export-row=Word]`));
    assert.deepEqual(await look(), share, 'the dialog moved from one page to the next');
    // The page under it is out of reach, and a press there closes the dialog.
    assert.equal(await ctx.page.evaluate("!!document.querySelector('iframe').closest('[inert], [aria-hidden=true]')"), true);
    await ctx.page.click(20, 700);
    assert.ok(await ctx.page.waitFor("!document.querySelector('[data-share-pop]')", 3000), 'a press outside did not close it');
  });

  it('lists three formats on Export and the rest behind More formats and apps', T, async () => {
    await openPanel();
    await clickOn(step('export'));
    assert.ok(await has(`${PANEL} [data-export-row=Word]`));
    assert.equal(await heading(), 'Export');
    const rows = () => ctx.page.evaluate(`[...document.querySelectorAll('${PANEL} [data-export-row]')].map(row => row.dataset.exportRow)`);
    assert.deepEqual(await rows(), ['Word', 'PDF', 'Markdown']);
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-send-group]')"), false, 'nothing is set up to send to');
    await clickOn(step('more'));
    assert.ok(await has(`${PANEL} [data-export-row=HTML]`));
    assert.equal(await heading(), 'More formats and apps');
    assert.deepEqual(await rows(), ['HTML', 'Text', 'Whole folder (.zip)']);
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-send-connect-to]')].map(row => row.dataset.sendConnectTo)"), ['wechat', 'feishu', 'google', 'micropub']);
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-send-connect] [data-service-logo]')].map(logo => logo.dataset.serviceLogo)"), ['wechat', 'feishu', 'google', 'micropub'], 'each service has its logo');
    assert.ok(await ctx.page.waitFor("document.activeElement?.hasAttribute('data-share-back')", 3000), 'the keyboard is not on Back');
    await ctx.page.press('Enter');
    assert.ok(await ctx.page.waitFor("document.activeElement?.dataset.shareStep === 'more'", 3000), 'the keyboard is not back on the row');
    assert.equal(await heading(), 'Export');
    await clickOn(`${PANEL} [data-share-back]`);
    assert.ok(await ctx.page.waitFor("document.activeElement?.dataset.shareStep === 'export'", 3000), 'the keyboard is not back on Export');
    assert.equal(await heading(), 'Field notes');
    await clickOn(step('export'));
    assert.ok(await has(`${PANEL} [data-export-row=Word]`));
    await closePanel();
    // Opened again, it starts at its first page.
    await openPanel();
    assert.equal(await heading(), 'Field notes');
  });

  it('exports PDF from one row: the paper it names, or the one picked in its menu', T, async () => {
    const pdfs = () => (fs.existsSync(ctx.downloads) ? fs.readdirSync(ctx.downloads) : []).filter(file => file.endsWith('.pdf'));
    const sizeOf = file => /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(fs.readFileSync(path.join(ctx.downloads, file), 'latin1'))?.slice(1).map(side => Math.round(Number(side)));
    const exported = async what => {
      const before = pdfs();
      await pickExport(ctx.page, what);
      let name;
      assert.ok(await until(() => (name = pdfs().find(file => !before.includes(file))) && sizeOf(name), 60000), `${what}: no PDF came: ${await ctx.page.evaluate('document.body.innerText')}`);
      return sizeOf(name);
    };
    assert.equal((await listExports(ctx.page)).filter(name => name.startsWith('PDF')).length, 1);
    // `exportOptions` closes the menu with Escape: the panel stays.
    assert.deepEqual((await exportOptions(ctx.page, 'PDF')).flat(), ['US Letter', 'A4']);
    assert.equal(await heading(), 'Export', 'Escape closed more than the menu');
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-export-row=PDF] [data-export-choice]').textContent"), 'US Letter');
    assert.deepEqual(await exported('PDF'), [612, 792]);
    const [width, height] = await exported('PDF · A4');
    assert.ok(Math.abs(width - 595) <= 1 && Math.abs(height - 842) <= 1, `A4 is ${width}×${height}`);
  });

  it('opens Settings on the service Connect names', T, async () => {
    await openPanel();
    await clickOn(step('export'));
    await clickOn(step('more'));
    await ctx.page.evaluate('(window.opened = [], window.open = address => (window.opened.push(String(address)), {}), true)');
    await clickOn(`${PANEL} [data-send-connect-to=google]`);
    assert.ok(await ctx.page.waitFor('window.opened.length', 5000), 'nothing was opened');
    const address = await ctx.page.evaluate('window.opened[0]');
    assert.equal(address, `${ctx.daemon.origin}/#settings/send/google`);
    await closePanel();
    const settings = await ctx.browser.load(address, { ready: "!!document.querySelector('[data-send-form]')", ignore: [/favicon/] });
    try {
      assert.equal(await settings.evaluate("document.querySelector('[data-send-form] select')?.value ?? document.querySelector('[data-send-form]').dataset.provider"), 'google');
      assert.deepEqual(settings.problems, []);
    } finally {
      await settings.close();
    }
  });

  it('asks the agent to turn the doc into another type', { ...T, skip: TURN_INTO_SHOWN ? false : 'Turn into is hidden' }, async () => {
    await openPanel();
    await clickOn(step('turn'));
    assert.ok(await has(`${PANEL} [data-turn-into=slides]`));
    assert.equal(await heading(), 'Turn into');
    const types = await ctx.page.evaluate("[...document.querySelectorAll('[data-turn-into]')].map(row => row.dataset.turnInto)");
    assert.ok(!types.includes('docs'), 'a doc turns into a doc');
    for (const type of ['design', 'page', 'whiteboard']) assert.ok(types.includes(type), `no ${type}: ${types}`);
    const asked = () => ctx.daemon.inbox.all().filter(message => message.artifactId === ctx.id && /Turn "Field notes" into/.test(message.text ?? ''));
    assert.equal(asked().length, 0);
    await clickOn(`${PANEL} [data-turn-into=slides]`);
    assert.ok(await until(() => asked().length, 10000), `nobody was asked: ${JSON.stringify(ctx.daemon.inbox.all())}`);
    assert.match(asked()[0].text, /a new artifact of the type "slides"/);
    assert.ok(await ctx.page.waitFor("[...document.querySelectorAll('[data-toast]')].some(toast => toast.innerText.includes('to turn it into Slides'))", 5000), 'no toast');
    assert.equal(asked().length, 1);
    assert.deepEqual(ctx.page.problems, []);
  });
});

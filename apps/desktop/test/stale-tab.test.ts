import type { ArtifactView } from '@openartifactsai/protocol';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * A tab with work that is not saved is not reloaded when the daemon comes back: the doc's folder is made read-only, so
 * what is typed stays unsaved, and the service is restarted from its panel, whose question names the tab. The page is
 * connected again by itself: no Reload, the same page, and what was typed is saved once the folder can be written; so is
 * what was typed while the service was stopped, which the tab could not hear of. A page the new daemon does not know (the
 * home's key is another one, as after an update its release is) is kept as it was and shows Reload, which asks first:
 * Cancel keeps it, Reload brings the tab back on the new daemon.
 *
 * Throwaway profile, free port that is not 4800; the daemon is stopped by the pid its own daemon.json names.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { treeText as savedText, fillOfflineStore, waitForEditorPaint } from './lib/editing.ts';
import { alive, daemonState, freePort, leftovers, makeProfile, sleep, stopDaemon, until } from './lib/env.ts';

const T = { timeout: 180_000 };
const inDocs = (url: string) => /\/docs\/[0-9a-f]+\//.test(url);
const js = (value: unknown) => JSON.stringify(value);

/** Sets `mode` on `dir` and everything under it (directories get the execute bit). */
function chmodTree(dir: string, fileMode: number, dirMode: number) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (statSync(path).isDirectory()) chmodTree(path, fileMode, dirMode);
      else chmodSync(path, fileMode);
    } catch (error) {
      // The daemon writes beside this: a temporary file listed here may have been renamed into place since.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  chmodSync(dir, dirMode);
}

// Windows can write the temporary file while replacement of a read-only document is still being retried.
it('counts an autosave only when it replaces the document', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-autosave-'));
  try {
    const file = join(root, 'content.json');
    const pending = file + '.12345678.tmp';
    writeFileSync(file, 'before');
    writeFileSync(pending, 'after');
    assert.equal(savedText(root), 'before');
    renameSync(pending, file);
    assert.equal(savedText(root), 'after');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('a tab with unsaved work when the daemon comes back', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let doc: ArtifactView;
  let folder: string;

  before(async () => {
    profile = makeProfile('oa-desktop-stale-');
    port = await freePort();
    app = await launchApp(profile, port);
    await app.line(/\[desktop\] ready /);
    await app.connect();
    folder = join(profile.artifacts, 'ferry');
    doc = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: 'Ferry', blank: true, folder });
    assert.ok(doc.id, js(doc));
  });

  after(async () => {
    try {
      chmodTree(folder, 0o644, 0o755);
    } catch {
      // Not made.
    }
    await app?.quit({ force: true });
    await stopDaemon(profile);
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  const tab = async () => (await app.state()).tabs.find((t) => t.id === doc.id);

  const paragraph = `document.querySelector('.doc-text[contenteditable="true"] p')`;
  const editor = async (timeoutMs: number) => {
    const view = await app.view(doc.id);
    if (!(await waitForEditorPaint(view, inDocs, `!!${paragraph}`, timeoutMs))) {
      const state = await view.inFrame(inDocs, `({
        ready: document.readyState, hidden: document.hidden, mounted: !!document.querySelector('.doc-editor'),
        error: document.querySelector('.doc-failed')?.textContent?.slice(0, 160),
        opening: document.body?.innerText.startsWith('Opening')
      })`);
      assert.fail(`the doc editor did not draw: ${js({ tab: (await tab())?.status, editor: state ?? 'no frame' })}`);
    }
    return view;
  };

  /** Types `words` at the end of the doc's first paragraph. */
  const typeAtEnd = async (view: Awaited<ReturnType<typeof editor>>, words: string) => {
    const placed = await view.inFrame<boolean>(
      inDocs,
      `(() => { const p = ${paragraph}; const root = p.closest('[contenteditable]'); root.focus(); const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); s.addRange(r); return document.activeElement === root; })()`,
    );
    assert.equal(placed, true, 'the editor did not take focus');
    await view.type(words);
  };

  /** Types while the doc's folder cannot be written: the words stay unsaved. */
  const typeUnsaved = async (view: Awaited<ReturnType<typeof editor>>, words: string) => {
    chmodTree(folder, 0o444, 0o555);
    await typeAtEnd(view, words);
    assert.ok(await until(async () => (await tab())?.saved === 'unsaved', 30_000), js(await tab()));
    await sleep(500);
    // A retry can be saving again. It must still be unsafe to leave.
    assert.equal(present(await tab()).unsaved, true);
  };

  /** Presses something in the service panel, and Yes where it asks. */
  const service = async (what: 'stop' | 'start') => {
    const page = app.chrome;
    const press = async (id: string) => {
      assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=${id}]') && !document.querySelector('[data-testid=${id}]').disabled`), `no ${id}`);
      await page.evaluate<boolean>(`document.querySelector('[data-testid=${id}]').click(), true`);
    };
    await page.evaluate<boolean>(`desktop.select('home')`);
    await press('service-status');
    await press(`service-${what}`);
    if (what === 'stop') await press('confirm-stop-yes');
    assert.ok(await page.waitFor(`document.querySelector('[data-testid=service-panel]')?.dataset.state === '${what === 'stop' ? 'stopped' : 'running'}'`, 60_000), `the service did not ${what}`);
    await page.evaluate<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
  };

  /** Restarts the service from its panel, whose question names the tab whose work is not saved. */
  const restart = async () => {
    const was = present(daemonState(profile)).pid;
    const page = app.chrome;
    await page.evaluate<boolean>(`desktop.select('home')`);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=service-status]')`));
    await page.evaluate<boolean>(`document.querySelector('[data-testid=service-status]').click(), true`);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=service-restart]')`));
    await page.evaluate<boolean>(`document.querySelector('[data-testid=service-restart]').click(), true`);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=confirm-restart-yes]')`));
    const named = await page.evaluate<string>(`[...document.querySelectorAll('[data-testid=confirm-restart-line]')].map((n) => n.textContent).join(' | ')`);
    assert.match(named, /Ferry/, `the restart question does not name the unsaved tab: ${named}`);
    await page.evaluate<boolean>(`document.querySelector('[data-testid=confirm-restart-yes]').click(), true`);
    assert.ok(
      await until(() => daemonState(profile)?.pid && present(daemonState(profile)).pid !== was && alive(present(daemonState(profile)).pid), 60_000),
      'no new daemon',
    );
    assert.ok(await page.waitFor(`document.querySelector('[data-testid=service-panel]')?.dataset.state === 'running'`, 30_000));
    await page.evaluate<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
  };

  const reload = () => `document.querySelector('[data-tab=${js(doc.id)}] .tab-reload')`;
  const loadedAgain = (from = 0) => app.lines.slice(from).some((l) => new RegExp(`tab ${doc.id}: loaded again`).test(l));

  it('is connected again by itself: the same page, no Reload, and what was typed is saved', T, async () => {
    assert.equal((await app.open(doc.id)).ok, true);
    // The Shell and the editable paragraph become ready independently, including after a restart.
    assert.ok(await until(async () => (await tab())?.status === 'ready', 15_000), 'the Shell did not become ready');
    const view = await editor(20_000);
    await typeUnsaved(view, 'Kept over the restart.');
    await view.evaluate<string>(`window.__marker = 'kept'`);
    await restart();

    await app.line(/kept as it was \(it had unsaved work when the daemon went away\)/);
    await app.line(new RegExp(`tab ${doc.id}: its page is connected again`), 30_000);
    assert.ok(await until(async () => (await tab())?.status === 'ready', 5_000), js(await tab()));
    await sleep(1000);
    assert.equal(present(await tab()).status, 'ready');
    // The folder still cannot be written: the tab goes on saying that something is not saved.
    assert.ok(await until(async () => (await tab())?.unsaved === true, 5_000), js(await tab()));
    assert.equal(savedText(folder).includes('Kept over the restart.'), false);
    assert.equal(await view.evaluate('window.__marker'), 'kept', 'the page was loaded again');
    assert.equal(loadedAgain(), false);
    assert.equal(app.lines.some((l) => /cannot be connected again/.test(l)), false, 'the tab asked for Reload');
    assert.equal(await app.chrome.evaluate<boolean>(`!!${reload()}`), false, 'Reload shows in the tab');

    // The folder can be written again: the page saves what was typed before the restart.
    chmodTree(folder, 0o644, 0o755);
    assert.ok(await until(async () => savedText(folder).includes('Kept over the restart.') && (await tab())?.unsaved === false, 60_000), `not saved: ${js(await tab())}`);
    assert.equal(await view.evaluate('window.__marker'), 'kept', 'the page was loaded again');
  });

  for (const veto of [false, true]) it(`saves edits made while stopped ${veto ? 'when the page refuses to leave' : 'with offline storage'}`, T, async () => {
    assert.equal((await app.open(doc.id)).ok, true);
    const view = await editor(20_000);
    const words = veto ? 'Stay on this page.' : 'Written while it was away.';
    await view.evaluate<string>(`window.__marker = 'kept'`);
    if (veto) await fillOfflineStore(view, inDocs);
    await service('stop');
    assert.ok(await until(async () => (await tab())?.status === 'stopped', 10_000), js(await tab()));
    assert.equal(present(await tab()).unsaved, false);
    await app.chrome.evaluate<boolean>(`desktop.select(${js(doc.id)})`);
    await typeAtEnd(view, words);
    const from = app.lines.length;
    await service('start');

    assert.ok(await until(async () => (await tab())?.status === 'ready' && savedText(folder).includes(words) && !(await tab())?.unsaved, 60_000), js(await tab()));
    const since = app.lines.slice(from);
    assert.equal(since.some((l) => /cannot be connected again/.test(l)), false, since.join('\n'));
    if (veto || !loadedAgain(from)) {
      assert.ok(since.some((l) => /kept as it was \(something was written while the daemon was away\)/.test(l)), since.join('\n'));
      assert.equal(await view.evaluate('window.__marker'), 'kept', 'the page was loaded again');
    }
    assert.equal(await app.chrome.evaluate<boolean>(`!!${reload()}`), false, 'Reload shows in the tab');
  });

  it('is kept as it was and shows Reload when its page cannot be connected again, and Reload brings it back', T, async () => {
    assert.equal((await app.open(doc.id)).ok, true);
    const view = await editor(20_000);
    const from = app.lines.length;
    await fillOfflineStore(view, inDocs);
    await typeUnsaved(view, 'Not saved yet.');
    await view.evaluate<string>(`window.__marker = 'kept'`);
    // The next daemon does not know the views of this one.
    rmSync(join(profile.oaHome, 'home-key.json'));
    await restart();
    const page = app.chrome;

    // Kept as it was: not loaded again, the same page, Reload in its tab.
    assert.ok(await until(async () => (await tab())?.status === 'stale', 15_000), js(await tab()));
    await app.line(new RegExp(`tab ${doc.id}: its page cannot be connected again`));
    // Longer than its Shell takes to ask for its view again.
    await sleep(3000);
    assert.equal(present(await tab()).status, 'stale');
    assert.equal(await view.evaluate('window.__marker'), 'kept', 'the page was loaded again');
    assert.equal(loadedAgain(from), false);
    assert.ok(await page.waitFor(`!!${reload()}`), 'no Reload in the tab');

    // The folder can be written again; Reload brings the tab back on the new daemon.
    chmodTree(folder, 0o644, 0o755);
    // Reload asks first: Cancel keeps the tab as it was.
    const dialog = `document.querySelector('[data-testid=unsaved-dialog]')`;
    await page.evaluate<boolean>(`document.querySelector('[data-tab=${js(doc.id)}] .tab-reload').click(), true`);
    assert.ok(await page.waitFor(`${dialog}?.dataset.kind === 'reload'`), 'Reload did not ask first');
    assert.equal((await app.state()).ask?.kind, 'reload');
    await page.evaluate<boolean>(`document.querySelector('[data-testid=confirm-unsaved-cancel]').click(), true`);
    await app.line(new RegExp(`reload ${doc.id}: kept \\(cancelled\\)`));
    assert.ok(await page.waitFor(`!${dialog}`), 'the question stayed up');
    assert.equal(present(await tab()).status, 'stale');
    assert.equal(await view.evaluate('window.__marker'), 'kept', 'Cancel loaded the page again');
    // Asked again, Reload.
    await page.evaluate<boolean>(`document.querySelector('[data-tab=${js(doc.id)}] .tab-reload').click(), true`);
    assert.ok(await page.waitFor(`${dialog}?.dataset.kind === 'reload'`), 'Reload did not ask the second time');
    await page.evaluate<boolean>(`document.querySelector('[data-testid=confirm-unsaved-yes]').click(), true`);
    assert.ok(await until(async () => (await tab())?.status === 'ready', 30_000), js(await tab()));
    await app.line(new RegExp(`tab ${doc.id}: unsaved work let go for the reload asked for`));
    await app.line(new RegExp(`tab ${doc.id}: loaded again`));
    assert.equal(await page.evaluate<boolean>(`!!document.querySelector('[data-tab=${js(doc.id)}] .tab-reload')`), false);
    await editor(30_000);
  });
});

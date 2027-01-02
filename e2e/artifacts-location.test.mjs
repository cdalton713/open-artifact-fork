// The projects of a person's artifacts on the home page, in Chrome: each card names its artifact's project, and the list
// narrows to one project, telling two projects of one name apart. The daemon runs in this process, from source; `note` is
// a static user type, so only the home page has to be built.
//
// Where a session's artifacts go (the Open Artifacts folder, the checkout, `config set`, worktrees, doctor) is checked
// without a browser in packages/daemon/test/artifacts-location-cli.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { writeNoteType } from './lib/sample-pages.mjs';
import { browserOff, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const skip =
  browserOff || !findChrome()
    ? 'no browser (E2E_BROWSER=0 or no Chrome)'
    : fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))
      ? false
      : 'the home page is not built (npm run build)';

describe("the projects of the person's artifacts on the home page", { skip }, () => {
  let daemon;

  /** A folder called `name` that looks like a Git checkout. */
  const checkout = (name) => {
    const dir = path.join(tmpDir('location'), name);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    return dir;
  };
  /** An artifact made by a session working in `workspace`: it goes under the person's Open Artifacts folder. */
  const make = async (workspace, title) => {
    const made = await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/note', title, open: 'never' }, { harness: 'cli', session: `at-${path.basename(workspace)}`, workspace });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    return made;
  };

  before(async () => {
    const root = tmpDir('location-daemon');
    const types = path.join(root, 'types');
    writeNoteType(types, 'trip');
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(root, 'home'),
      OPEN_ARTIFACTS_HOME_WORKSPACE: path.join(root, 'OpenArtifacts'),
      OPEN_ARTIFACTS_USER_TYPES: types,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
    });
    for (const name of ['OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR']) delete process.env[name];
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null });
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it("the home page names each artifact's project and narrows the list to one", T, async () => {
    // Projects enough for the list of them to be long, and two of one name.
    const others = ['shop', 'site', 'kept', 'docs-site', 'api', 'handbook', 'engine', 'unrelated', 'portal', 'app'];
    for (const name of others) await make(checkout(name), `Notes of ${name}`);
    const first = checkout('gallery');
    const second = checkout('gallery');
    await make(first, 'Plan');
    await make(second, 'Launch');
    await make(second, 'Review');
    const browser = await launch({ width: 1200, height: 900 });
    try {
      // The home page is the library page: each card names its project; the filter menu narrows to some.
      const page = await browser.load(`${daemon.origin}/`, { ready: `document.querySelectorAll('.oa-item .oa-project[data-project]').length >= ${others.length + 3}`, ignore: [/favicon\.ico/] });
      assert.deepEqual(page.problems, []);
      /** The middle of the element `selector` matches (the one whose text has `text`, when given). */
      const pointAt = async (selector, text) => {
        const at = await page.evaluate(
          `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(text ?? null)} === null || e.textContent.includes(${JSON.stringify(text ?? '')})); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
        );
        assert.ok(at, `nothing matches ${selector} ${text ?? ''}`);
        return at;
      };
      const clickOn = async (selector, text) => page.click(...(await pointAt(selector, text)));
      /** The cards shown: [title, the project its chip names (its folder), the chip's text]. */
      const cards = () =>
        page.evaluate(
          "[...document.querySelectorAll('.oa-item')].map(item => { const chip = item.querySelector('.oa-project'); return [item.querySelector('.oa-name').textContent, chip?.dataset.project ?? '', (chip?.textContent ?? '').replace(/ · $/, '')]; })",
        );
      /** The Project submenu's choices: [project folder, its text, its count, whether it is picked]. */
      const choices = () =>
        page.evaluate(
          "[...document.querySelectorAll('.oa-submenu [role=menuitemcheckbox][data-project]')].map(b => [b.dataset.project, b.querySelector('.oa-menu-label').textContent, b.querySelector('.oa-menu-count').textContent, b.getAttribute('aria-checked') === 'true'])",
        );
      const all = await cards();
      // Every card of a session's artifact names its project by the folder's name.
      const mine = all.filter(([, folder]) => path.basename(folder) === 'gallery');
      assert.deepEqual(mine.map(([title, , chip]) => [title, chip]).sort(), [['Launch', 'gallery'], ['Plan', 'gallery'], ['Review', 'gallery']]);

      // Sort and filter → Project: two projects of one name are told apart by the folder each is in, each with how
      // many artifacts it has; none picked (all of them shown).
      await clickOn('.oa-tool[aria-label="Sort and filter"]');
      assert.ok(await page.waitFor("!!document.querySelector('[role=menu]')", 5000), 'the filter menu did not open');
      // A row's choices open beside it while the mouse is over it.
      await page.hover(...(await pointAt('[role=menu] [role=menuitem][aria-haspopup=menu]', 'Project')));
      assert.ok(await page.waitFor("document.querySelectorAll('.oa-submenu [role=menuitemcheckbox][data-project]').length > 0", 5000), 'no Project choices');
      assert.ok(await page.evaluate(`(() => {
        const panel = document.querySelector('.oa-submenu');
        const box = panel.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight && (panel.scrollHeight <= panel.clientHeight || getComputedStyle(panel).overflowY === 'auto');
      })()`), 'the project choices must fit the window or scroll inside it');
      const sites = (await choices()).filter(([folder]) => path.basename(folder) === 'gallery');
      assert.equal(sites.length, 2, JSON.stringify(await choices()));
      assert.deepEqual(
        sites.map(([, text, count]) => `${text} ${count}`).sort(),
        [`gallery (${path.basename(path.dirname(first))}) 1`, `gallery (${path.basename(path.dirname(second))}) 2`].sort(),
      );
      assert.ok((await choices()).every(([, , , on]) => !on), 'a project is picked before any click');

      // One project: its artifacts only, wherever their folders are.
      const two = sites.find(([, , count]) => count === '2')[0];
      const pick = folder => clickOn(`.oa-submenu [role=menuitemcheckbox][data-project="${folder.replace(/["\\]/g, '\\$&')}"]`);
      const panelTop = () => page.evaluate("document.querySelector('.oa-submenu').getBoundingClientRect().top");
      const beforePick = await panelTop();
      await pick(two);
      assert.ok(await page.waitFor("document.querySelectorAll('.oa-item').length === 2", 10000), JSON.stringify(await cards()));
      assert.deepEqual((await cards()).map(([title, folder]) => [title, folder]).sort(), [['Launch', two], ['Review', two]]);
      assert.deepEqual((await choices()).filter(([, , , on]) => on).map(([folder]) => folder), [two]);
      assert.ok(await page.evaluate("document.querySelector('.oa-menu').getBoundingClientRect().bottom <= innerHeight"), 'the new actions must fit the window');
      assert.ok(Math.abs(await panelTop() - beforePick) < 1, 'the open list must stay under the pointer when the main menu grows');
      // And back to all of them.
      await pick(two);
      assert.ok(await page.waitFor(`document.querySelectorAll('.oa-item').length === ${all.length}`, 10000), JSON.stringify(await cards()));
      assert.deepEqual(page.problems, []);
    } finally {
      await browser.close();
    }
  });
});

#!/usr/bin/env node
/**
 * Do the Desktop app and the runtime still work together when only one of them is updated? Both happen to people: a
 * release without a Desktop release brings the newest app a newer runtime, and a code pack starts on any runtime from its
 * `minRuntime` on. So this starts, for real and out of sight, each app with the other runtime:
 *
 *   the newest Desktop release's code, built from its tag    with the runtime of this checkout
 *   this commit's code                                       with the oldest runtime it says it works with, from npm
 *                                                            (`minRuntime` in apps/desktop/package.json; nothing to do
 *                                                            while that is this version)
 *
 * and looks whether the app comes up on that runtime, lists an artifact in its library and opens it, with no error. Each
 * app is driven by the test helpers of its own commit, which know its page.
 *
 * Everything runs in throwaway homes, on free ports. Needs what Desktop's own tests need: `npm run build` and
 * `node scripts/build-skill.mjs` here, then in apps/desktop `npm ci`, `npm exec -- install-electron`, `npm run build`.
 *
 *   node scripts/desktop-compat.mjs [--fetch]     --fetch: ask origin for the tag (a shallow checkout, as in CI)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildDesktopAt, linkFolder, newestDesktopTag, withBuilds } from './desktop-at.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const versionIn = (folder) => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version;

/** Starts the built `app` (an `apps/desktop`) with `runtime` as the one it carries. Throws with the app's log. */
async function smoke(app, runtime) {
  const resources = join(app, 'resources');
  mkdirSync(resources, { recursive: true });
  linkFolder(runtime, join(resources, 'runtime'));
  const helpers = (file) => import(pathToFileURL(join(app, 'test', 'lib', file)).href);
  const { launchApp, library } = await helpers('app.ts');
  const { daemonState, freePort, leftovers, makeProfile, stopDaemon, until } = await helpers('env.ts');
  const profile = makeProfile('oa-desktop-compat-');
  let desktop = null;
  const check = (good, what) => {
    if (!good) throw new Error(what);
  };
  try {
    desktop = await launchApp(profile, await freePort());
    const line = await desktop.line(/\[desktop\] ready /, 90_000);
    const { daemon } = JSON.parse(line.slice(line.indexOf('{')));
    check(daemon.version === versionIn(runtime), `the app runs on ${daemon.version}, not on ${versionIn(runtime)}`);
    await desktop.connect();
    const thrown = [];
    desktop.cdp.on((message) => message.method === 'Runtime.exceptionThrown' && thrown.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text));
    // Once more, now that someone listens: it says again what was thrown before.
    await desktop.chrome.send('Runtime.disable');
    await desktop.chrome.send('Runtime.enable');
    const made = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: 'Ferry notes', blank: true, folder: join(profile.artifacts, 'ferry') });
    check(made.id, `no artifact was made: ${JSON.stringify(made)}`);
    check(await desktop.chrome.waitFor(`!!document.querySelector('.oa-item[data-artifact="${made.id}"]')`, 20_000), 'the library does not list the artifact');
    const opened = await desktop.open(made.id);
    check(opened.ok, `the artifact does not open: ${JSON.stringify(opened)}`);
    const tab = async () => (await desktop.state()).tabs.find((one) => one.id === made.id);
    check(await until(async () => (await tab())?.status === 'ready', 30_000), `the artifact did not come up: ${JSON.stringify(await tab())}`);
    check(!thrown.length, `the page threw: ${thrown.join('\n')}`);
    // The app goes on without an answer it can do without, and only logs it: the runtime does not know the call.
    const unknown = desktop.lines.filter((text) => text.includes('No /api/open-artifacts.'));
    check(!unknown.length, `the runtime does not know what the app asks it: ${unknown.join('\n')}`);
  } catch (error) {
    throw new Error(`${error.message}\n\nThe app's log:\n${desktop?.lines.join('\n') ?? '(it did not start)'}`);
  } finally {
    await desktop?.quit({ force: true }).catch(() => {});
    await stopDaemon(profile);
    await until(() => !leftovers(profile).length, 10_000);
    rmSync(profile.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The published runtime `version`, unpacked in `dir`: the folder the app carries, as npm has it. */
function runtimeFromNpm(version, dir) {
  mkdirSync(dir, { recursive: true });
  // Windows: npm is a .cmd, which only a shell starts. Nothing of it comes from outside (`version` is checked).
  execFileSync('npm', ['pack', `@openartifactsai/cli@${version}`, '--silent'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32', windowsHide: true });
  const archive = readdirSync(dir).find((name) => name.endsWith('.tgz'));
  execFileSync('tar', ['-xzf', archive], { cwd: dir, windowsHide: true });
  return join(dir, 'package');
}

/** The older runtime this commit's app must still work with; null: none but its own. */
export function olderRuntime({ version, minRuntime = version }) {
  if (!/^\d+\.\d+\.\d+$/.test(minRuntime)) throw new Error(`minRuntime in apps/desktop/package.json is no version: ${minRuntime}`);
  return minRuntime === version ? null : minRuntime;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { fetch: { type: 'boolean', default: false } } });
  const runtime = join(root, 'apps', 'desktop', 'resources', 'runtime');
  if (!existsSync(join(runtime, 'package.json'))) throw new Error('No runtime in apps/desktop/resources/runtime: run npm run build in apps/desktop');
  const pkg = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
  await withBuilds('oa-desktop-compat-', async (work) => {
    // While this very commit is released its tag is there too, and the one before it is what people have.
    const tag = newestDesktopTag(root, { fetch: values.fetch, before: 'HEAD' });
    await smoke(buildDesktopAt(root, tag, join(work, 'old')), runtime);
    console.log(`The app of ${tag} works with the runtime here (${versionIn(runtime)}).`);
    const older = olderRuntime(pkg);
    if (!older) return console.log(`The app here asks for its own runtime (${pkg.version}): no older one to try.`);
    await smoke(buildDesktopAt(root, 'HEAD', join(work, 'new')), runtimeFromNpm(older, join(work, 'runtime')));
    console.log(`The app here works with runtime ${older} (minRuntime).`);
  });
}

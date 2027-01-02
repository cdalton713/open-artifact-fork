/**
 * Open Artifacts Desktop's code as it is in another commit, built beside this checkout: what the newest Desktop release
 * is compared with (`desktop-changed.mjs`) and run from (`desktop-compat.mjs`).
 *
 * The commit's own sources are unpacked and built by its own `build.ts`. The npm packages are the ones installed here,
 * linked in, so nothing is installed; the repository's own packages come from the commit.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const run = (program, args, cwd) => execFileSync(program, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
export const git = (root, ...args) => run('git', args, root).trim();
export const versionOf = (tag) => tag.slice('desktop-v'.length);

/** The newest of `tags` that is a Desktop release's, by its version. */
export function newestOf(tags) {
  const key = (tag) => TAG.exec(tag).slice(1).map(Number);
  return tags.filter((tag) => TAG.test(tag)).sort((a, b) => key(a).reduce((order, part, i) => order || part - key(b)[i], 0)).at(-1) ?? null;
}

/**
 * The newest Desktop release's tag. `fetch`: a shallow checkout (CI) has no tags, so origin is asked and that one tag is
 * fetched. `before`: a commit whose own tag does not count, as while that commit is being released.
 */
export function newestDesktopTag(root, { fetch = false, before = null } = {}) {
  const lines = (fetch ? git(root, 'ls-remote', '--tags', 'origin', 'refs/tags/desktop-v*') : git(root, 'show-ref', '--tags', '-d')).split('\n');
  const commits = new Map();
  // An annotated tag is listed twice; the second line, `<tag>^{}`, has the commit.
  for (const [commit, ref] of lines.map((line) => line.split(/\s+/))) if (ref) commits.set(ref.replace('refs/tags/', '').replace('^{}', ''), commit);
  const not = before && git(root, 'rev-parse', `${before}^{commit}`);
  const tag = newestOf([...commits].filter(([, commit]) => commit !== not).map(([name]) => name));
  if (!tag) throw new Error('No desktop-v<version> tag here: fetch the tags (git fetch --tags), or pass --fetch');
  // `--depth` in a full checkout would cut its history off there.
  const shallow = fetch && git(root, 'rev-parse', '--is-shallow-repository') === 'true';
  if (fetch) git(root, 'fetch', ...(shallow ? ['--depth', '1'] : []), '--no-tags', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`);
  return tag;
}

/** A junction needs no rights on Windows, and is a plain link elsewhere. */
export const linkFolder = (target, path) => symlinkSync(target, path, 'junction');

/**
 * Runs `use` with a temporary folder for {@link buildDesktopAt}, then removes it. Its links go first, one by one: they
 * lead to this checkout's packages, which nothing that deletes a folder may ever follow.
 */
export async function withBuilds(name, use) {
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), name)));
  const unlink = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
      else if (lstatSync(path).isDirectory()) unlink(path);
    }
  };
  try {
    return await use(work);
  } finally {
    unlink(work);
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Unpacks the Desktop sources of `ref` into the new folder `dir`, builds them, and returns their `apps/desktop`. */
export function buildDesktopAt(root, ref, dir) {
  const modules = join(root, 'apps', 'desktop', 'node_modules');
  if (!existsSync(modules)) throw new Error('The Desktop packages are not installed: run npm ci in apps/desktop');
  mkdirSync(dir, { recursive: true });
  git(root, 'archive', '-o', join(dir, 'sources.tar'), ref, 'apps/desktop', 'packages', 'CHANGELOG.md', 'package.json');
  // A relative name: a tar of Git for Windows takes `C:` for a computer's name.
  run('tar', ['-xf', 'sources.tar'], dir);
  rmSync(join(dir, 'sources.tar'));
  const scope = '@openartifactsai';
  mkdirSync(join(dir, 'node_modules', scope), { recursive: true });
  for (const entry of readdirSync(join(root, 'node_modules'), { withFileTypes: true }))
    if (entry.name !== scope && (entry.isDirectory() || entry.isSymbolicLink())) linkFolder(join(root, 'node_modules', entry.name), join(dir, 'node_modules', entry.name));
  for (const name of readdirSync(join(dir, 'packages'))) {
    const file = join(dir, 'packages', name, 'package.json');
    const pkg = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (pkg.name?.startsWith(`${scope}/`)) linkFolder(join(dir, 'packages', name), join(dir, 'node_modules', pkg.name));
  }
  const app = join(dir, 'apps', 'desktop');
  linkFolder(modules, join(app, 'node_modules'));
  try {
    run(process.execPath, ['build.ts'], app);
  } catch (error) {
    throw new Error(`The Desktop code of ${ref} does not build with the packages installed here:\n${error.stderr || error.message}`);
  }
  return app;
}

/**
 * What the builds keep of the names Open Artifact had before it was renamed Open Artifacts (0.22 and earlier), and why.
 *
 * Runtime folders. The harness-kit and daemon of 0.22 still run inside the adapters and plugins people installed
 * then. They pick a runtime to start from `<home>/runtime/<version>/` and the folders adapters registered, copy a
 * registered one into the shared folder, and install updates from npm, all by the old names. So every runtime folder
 * built here (the skill folder and everything made from it: `@openartifactsai/cli`, the plugins, the single executable,
 * Desktop's runtime; and the DSH plugin folder) also carries:
 *
 *   scripts/open-artifact.mjs   the old entry: a shim that runs scripts/open-artifacts.mjs (tracked in the skill)
 *   vendor/open-artifact.mjs    the old daemon bundle's name, which the 0.22 daemon looks for before it copies a
 *                               registered runtime; a shim that runs vendor/open-artifacts.mjs (written here)
 *   openArtifact.protocols      in package.json, beside openArtifacts.protocols: the field a 0.22 kit reads
 *
 * npm. `node scripts/build-npm.mjs --legacy` stages the bridge packages: this release's code once more under the old
 * names (0.23.0 only), so that a 0.22 runtime updates onto it (`@open-artifact/cli`) and the plugins installed by the
 * old name get a last update; from there the runtime updates from `@openartifactsai/cli`. `node
 * scripts/publish-npm.mjs --deprecate-legacy` then marks the old names deprecated, pointing at the new ones.
 *
 * The names themselves are the harness-kit's (`LEGACY_RUNTIME` in packages/harness-kit/src/runtimes.ts); the npm names
 * of the plugins and libraries are here. Remove all of it when no supported adapter carries a 0.22 harness-kit.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { LEGACY_RUNTIME } from '../packages/harness-kit/src/runtimes.ts';

export { LEGACY_RUNTIME };

/** A path of `LEGACY_RUNTIME` as a package path (`/` on every system). */
const posix = (path) => path.split(sep).join('/');

/** The old entry and bundle, relative to a runtime folder: a 0.22 kit or daemon looks for both. */
export const LEGACY_RUNTIME_FILES = [posix(LEGACY_RUNTIME.entry), posix(LEGACY_RUNTIME.bundle)];

/**
 * The old npm names of what build-npm stages as bridges, by the folder under dist/npm/ that holds the new package.
 * The libraries (`@open-artifact/<library>`, {@link LEGACY_SCOPE}) get no bridge: only deprecated.
 */
export const LEGACY_PACKAGES = Object.freeze({
  cli: LEGACY_RUNTIME.packageName,
  'dsh-open-artifacts': 'dsh-open-artifact',
  'pi-open-artifacts': 'pi-open-artifact',
  'omp-open-artifacts': 'omp-open-artifact',
});

/** The bridge release: the one version published under the old names, the first under the new ones. */
export const BRIDGE_VERSION = '0.23.0';

/** The instance id the 0.22 DSH plugin's cordis.patch.yml inserted, which the bridge keeps so it updates in place. */
export const LEGACY_DSH_INSTANCE = 'open-artifact';

/** The npm scope the libraries had: `@open-artifact/<library>` became `@openartifactsai/<library>`. */
export const LEGACY_SCOPE = LEGACY_RUNTIME.packageName.split('/')[0];

/** The scope of the new names. */
export const SCOPE = '@openartifactsai';

/** The old command, which only the bridge `@open-artifact/cli` installs (pointing at the old entry). */
export const LEGACY_BIN = Object.freeze({ [LEGACY_RUNTIME.command]: posix(LEGACY_RUNTIME.entry) });

/** The package.json field a 0.22 kit and daemon read the Harness API range from, to write beside `openArtifacts`. */
export const legacyPackageField = (protocols) => ({ [LEGACY_RUNTIME.packageField]: { protocols } });

const BUNDLE_SHIM = `// The daemon bundle's name before Open Artifact was renamed Open Artifacts (0.22 and earlier). The 0.22 daemon copies a
// runtime an adapter registered into its shared folder only when this file is there; it runs open-artifacts.mjs beside
// it. Written by scripts/legacy-runtime.mjs; do not edit.
import { fileURLToPath } from 'node:url';

const bundle = new URL('./open-artifacts.mjs', import.meta.url);
process.argv[1] = fileURLToPath(bundle);
await import(bundle.href);
`;

/** Writes `vendor/open-artifact.mjs` beside `vendor/open-artifacts.mjs`; nothing when the bundle is not there. */
export function writeLegacyBundle(vendor) {
  if (!existsSync(join(vendor, 'open-artifacts.mjs'))) return false;
  writeFileSync(join(vendor, 'open-artifact.mjs'), BUNDLE_SHIM);
  return true;
}

// ---------------------------------------------------------------- the bridge packages (build-npm --legacy)

/** How someone moves from the old package to the new one, per bridge folder (English and Chinese). */
function moveSteps(folder, oldName, newName) {
  switch (folder) {
    case 'cli':
      return {
        en: `Installed with \`npm install -g ${oldName}\`, it still gives you the \`${LEGACY_RUNTIME.command}\` command.
To move: \`npm uninstall -g ${oldName} && npm install -g ${newName}\`; the command is \`open-artifacts\`.
A runtime that installed this version updates from \`${newName}\` from now on, by itself.`,
        zh: `用 \`npm install -g ${oldName}\` 装的，\`${LEGACY_RUNTIME.command}\` 命令照样能用。
换装：\`npm uninstall -g ${oldName} && npm install -g ${newName}\`，命令改叫 \`open-artifacts\`。
装上这一版的运行时以后会自己从 \`${newName}\` 更新。`,
      };
    case 'dsh-open-artifacts':
      return {
        en: `To move, remove \`${oldName}\` in DeepSeek Harness's Plugins page, then add \`${newName}\`. Keep only one of the two.`,
        zh: `换装：在 DeepSeek Harness 的插件页移除 \`${oldName}\`，再添加 \`${newName}\`。两个只留一个。`,
      };
    case 'pi-open-artifacts':
      return {
        en: `To move: \`pi remove npm:${oldName}\`, then \`pi install npm:${newName}\`. Keep only one of the two.`,
        zh: `换装：先 \`pi remove npm:${oldName}\`，再 \`pi install npm:${newName}\`。两个只留一个。`,
      };
    case 'omp-open-artifacts':
      return {
        en: `To move: \`omp plugin uninstall ${oldName}\`, then \`omp plugin install npm:${newName}\`. Keep only one of the two.`,
        zh: `换装：先 \`omp plugin uninstall ${oldName}\`，再 \`omp plugin install npm:${newName}\`。两个只留一个。`,
      };
    default:
      throw new Error(`no bridge for ${folder}`);
  }
}

/** The README of a bridge package: where it moved, and how to move. */
export function movedReadme({ folder, oldName, pkg, repository, lang = 'en' }) {
  const steps = moveSteps(folder, oldName, pkg.name);
  const link = `[\`${pkg.name}\`](https://www.npmjs.com/package/${pkg.name})`;
  if (lang === 'zh') {
    return `# ${oldName}

这个包已改名为 ${link}：Open Artifact 现在叫 [Open Artifacts](${repository})。${oldName}@${pkg.version}
是这个名字下的最后一版，代码和 \`${pkg.name}@${pkg.version}\` 相同；再发这一次，是为了让按旧名字装的东西继续能用，
并能更新到这一版。之后不会再用这个名字发布。

${steps.zh}
`;
  }
  return `# ${oldName}

This package moved to ${link}: Open Artifact is now [Open Artifacts](${repository}). ${oldName}@${pkg.version} is
the last release under this name. It is the same code as \`${pkg.name}@${pkg.version}\`, published once more so that
what was installed by this name keeps working and updates onto it; nothing is published under this name after it.

${steps.en}
`;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces what `pattern` matches in a staged file; throws when it matches nothing (the build changed under this). */
function replaceIn(file, pattern, to) {
  const text = readFileSync(file, 'utf8');
  if (!pattern.test(text)) throw new Error(`${file} has no ${pattern}`);
  writeFileSync(file, text.replace(pattern, to));
}

/**
 * Turns a package staged in `dir` (its package.json is `published`) into its bridge: the old name, a description and
 * a README that say where it moved; for the CLI only the old command (`open-artifact`, at the old entry), so the new
 * package's `open-artifacts` and this one can both be installed globally; for DSH, which knows a plugin by its package
 * name, the client bundle's loader id and the instance cordis.patch.yml inserts as the 0.22 plugin had them, so it
 * updates in place. Returns the bridge's package.json.
 */
export function toBridge(dir, folder, published, { repository }) {
  const oldName = LEGACY_PACKAGES[folder];
  if (!oldName) throw new Error(`no bridge for ${folder}`);
  const files = published.files.includes('README.md') ? published.files : [...published.files, 'README.md'];
  const bridge = {
    ...published,
    name: oldName,
    description: `Moved to ${published.name}. ${published.description}`,
    files,
    ...(folder === 'cli' ? { bin: LEGACY_BIN } : {}),
  };
  if (folder === 'dsh-open-artifacts') {
    replaceIn(join(dir, 'lib', 'client.js'), new RegExp(`(\\bid: )${escape(JSON.stringify(published.name))},`), `$1${JSON.stringify(oldName)},`);
    replaceIn(join(dir, 'cordis.patch.yml'), new RegExp(`^(\\s*name: )${escape(published.name)}\\s*$`, 'm'), `$1${oldName}`);
    replaceIn(join(dir, 'cordis.patch.yml'), /^(\s*- id: )\S+\s*$/m, `$1${LEGACY_DSH_INSTANCE}`);
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(bridge, null, 2)}\n`);
  writeFileSync(join(dir, 'README.md'), movedReadme({ folder, oldName, pkg: published, repository }));
  if (published.files.includes('README.zh-CN.md')) writeFileSync(join(dir, 'README.zh-CN.md'), movedReadme({ folder, oldName, pkg: published, repository, lang: 'zh' }));
  return bridge;
}

// ---------------------------------------------------------------- deprecation (publish-npm --deprecate-legacy)

/**
 * What `npm deprecate` marks, for the new package names build-npm stages: each old name, with the versions and a
 * message naming the new package.
 *
 * Every version of the old libraries and plugin packages. The old CLI only below the bridge (`<0.23.0`): a 0.22
 * daemon never installs a deprecated version as an update, so the bridge stays undeprecated for as long as 0.22
 * runtimes are out there, the one way they reach the renamed package.
 */
export function deprecations(names) {
  const plugins = new Map(Object.entries(LEGACY_PACKAGES).map(([folder, old]) => [folder === 'cli' ? `${SCOPE}/cli` : folder, old]));
  const out = [];
  for (const name of names) {
    const old = plugins.get(name) ?? (name.startsWith(`${SCOPE}/`) ? `${LEGACY_SCOPE}/${name.slice(SCOPE.length + 1)}` : null);
    if (!old) continue;
    const cli = name === `${SCOPE}/cli`;
    out.push({
      name: old,
      range: cli ? `<${BRIDGE_VERSION}` : '*',
      message: `Open Artifact is now Open Artifacts: use ${name}${cli ? ' (the open-artifacts command)' : ''} instead.`,
    });
  }
  return out;
}

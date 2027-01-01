#!/usr/bin/env node
/**
 * Makes the deltas from the last releases of `@openartifactsai/cli` to the one staged in dist/npm/cli/
 * (scripts/build-npm.mjs), in dist/npm-deltas/<from>/, and writes their sizes into its package.json. A runtime update
 * downloads one of them, about 1 MB, instead of the whole package (packages/daemon/src/runtime-delta.ts). The package is
 * `@openartifactsai/cli-delta`, one version per pair: `<to>-from.<from>`.
 *
 *   node scripts/build-deltas.mjs                from the last 5 releases on npm (stable, not deprecated)
 *   node scripts/build-deltas.mjs --published    the one delta between the two newest releases on npm, in
 *                                                dist/npm-deltas-claim/: what publish-npm.mjs --claim publishes first
 *   node scripts/build-deltas.mjs … --npm <dir>  the packages are staged in <dir>, the deltas beside it (the tests)
 *
 * The old releases are downloaded from the registry and checked against its sha512. Nothing is installed from it, and
 * nothing downloaded runs.
 *
 * **The order.** The package names the sizes of its deltas, each delta holds the package's package.json whole, and the
 * content digest counts that file: three things that wait for each other. Two facts undo it. The digest counts
 * package.json without the digest itself, and a size is only shown, so it need not be exact. So each delta is made
 * once with the package.json that is staged, to know its size; the sizes are written into package.json, then the
 * digest over all of it; and the deltas are made again with that package.json, which is the only file packed again.
 * Each ends a few hundred bytes off the size it is listed with. What nobody may change after that is dist/npm/cli/.
 *
 * A delta that does not turn the old release into the staged one, tried here with the daemon's own code, is left out
 * with a warning, and so is one from a release that cannot be downloaded. While npm does not have the package of the
 * deltas (a maintainer claims it once: publish-npm.mjs --claim), none are made or listed. When anything else fails,
 * package.json is put back and the script exits 1: a release goes out without deltas, and updates to it download the
 * whole package.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DELTA_PACKAGE, DELTA_TAG, deltaVersion } from '../packages/daemon/src/runtime-content.ts';
import { contentOf, makeDelta, packer, proveDelta, treeOf } from '../packages/daemon/src/runtime-delta-build.ts';
import { RUNTIME_PACKAGE, fetchPackument, get, npmRegistryUrl, readBody, readTarball, verifyIntegrity } from '../packages/daemon/src/runtime-download.ts';
import { compareVersions, isVersion } from './bump-version.mjs';
import { describePackage, stagedPackage } from './cli-metadata.mjs';
import { REPOSITORY, common, copyLegal, npmPack } from './npm-package.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** How many releases a delta is made from: about a month of them. Who has an older one downloads the whole package. */
const RELEASES = 5;
/** Downloads, and files being packed, at a time. Each of those holds tens of MB. */
const AT_ONCE = 4;

const log = (line) => console.log(`npm deltas: ${line}`);
const warn = (line) => console.log(process.env.GITHUB_ACTIONS ? `::warning::npm deltas: ${line}` : `npm deltas: ${line}`);
const megabytes = (bytes) => `${(bytes / 1_000_000).toFixed(2)} MB`;

/** The releases in a packument, newest first: stable, and not withdrawn by their maintainers. */
export function releasesOf(packument) {
  return Object.values(packument.versions ?? {})
    .filter(({ version, deprecated }) => isVersion(version) && !version.includes('-') && !deprecated)
    .map(({ version }) => version)
    .sort((a, b) => compareVersions(b, a));
}

/** `work` for each item, {@link AT_ONCE} at a time; the answers in the items' order. */
async function each(items, work) {
  const answers = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      answers[at] = await work(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
  return answers;
}

/**
 * Whether npm has the package of the deltas. It has none until a maintainer claims it, and nothing can be published to
 * it before (publish-npm.mjs). Only a 404 says so: any other trouble with the registry is thrown, as everywhere here.
 */
async function claimed(registry) {
  try {
    await fetchPackument(registry, DELTA_PACKAGE);
    return true;
  } catch (error) {
    if (error.code === 'not_found') return false;
    throw error;
  }
}

/**
 * The files of a published release, its tarball checked against the registry's sha512. A download that breaks off is
 * tried once more: a release is built once, and everyone who updates without its delta downloads 40 MB for it.
 */
async function publishedPackage(manifest) {
  const download = async () => readBody(await get(manifest.dist.tarball, 'application/octet-stream', 300_000), 256 << 20, `${RUNTIME_PACKAGE}@${manifest.version}`);
  const tarball = await download().catch((error) => {
    if (error.code !== 'download_failed') throw error;
    return download();
  });
  verifyIntegrity(tarball, manifest.dist.integrity);
  return { tree: treeOf(readTarball(tarball)), size: tarball.length };
}

/** Stages the npm package of a delta in `dir`. */
function stageDelta(dir, { manifest, bin }) {
  const { from, to } = manifest;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'delta.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'delta.bin'), bin);
  const shared = common({}, 'packages/daemon');
  const pkg = {
    name: DELTA_PACKAGE,
    version: deltaVersion(to, from),
    description: `What changed in ${RUNTIME_PACKAGE} from ${from} to ${to}. Open Artifacts downloads it to update itself; there is nothing in it to install or run.`,
    files: ['delta.json', 'delta.bin', 'README.md', 'LICENSE', 'NOTICE'],
    ...shared,
    // Also when someone publishes the folder by hand: `latest` would make a pre-release of it the newest.
    publishConfig: { ...shared.publishConfig, tag: DELTA_TAG },
  };
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(
    join(dir, 'README.md'),
    `# ${DELTA_PACKAGE}

What changed in [\`${RUNTIME_PACKAGE}\`](https://www.npmjs.com/package/${RUNTIME_PACKAGE}) between two releases, one version
of this package per pair: this one turns ${from} into ${to}. [Open Artifacts](${REPOSITORY}) downloads it to update itself
without downloading the whole package again. There is nothing in it to install or run: install \`${RUNTIME_PACKAGE}\`.

\`delta.json\` lists every file of ${to} with its sha256, and \`delta.bin\` holds what ${from} does not have, as zstd frames.
The result has to have the content digest that ${RUNTIME_PACKAGE}@${to} names in its own package.json, or it is not used.
`,
  );
  copyLegal(dir);
}

/** Makes, proves and stages the delta from each base; its tarball's size by version. One that fails is left out. */
async function stageDeltas(dir, { to, tree, bases, most, pack }) {
  const content = contentOf(tree);
  const sizes = await each(bases, async ({ version: from, tree: base }) => {
    try {
      const delta = await makeDelta({ from, to, base, target: tree }, pack);
      await proveDelta(delta, base, content);
      stageDelta(join(dir, from), delta);
      const size = npmPack(join(dir, from)).length;
      if (size < most) return size;
      warn(`none from ${from}: it would be ${megabytes(size)}, no gain over the whole package`);
    } catch (error) {
      warn(`none from ${from}: ${error.message}`);
    }
    rmSync(join(dir, from), { recursive: true, force: true });
    return 0;
  });
  return Object.fromEntries(bases.map(({ version }, at) => [version, sizes[at]]).filter(([, size]) => size));
}

/**
 * The deltas to the package staged in `<npmDir>/cli`, in `<npmDir>-deltas/<from>/`, listed in its package.json. Returns
 * the sizes they are listed with, by the version they are from.
 *
 * When npm has the staged version already (a release's build that runs again), its package.json is settled and its bytes
 * are npm's, not this build's: then the deltas it lists are made, to the package npm has.
 */
export async function buildDeltas(npmDir, { registry, releases = RELEASES } = {}) {
  const started = Date.now();
  const cli = join(npmDir, 'cli');
  const out = `${npmDir}-deltas`;
  const draft = `${npmDir}-deltas-draft`;
  const file = join(cli, 'package.json');
  const before = readFileSync(file);
  const { version: to, openArtifacts } = JSON.parse(before);
  if (openArtifacts.deltas) throw new Error(`${file} lists its deltas already; run node scripts/build-npm.mjs again first`);
  rmSync(out, { recursive: true, force: true });
  if (to.includes('-')) {
    log(`${to} is a pre-release; updates go from release to release`);
    return {};
  }
  // A delta that is listed is what people are told they download, so one that will not be published is not listed.
  if (!(await claimed(registry))) {
    warn(`${DELTA_PACKAGE} is not on npm yet, so none are made and updates to ${to} download the whole package; claim it once with node scripts/publish-npm.mjs --claim`);
    return {};
  }
  const packument = await fetchPackument(registry);
  const published = packument.versions?.[to];
  const listed = published?.openArtifacts?.deltas ?? {};
  const from = releasesOf(packument)
    .filter((version) => (published ? version in listed : compareVersions(version, to) < 0))
    .slice(0, releases);
  if (!from.length) {
    log(published ? `npm has ${to}, which lists none` : `npm has no release before ${to}`);
    return {};
  }
  try {
    // Before npm packs the staged one: that holds this process up for seconds, in which the registry closes the
    // connection it answered on, and the next request would still go there.
    const found = await each(from, async (version) => {
      try {
        return { version, ...(await publishedPackage(packument.versions[version])) };
      } catch (error) {
        warn(`none from ${version}: ${error.message}`);
        return null;
      }
    });
    const bases = found.filter(Boolean);
    const target = published ? await publishedPackage(published) : stagedPackage(cli);
    const pack = packer(AT_ONCE);
    const options = { to, tree: target.tree, bases, most: target.size / 2, pack };
    let sizes = listed;
    if (!published) {
      sizes = await stageDeltas(draft, options);
      options.bases = bases.filter(({ version }) => sizes[version]);
      describePackage(cli, target.tree, { deltas: sizes });
    }
    rmSync(draft, { recursive: true, force: true });
    const made = Object.keys(await stageDeltas(draft, options));
    if (!published) {
      // What is listed has to be there, and what npm packs of the folder has to be what the deltas make.
      const missing = Object.keys(sizes).filter((version) => !made.includes(version));
      if (missing.length) throw new Error(`the delta from ${missing.join(', ')} was made once and not again`);
      const says = JSON.parse(readFileSync(file, 'utf8')).openArtifacts.content;
      if (contentOf(stagedPackage(cli).tree) !== says) throw new Error(`${RUNTIME_PACKAGE} as npm packs it is not what its package.json says`);
    }
    if (existsSync(draft)) renameSync(draft, out);
    for (const version of made) log(`${deltaVersion(to, version)}  ${megabytes(sizes[version])} (the whole package: ${megabytes(target.size)})`);
    log(`${made.length} in ${Math.round((Date.now() - started) / 1000)} s`);
    return Object.fromEntries(made.map((version) => [version, sizes[version]]));
  } catch (error) {
    writeFileSync(file, before);
    throw error;
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

/**
 * The delta between the two newest releases on npm, in `dir`: a true version of the package to publish first, when npm
 * has none yet. No runtime looks for it unless that release lists it.
 */
export async function buildPublishedDelta(dir, { registry } = {}) {
  const packument = await fetchPackument(registry);
  const [to, from] = releasesOf(packument);
  if (!from) throw new Error('npm has no two releases to make a delta between');
  const [target, base] = await each([to, from], (version) => publishedPackage(packument.versions[version]));
  const delta = await makeDelta({ from, to, base: base.tree, target: target.tree }, packer(AT_ONCE));
  stageDelta(dir, delta);
  log(`${deltaVersion(to, from)} in ${relative(ROOT, dir)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--npm');
  const npmDir = at > 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : join(ROOT, 'dist', 'npm');
  const registry = npmRegistryUrl();
  try {
    if (process.argv.includes('--published')) await buildPublishedDelta(`${npmDir}-deltas-claim`, { registry });
    else if (!existsSync(join(npmDir, 'cli', 'package.json'))) throw new Error(`${join(npmDir, 'cli')} is not staged; run node scripts/build-npm.mjs first`);
    else await buildDeltas(npmDir, { registry });
  } catch (error) {
    console.error(`npm deltas: ${error.message}`);
    process.exit(1);
  }
}

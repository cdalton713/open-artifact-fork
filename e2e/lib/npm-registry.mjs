// This build's `@openartifactsai/cli` on a fake npm registry on 127.0.0.1, for the plugins whose runtime comes from npm:
// Doubao Work's launcher downloads it, and Grok Bot's skill runs it with npx. No test reaches the real registry.
//
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readTarball } from '../../packages/daemon/src/runtime-download.ts';
import { repoRoot } from './target.mjs';

const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');

/** A TCP port nobody listens on now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** This build's `@openartifactsai/cli`, packed by npm from the built skill in `work` (as scripts/build-npm.mjs stages it). */
export function packRuntime(work) {
  const staged = path.join(work, 'cli');
  fs.cpSync(SKILL, staged, { recursive: true });
  const { protocols, version } = JSON.parse(fs.readFileSync(path.join(SKILL, 'vendor', 'runtime.json'), 'utf8'));
  const pkg = {
    name: '@openartifactsai/cli',
    version,
    type: 'module',
    bin: { 'open-artifacts': 'scripts/open-artifacts.mjs' },
    files: ['scripts', 'vendor', 'reference', 'SKILL.md'],
    engines: { node: '>=22.18' },
    openArtifacts: { protocols },
  };
  fs.writeFileSync(path.join(staged, 'package.json'), JSON.stringify(pkg, null, 2));
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packed = spawnSync(npm, ['pack', staged, '--pack-destination', work, '--json', '--silent'], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 << 20 });
  assert.equal(packed.status, 0, packed.stderr);
  const data = fs.readFileSync(path.join(work, path.basename(JSON.parse(packed.stdout)[0].filename)));
  return { pkg, data, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}` };
}

/** A fake npm registry with one version of `@openartifactsai/cli` ({@link packRuntime}'s); records the paths asked for. */
export async function startRegistry(runtime) {
  const { version } = runtime.pkg;
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/@openartifactsai%2fcli') {
      const packument = { name: runtime.pkg.name, 'dist-tags': { latest: version }, versions: { [version]: { ...runtime.pkg, dist: { tarball: `${base}/tarballs/cli.tgz`, integrity: runtime.integrity } } } };
      // gzip-encoded with the encoded size as content-length, as registry.npmmirror.com (Doubao's npm registry) sends it.
      const body = gzipSync(JSON.stringify(packument));
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(body.length) });
      return res.end(body);
    }
    if (req.url === '/tarballs/cli.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(runtime.data.length) });
      return res.end(runtime.data);
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

/**
 * A fake npm registry that takes packages as npm does: `publish(tarball)` serves the version its own package.json names,
 * with every field of it in the metadata, as `GET /<name>`, `GET /<name>/<version>` and its tarball. `asked` lists the
 * requests and `sent` counts the tarball bytes since `forget()`.
 */
export async function startPublishing() {
  const versions = new Map();
  let base = '';
  const registry = {
    url: '',
    asked: [],
    sent: 0,
    publish(data) {
      const pkg = JSON.parse(readTarball(data).find(entry => entry.path === 'package.json').data.toString('utf8'));
      const file = `${pkg.name}@${pkg.version}.tgz`;
      versions.set(`${pkg.name}/${pkg.version}`, { data, file, manifest: { ...pkg, dist: { tarball: `${base}/tarballs/${file}`, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}` } } });
      return pkg;
    },
    unpublish: (name, version) => versions.delete(`${name}/${version}`),
    forget() {
      registry.asked = [];
      registry.sent = 0;
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
  const server = createServer((req, res) => {
    const asked = decodeURIComponent((req.url ?? '').slice(1));
    registry.asked.push(asked);
    const json = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const one = versions.get(asked);
    if (one) return json(one.manifest);
    const all = [...versions.values()].map(({ manifest }) => manifest).filter(({ name }) => name === asked);
    if (all.length) return json({ name: asked, versions: Object.fromEntries(all.map(manifest => [manifest.version, manifest])) });
    const packed = [...versions.values()].find(({ file }) => `tarballs/${file}` === asked);
    if (!packed) return res.writeHead(404).end();
    registry.sent += packed.data.length;
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(packed.data.length) }).end(packed.data);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  registry.url = `${base}/`;
  return registry;
}

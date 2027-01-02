/**
 * Fixtures of the runtime tests: runtime folders, tarballs written by hand (good and malicious), and a fake npm
 * registry on 127.0.0.1 (no test reaches the real network).
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Makes a runtime folder: package.json, the launcher and the vendored daemon; with `types`, one packaged with those only. */
export function makeRuntime(dir: string, version: string, protocols: { min: number; max: number } = { min: 1, max: 1 }, types?: string[]): string {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@openartifactsai/cli', version, openArtifacts: { protocols } }));
  writeFileSync(join(dir, 'scripts', 'open-artifacts.mjs'), `#!/usr/bin/env node\nconsole.log('runtime ${version}');\n`);
  writeFileSync(join(dir, 'vendor', 'open-artifacts.mjs'), `// daemon ${version}\n`);
  if (types) writeFileSync(join(dir, 'vendor', 'runtime.json'), JSON.stringify({ version, protocols, packed: true, types }));
  return dir;
}

/** One entry of a hand-written tarball. */
export interface FakeEntry {
  name: string;
  /** `0` file, `5` folder, `2` symlink, `1` hard link. */
  type?: '0' | '5' | '2' | '1';
  data?: string | Buffer;
  link?: string;
  mode?: number;
}

function header(entry: FakeEntry, size: number): Buffer {
  const block = Buffer.alloc(512);
  const put = (text: string, at: number, length: number): void => void block.write(text.slice(0, length), at, length, 'utf8');
  const octal = (value: number, length: number): string => `${value.toString(8).padStart(length - 1, '0')}\0`;
  put(entry.name, 0, 100);
  put(octal(entry.mode ?? (entry.type === '5' ? 0o755 : 0o644), 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  block.write(entry.type ?? '0', 156, 1, 'latin1');
  if (entry.link) put(entry.link, 157, 100);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return block;
}

/** A gzip of a ustar archive of `entries`. */
export function tarball(entries: FakeEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.type === '0' || !entry.type ? (entry.data ?? '') : '');
    parts.push(header(entry, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

/** The tarball npm would publish of a runtime version. */
export function runtimeTarball(version: string, extra: FakeEntry[] = []): Buffer {
  return tarball([
    { name: 'package/package.json', data: JSON.stringify({ name: '@openartifactsai/cli', version, openArtifacts: { protocols: { min: 1, max: 1 } } }) },
    { name: 'package/scripts/open-artifacts.mjs', data: `console.log('runtime ${version}');\n`, mode: 0o755 },
    { name: 'package/vendor/open-artifacts.mjs', data: `// daemon ${version}\n` },
    ...extra,
  ]);
}

export const sri = (data: Buffer): string => `sha512-${createHash('sha512').update(data).digest('base64')}`;

/** A version the fake registry lists. */
export interface RegistryVersion {
  version: string;
  tarball: Buffer;
  /** The integrity the metadata says (default the tarball's). */
  integrity?: string;
  deprecated?: string;
  protocols?: { min: number; max: number };
  attestations?: boolean;
  /** Cut the download off half way: every time, or the first so many times. */
  interrupt?: boolean | number;
  /** What the version's `package.json` says in `openArtifacts` beside the protocols. */
  says?: Record<string, unknown>;
}

/** One version of another package the fake registry has (a delta, the media providers). */
export interface RegistryPackage {
  name: string;
  version: string;
  tarball: Buffer;
  integrity?: string;
  interrupt?: boolean | number;
  /** What the registry answers when asked for the package, instead of its metadata. */
  status?: number;
}

/**
 * A fake npm registry: `GET /@openartifactsai%2fcli` and `GET /tarballs/<version>.tgz`; for the other packages
 * `GET /<name>`, `GET /<name>/<version>` and `GET /tarballs/<name>@<version>.tgz`. Counts the requests and the bytes
 * of the tarballs.
 */
export interface FakeRegistry {
  url: string;
  versions: Map<string, RegistryVersion>;
  others: RegistryPackage[];
  /** Requests by path, in order. */
  requests: Array<{ path: string; headers: Record<string, string | string[] | undefined> }>;
  /** The tarball bytes sent. */
  sent: number;
  /** Called before the second half of a tarball is sent, which waits for it. */
  halfway?: (path: string) => Promise<unknown>;
  close(): Promise<void>;
}

export async function startRegistry(versions: RegistryVersion[], others: RegistryPackage[] = []): Promise<FakeRegistry> {
  const map = new Map(versions.map((v) => [v.version, v]));
  const requests: FakeRegistry['requests'] = [];
  let url = '';
  const server: Server = createServer((req, res) => {
    requests.push({ path: req.url ?? '', headers: req.headers });
    if (req.url === '/@openartifactsai%2fcli') {
      const packument = {
        name: '@openartifactsai/cli',
        'dist-tags': { latest: [...map.keys()].pop() },
        versions: Object.fromEntries(
          [...map.values()].map((v) => [
            v.version,
            {
              name: '@openartifactsai/cli',
              version: v.version,
              ...(v.deprecated ? { deprecated: v.deprecated } : {}),
              engines: { node: '>=22.18' },
              openArtifacts: { protocols: v.protocols ?? { min: 1, max: 1 }, ...v.says },
              dist: {
                tarball: `${url}/tarballs/${v.version}.tgz`,
                integrity: v.integrity ?? sri(v.tarball),
                ...(v.attestations ? { attestations: { url: `${url}/attestations/${v.version}`, provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } : {}),
              },
            },
          ]),
        ),
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(packument));
    }
    const json = (value: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const described = (p: RegistryPackage): object => ({ name: p.name, version: p.version, dist: { tarball: `${url}/tarballs/${p.name}@${p.version}.tgz`, integrity: p.integrity ?? sri(p.tarball) } });
    const path = decodeURIComponent((req.url ?? '').slice(1));
    const all = others.filter((p) => p.name === path);
    const refused = all.find((p) => p.status);
    if (refused) {
      res.writeHead(refused.status!);
      return res.end();
    }
    if (all.length) return json({ name: path, versions: Object.fromEntries(all.map((p) => [p.version, described(p)])) });
    const one = others.find((p) => `${p.name}/${p.version}` === path);
    if (one) return json(described(one));
    const file = /^tarballs\/(.+)\.tgz$/.exec(path)?.[1];
    const found = file ? (map.get(file) ?? others.find((p) => `${p.name}@${p.version}` === file)) : undefined;
    if (!found) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(found.tarball.length) });
    const half = Math.floor(found.tarball.length / 2);
    if (found.interrupt) {
      if (typeof found.interrupt === 'number') found.interrupt--;
      registry.sent += half;
      res.write(found.tarball.subarray(0, half));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    registry.sent += found.tarball.length;
    if (!registry.halfway) return res.end(found.tarball);
    res.write(found.tarball.subarray(0, half));
    void registry.halfway(path).then(() => res.end(found.tarball.subarray(half)));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const registry: FakeRegistry = {
    url,
    versions: map,
    others,
    requests,
    sent: 0,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections?.();
        server.close(() => done());
      }),
  };
  return registry;
}

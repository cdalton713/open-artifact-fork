/**
 * The daemon's release notes (`src/changelog.ts`): carried `CHANGELOG.md` discovery, `OPEN_ARTIFACTS_RELEASE_NOTES`
 * sources, and `daemonChangelog` with and without an offered runtime update.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { daemonChangelog, defaultChangelogFile, releaseNotesSources } from '../src/changelog.ts';

const CHANGELOG = `# Changelog

## [0.9.1] - 2026-11-19

Smaller installs.

### Changed

- Shared type server.

## [0.9.0] - 2026-11-18

Initial unified release.

### Added

- Sheets.
`;

const AHEAD = `## [0.9.3] - 2026-11-21\n\nThree.\n\n### Fixed\n\n- c\n\n## [0.9.2] - 2026-11-20\n\nTwo.\n\n### Added\n\n- b\n\n${CHANGELOG.slice(CHANGELOG.indexOf('## [0.9.1]'))}`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oa-daemon-changelog-'));
  dirs.push(dir);
  return dir;
}

describe('daemonChangelog', () => {
  it('answers the running version and carried releases up to it without touching the network', async () => {
    const dir = makeTemp();
    const file = join(dir, 'CHANGELOG.md');
    writeFileSync(file, CHANGELOG);
    const read = daemonChangelog({
      version: '0.9.0',
      file,
      sources: releaseNotesSources(undefined),
      fetcher: async () => assert.fail('unexpected network fetch without upcoming'),
    });
    const answer = await read(false);
    assert.equal(answer.version, '0.9.0');
    assert.deepEqual(
      answer.releases.map((r) => r.version),
      ['0.9.0'],
    );
    assert.deepEqual(answer.upcoming, []);
  });

  it('still returns the running version when CHANGELOG.md is absent', async () => {
    const read = daemonChangelog({ version: '0.9.1', file: null, sources: null });
    assert.deepEqual(await read(false), { version: '0.9.1', releases: [], upcoming: [] });
  });

  it('fetches upcoming notes for an offered newer runtime and caches them', async () => {
    const dir = makeTemp();
    const file = join(dir, 'CHANGELOG.md');
    writeFileSync(file, CHANGELOG);
    const asked: string[] = [];
    const read = daemonChangelog({
      version: '0.9.1',
      file,
      available: () => ({ version: '0.9.3', registry: 'https://registry.npmjs.org/' }),
      sources: releaseNotesSources(undefined),
      fetcher: async (url) => {
        asked.push(url);
        if (url.includes('jsdelivr')) return new Response(CHANGELOG);
        if (url.includes('githubusercontent')) return new Response(AHEAD);
        return new Response('', { status: 404 });
      },
    });
    const answer = await read(true);
    assert.deepEqual(
      answer.upcoming.map((r) => r.version),
      ['0.9.3', '0.9.2'],
    );
    assert.equal(asked.length, 2);
    await read(true);
    assert.equal(asked.length, 2);
  });

  it('OPEN_ARTIFACTS_RELEASE_NOTES supports off, custom {version} URL, and npmmirror first when configured', () => {
    assert.equal(releaseNotesSources('off'), null);
    const custom = releaseNotesSources('http://127.0.0.1:9/{version}/CHANGELOG.md');
    assert.ok(custom);
    assert.deepEqual(custom('1.2.3'), ['http://127.0.0.1:9/1.2.3/CHANGELOG.md']);
    const mirror = releaseNotesSources(undefined);
    assert.ok(mirror);
    assert.equal(
      mirror('1.2.3', 'https://registry.npmmirror.com/')[0],
      'https://registry.npmmirror.com/@openartifactsai/cli/1.2.3/files/vendor/CHANGELOG.md',
    );
  });

  it('defaultChangelogFile locates CHANGELOG.md beside vendor/open-artifacts.mjs or at repo root', () => {
    const dir = makeTemp();
    const vendor = join(dir, 'vendor');
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, 'CHANGELOG.md'), CHANGELOG);
    assert.equal(defaultChangelogFile(vendor), join(vendor, 'CHANGELOG.md'));
    assert.ok(defaultChangelogFile()?.endsWith('CHANGELOG.md'));
  });
});

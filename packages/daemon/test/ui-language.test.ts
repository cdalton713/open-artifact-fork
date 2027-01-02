/**
 * The language of Open Artifacts' own pages (`settings.json`'s `language`, `config set language`): the daemon writes it on the pages it serves, so they speak it rather than the browser's. Only the person
 * chooses it.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { DaemonState, SessionRef } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-language-ws-');
const agent: SessionRef = { harness: 'claude-code', session: 'language-test', workspace };
const page = (name: string) => `<!doctype html>\n<html lang="en">\n<head><title>${name}</title></head>\n<body></body>\n</html>\n`;

before(async () => {
  const shellDir = tempDir('open-artifacts-shell-');
  writeFileSync(join(shellDir, 'index.html'), page('shell'));
  const homeDir = tempDir('open-artifacts-home-');
  mkdirSync(join(homeDir, 'library'));
  writeFileSync(join(homeDir, 'library', 'index.html'), page('library'));
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir, browse: () => true });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const request = (path: string, init: RequestInit = {}) =>
  fetch(`${state.url}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}`, ...(init.headers ?? {}) } });
const set = (value: unknown, headers: Record<string, string> = {}) =>
  request('/api/open-artifacts.config.set', { method: 'POST', body: JSON.stringify({ key: 'language', value }), headers });
const saved = () => {
  const file = join(TEST_HOME, 'settings.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
};

/** The pages a person opens: the home page at both addresses, and an artifact's. */
async function pages(): Promise<string[]> {
  const made = (await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Board' }, agent)) as { url: string };
  const addresses = ['/', '/_open-artifacts/home/library/', '/_open-artifacts/home/library/index.html', `/a/${made.url.split('/').pop()}`];
  return Promise.all(addresses.map(async (path) => await (await request(path)).text()));
}

test('language: none chosen, the pages are as built', async () => {
  for (const html of await pages()) assert.doesNotMatch(html, /data-ui-language/);
});

test('language: a chosen one is saved and written on every page, until it is removed', async () => {
  for (const language of ['zh-CN', 'pt-BR', 'ko', 'en']) {
    assert.equal((await set(language)).status, 200);
    assert.equal(saved().language, language);
    for (const html of await pages()) assert.ok(html.includes(`<html lang="en" data-ui-language="${language}">`), html);
  }
  assert.equal((await set(null)).status, 200);
  assert.equal(saved().language, undefined);
  for (const html of await pages()) assert.doesNotMatch(html, /data-ui-language/);
});

test('language: only a language the pages have, only the person, and not from another site', async () => {
  assert.equal((await set('fr')).status, 400);
  assert.equal((await set('zh-CN', { 'x-open-artifacts-agent': '1' })).status, 403);
  assert.equal((await set('zh-CN', { origin: 'https://example.com' })).status, 403);
  assert.equal(saved().language, undefined);
});

test('language: a hand-written value nothing knows is ignored, never written into a page', async () => {
  writeFileSync(join(TEST_HOME, 'settings.json'), JSON.stringify({ language: '"><script>' }));
  for (const html of await pages()) assert.doesNotMatch(html, /data-ui-language|<script>/);
  writeFileSync(join(TEST_HOME, 'settings.json'), '{}');
});

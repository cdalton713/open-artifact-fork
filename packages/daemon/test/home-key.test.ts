/**
 * The names a page and an app's view keep over a restart of the daemon: nobody can work them out without the home's
 * key, which is made once and kept for the person only.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PAGE_NAME } from '@openartifactsai/protocol';
import { TypeServers } from '../src/servers.ts';
import { readTypeFolder } from '../src/types.ts';
import { tempDir } from './helpers.ts';

const MODULE = pathToFileURL(fileURLToPath(new URL('../src/home-key.ts', import.meta.url))).href;
const run = promisify(execFile);

/** The names a new process of that home gives. */
async function names(home: string): Promise<{ page: string; other: string; view: string; own: boolean; wrong: boolean[] }> {
  const code = `
    const { lastingName, isLastingName } = await import(${JSON.stringify(MODULE)});
    const page = lastingName('page', ['1.0.0', 'docs', 'art_1']);
    console.log(JSON.stringify({ page, other: lastingName('page', ['1.0.1', 'docs', 'art_1']), view: lastingName('view', ['1.0.0', 'docs', 'art_1']),
      own: isLastingName(page, 'page', ['1.0.0', 'docs', 'art_1']),
      wrong: [isLastingName(page, 'view', ['1.0.0', 'docs', 'art_1']), isLastingName(page.slice(1), 'page', ['1.0.0', 'docs', 'art_1']), isLastingName('', 'page', [])] }));`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACT_HOME: home } });
  return JSON.parse(stdout) as Awaited<ReturnType<typeof names>>;
}

test('a name is the same in the next process of the same home, and different for anything else', async () => {
  const [home, elsewhere] = [tempDir('home-key-'), tempDir('home-key-')];
  const first = await names(home);
  assert.match(first.page, PAGE_NAME);
  assert.equal(new Set([first.page, first.other, first.view]).size, 3);
  assert.equal(first.own, true);
  assert.deepEqual(first.wrong, [false, false, false]);
  const [again, another] = await Promise.all([names(home), names(elsewhere)]);
  assert.deepEqual(again, first);
  assert.notEqual(another.page, first.page);

  const file = join(home, 'home-key.json');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(file, 'utf8').includes(first.page), 'a name is written down nowhere');

  // A file that says nothing usable gets a new key: names change, as they did at each start before there was one.
  writeFileSync(file, '{"key":"short"}');
  const fresh = await names(home);
  assert.notEqual(fresh.page, first.page);
  assert.deepEqual(await names(home), fresh);
});

/** A type server that answers with the name it was asked to serve the page under. */
const SERVER = `import { createServer } from 'node:http';
const server = createServer(async (req, res) => {
  let text = '';
  for await (const part of req) text += part;
  if (req.url !== '/__open-artifacts/open') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: '/' + JSON.parse(text).page + '/' }));
});
server.listen(Number(process.env.OPEN_ARTIFACTS_PORT) || 0, '127.0.0.1', () => {
  console.log(JSON.stringify({ openArtifacts: 'ready', url: 'http://127.0.0.1:' + server.address().port + '/' }));
});
process.once('SIGTERM', () => { server.close(); process.exit(0); });
`;

test('a page is asked for under the same name after the daemon started again, and under another by another version', async () => {
  const dir = join(tempDir('open-artifacts-types-'), 'named');
  mkdirSync(dir);
  writeFileSync(join(dir, 'server.mjs'), SERVER);
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: 'Named', description: 'A test type.', entry: { start: { command: 'node', args: ['server.mjs'] }, open: true } }));
  const type = readTypeFolder(dir, { root: dir, scope: 'user', trusted: true })!;
  /** The names a daemon of that version asks for, for each artifact. */
  const asked = async (version: string, ...records: { id: string; root: string }[]): Promise<string[]> => {
    const servers = new TypeServers({ daemonUrl: () => 'http://127.0.0.1:9', tokenFor: () => 't', version, log: () => undefined });
    try {
      const out: string[] = [];
      for (const record of records) out.push(new URL((await servers.open(type, { ...record, title: 'A' }, { shell: 'http://127.0.0.1:9' })).url).pathname.slice(1, -1));
      return out;
    } finally {
      servers.closeAll();
      await servers.drained();
    }
  };
  const [one, two, moved] = [{ id: 'a1', root: dir }, { id: 'a2', root: dir }, { id: 'a1', root: join(dir, 'moved') }];
  const names = await asked('1.0.0', one, two, moved);
  for (const name of names) assert.match(name, PAGE_NAME);
  assert.equal(new Set(names).size, 3, 'one name for each artifact and folder');
  assert.deepEqual(await asked('1.0.0', one, two, moved), names);
  assert.notEqual((await asked('1.0.1', one))[0], names[0]);
});

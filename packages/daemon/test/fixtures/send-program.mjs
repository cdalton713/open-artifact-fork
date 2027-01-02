#!/usr/bin/env node
/**
 * A program that an artifact can be sent with (docs/integrating/send-program.md), for the tests and as an example: it
 * copies the document into a folder, `config.folder`, and answers where it is. No network.
 *
 * What it does besides is set by its settings, for the tests only:
 *   fixture: "slow"       waits 30 s before it answers (time limits, cancelling)
 *            "pause"      waits `pauseMs` (default 600) before it answers
 *            "echo-key"   fails with the key in its message, its fix and on standard error
 *            "echo-result" answers the key in its result
 *            "refuse"     fails `needs_sign_in`
 *            "odd"        fails with a code of its own
 *            "nothing"    exits 3 without an answer
 *            "bad-describe" describes a field of a type there is not
 *            "slow-describe" waits `pauseMs` before it describes itself
 *   format, update, titleMax: said in its description
 *   dump: "<file>"        writes what it was given to that file, for a test to read (the key itself never)
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const verb = process.argv.at(-1);
const request = JSON.parse(readFileSync(0, 'utf8'));
const { config } = request;
const key = process.env.OPEN_ARTIFACTS_SEND_KEY;
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (config.dump) {
  const files = Object.fromEntries([request.file?.path, ...(request.pictures ?? []).map((p) => p.path), request.fields?.cover].filter(Boolean).map((path) => [path, existsSync(path)]));
  writeFileSync(config.dump, JSON.stringify({ verb, request, files, args: process.argv.slice(2), env: Object.keys(process.env).sort(), hasKey: !!key, cwd: process.cwd() }));
}

if (verb === 'describe') {
  if (config.fixture === 'slow-describe') await wait(Number(config.pauseMs ?? 600));
  say({
    label: config.fixture === 'echo-result' ? `Folder ${key}` : 'A folder',
    ...(config.format ? { format: config.format } : {}),
    ...(config.titleMax ? { titleMax: Number(config.titleMax) } : {}),
    update: config.update ?? 'replace',
    leaves: 'document',
    fields: [
      { name: 'section', label: 'Section', type: config.fixture === 'bad-describe' ? 'colour' : 'text', maxLength: 40 },
      { name: 'digest', label: 'Summary', type: 'textarea', maxLength: 20 },
      { name: 'cover', label: 'Cover', type: 'picture' },
      { name: 'draft', label: 'Leave it as a draft', type: 'switch' },
    ],
  });
  process.exit(0);
}

say({ progress: { step: 'Copying the file', done: 0, total: 1 } });
if (config.fixture === 'slow') await wait(30_000);
if (config.fixture === 'pause') await wait(Number(config.pauseMs ?? 600));
if (config.fixture === 'nothing') {
  console.error('It broke.');
  process.exit(3);
}
if (config.fixture === 'echo-key') {
  console.error(`The key was ${key}`);
  say({ error: { code: 'bad_credentials', message: `The key ${key} was refused.`, fix: `Give another one than ${key}.` } });
  process.exit(0);
}
if (config.fixture === 'refuse') {
  say({ error: { code: 'needs_sign_in', message: 'Sign in first.', fix: 'Run folder login.' } });
  process.exit(0);
}
if (config.fixture === 'odd') {
  say({ error: { code: 'on_fire', message: 'The folder is on fire.' } });
  process.exit(0);
}

const folder = config.folder ?? process.cwd();
mkdirSync(folder, { recursive: true });
const name = request.previous?.id ?? `${Date.now().toString(36)}-${basename(request.file.path)}`;
copyFileSync(request.file.path, join(folder, name));
say({ progress: { step: 'Copying the file', done: 1, total: 1 } });
say({
  result: {
    id: name,
    url: config.fixture === 'echo-result' ? `https://folder.example/${name}?k=${key}` : `https://folder.example/${name}`,
    state: request.previous ? 'updated' : 'created',
    ...(request.pictures ? { notes: [{ code: 'dropped', what: 'image', count: request.pictures.length || 1 }] } : {}),
  },
});

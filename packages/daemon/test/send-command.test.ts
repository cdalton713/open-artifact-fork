/**
 * A program of the person's as a send target (`send/command.ts`), against the program in `fixtures/send-program.mjs`:
 * what it says of itself, checked; its progress, its result and its errors; a time limit and a cancel end it; the key
 * is in one environment variable and in nothing it says.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SendRecord, SendTargetConfig } from '@openartifactsai/protocol';
import { describeSendProgram, sendDescriptionOf, sendProgram, webAddress, type ProgramSendContext } from '../src/send/command.ts';
import type { SendJob } from '../src/send/provider.ts';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'send-program.mjs');
const KEY = 'send-program-SECRET-0123456789';
const dir = tempDir('open-artifacts-send-command-');
const runs = join(dir, 'runs');
writeFileSync(join(dir, 'doc.md'), '# Hello\n');
writeFileSync(join(dir, 'cover.png'), 'png');

const target: SendTargetConfig = { command: ['node', FIXTURE, '--flag'], secrets: { key: KEY } };
const env = { PATH: process.env.PATH, HOME: dir, MY_OWN_TOKEN: 'not for it' };
let n = 0;

interface Asked {
  verb: string;
  request: Record<string, never>;
  files: Record<string, boolean>;
  args: string[];
  env: string[];
  hasKey: boolean;
}

function harness(settings: Record<string, string> = {}, options: { signal?: AbortSignal; limitMs?: number; previous?: SendRecord['remote'] } = {}) {
  const logs: string[] = [];
  const steps: unknown[][] = [];
  const dump = join(dir, `dump-${++n}.json`);
  const ctx: ProgramSendContext = {
    settings: { folder: join(dir, 'sent'), dump, ...settings },
    secrets: { key: KEY },
    signal: options.signal ?? new AbortController().signal,
    progress: () => undefined,
    log: (line) => logs.push(line),
    token: async () => '',
    artifact: 'art_0123456789ab',
    tab: 'tab1',
    words: (...step) => steps.push(step),
  };
  const job: SendJob = {
    title: 'Hello',
    language: 'en',
    format: 'markdown',
    file: { path: join(dir, 'doc.md'), mime: 'text/markdown', bytes: 8, name: 'doc.md' },
    fields: { section: 'News', draft: true },
    pictures: { cover: { path: join(dir, 'cover.png'), mime: 'image/png', bytes: 3, key: 'k' } },
    ...(options.previous ? { previous: options.previous } : {}),
    force: false,
  };
  const program = sendProgram('blog', target, null, { env, tmpRoot: dir, ...(options.limitMs ? { limitMs: options.limitMs } : {}) });
  return {
    logs,
    steps,
    ctx,
    job,
    describe: () => describeSendProgram(target, ctx, { env, tmpRoot: dir, ...(options.limitMs ? { limitMs: options.limitMs } : {}) }),
    deliver: () => program.deliver(job, ctx),
    asked: (): Asked => JSON.parse(readFileSync(dump, 'utf8')),
  };
}

const failure = async (run: Promise<unknown>): Promise<{ code: string; message: string; fix?: string }> => {
  try {
    await run;
  } catch (error) {
    return error as { code: string; message: string; fix?: string };
  }
  throw new Error('it should have failed');
};

test('describe: what it says of itself, checked', async () => {
  const said = await harness({ format: 'html', titleMax: '20' }).describe();
  assert.deepEqual([said.label, said.format, said.titleMax, said.update, said.leaves], ['A folder', 'html', 20, 'replace', 'document']);
  assert.deepEqual(said.fields?.map((f) => [f.name, f.type]), [['section', 'text'], ['digest', 'textarea'], ['cover', 'picture'], ['draft', 'switch']]);
  assert.match((await failure(harness({ fixture: 'bad-describe' }).describe())).message, /fields\[0\]\.type: text, textarea/);
  assert.equal((await failure(harness({ fixture: 'slow-describe', pauseMs: '20000' }, { limitMs: 300 }).describe())).code, 'timeout');
  assert.deepEqual(sendDescriptionOf({}), {}, 'all of it is optional');
  for (const wrong of [[], { format: 'epub' }, { update: 'maybe' }, { fields: [{ name: 'title' }] }, { fields: [{ name: 'a' }, { name: 'a' }] }, { fields: [{ name: 'a', type: 'choice' }] }, { article: { pictures: { types: ['image/tiff'] } } }]) {
    assert.throws(() => sendDescriptionOf(wrong), /description is wrong/, JSON.stringify(wrong));
  }
  assert.deepEqual(sendDescriptionOf({ article: { pictures: { types: ['image/jpeg'], maxBytes: 10.5 } } }).article, { pictures: { types: ['image/jpeg'], maxBytes: 10 }, links: 'keep' });
  assert.deepEqual(sendDescriptionOf({ article: { pictures: { types: ['image/jpeg'] }, look: 'plain', markdown: true, videos: { types: ['video/mp4'] } } }).article, { pictures: { types: ['image/jpeg'] }, links: 'keep', look: 'plain', markdown: true, videos: { types: ['video/mp4'] } });
  assert.deepEqual(sendDescriptionOf({ fields: [{ name: 'series', required: true, newOnly: true }, { name: 'mood', newOnly: 'yes' }] }).fields, [{ name: 'series', label: 'series', type: 'text', required: true, newOnly: true }, { name: 'mood', label: 'mood', type: 'text' }]);
  assert.deepEqual(sendDescriptionOf({ fields: [{ name: 'a', format: 'url' }, { name: 'b', format: 'date' }, { name: 'c', type: 'switch', format: 'url' }] }).fields, [{ name: 'a', label: 'a', type: 'text', format: 'url' }, { name: 'b', label: 'b', type: 'text' }, { name: 'c', label: 'c', type: 'switch' }]);
  // Nothing in a name turns the line around or breaks it.
  assert.equal(sendDescriptionOf({ label: 'My\u202e\u0007blog' }).label, 'My blog');
});

test('run: the request on standard input, the key in one variable, progress and the result', async () => {
  const h = harness({}, { previous: undefined });
  const outcome = await h.deliver();
  assert.equal(outcome.state, 'created');
  assert.match(outcome.remote.id, /-doc\.md$/);
  assert.equal(outcome.remote.url, `https://folder.example/${outcome.remote.id}`);
  assert.deepEqual(h.steps, [['Copying the file', 0, 1], ['Copying the file', 1, 1]]);
  const asked = h.asked();
  assert.deepEqual([asked.verb, asked.args, asked.hasKey], ['run', ['--flag', 'run'], true]);
  assert.deepEqual(asked.request, {
    v: 1,
    config: h.ctx.settings,
    doc: { title: 'Hello', language: 'en', artifact: 'art_0123456789ab', tab: 'tab1' },
    file: { path: join(dir, 'doc.md'), mime: 'text/markdown', format: 'markdown' },
    fields: { section: 'News', draft: true, cover: join(dir, 'cover.png') },
    previous: null,
  });
  assert.ok(!readFileSync(h.ctx.settings.dump!, 'utf8').includes(KEY));
  assert.ok(asked.env.includes('OPEN_ARTIFACTS_SEND_KEY') && !asked.env.includes('MY_OWN_TOKEN') && !asked.env.includes('OPEN_ARTIFACTS_HOME'), asked.env.join(' '));
  const again = await harness({}, { previous: { ...outcome.remote, version: '7' } }).deliver();
  assert.deepEqual([again.state, again.remote.id], ['updated', outcome.remote.id]);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('open-artifacts-send-program-')), [], 'its folder is gone');
});

test('errors: its own code when it is one of ours, its words, and never the key', async () => {
  const refused = await failure(harness({ fixture: 'refuse' }).deliver());
  assert.deepEqual([refused.code, refused.message, refused.fix], ['needs_sign_in', 'Sign in first.', 'Run folder login.']);
  const odd = await failure(harness({ fixture: 'odd' }).deliver());
  assert.deepEqual([odd.code, odd.message], ['upstream_error', 'The folder is on fire.']);
  const nothing = harness({ fixture: 'nothing' });
  assert.match((await failure(nothing.deliver())).message, /ended with code 3 without an answer/);
  assert.match(nothing.logs.join('\n'), /It broke\./);
  const leaking = harness({ fixture: 'echo-key' });
  const leaked = await failure(leaking.deliver());
  assert.equal(leaked.code, 'bad_credentials');
  assert.ok(!`${leaked.message} ${leaked.fix} ${leaking.logs.join(' ')}`.includes(KEY), leaked.message);
  assert.match(leaked.message, /\[key\]/);
  const result = await harness({ fixture: 'echo-result' }).deliver();
  assert.ok(!JSON.stringify(result).includes(KEY));
  const missing = await failure(sendProgram('gone', { command: [join(dir, 'no-such-program')] }, null, { env }).deliver({ ...({} as SendJob), file: { path: '', mime: '', bytes: 0, name: '' }, fields: {}, pictures: {} } as SendJob, harness().ctx));
  assert.match(missing.message, /could not be started/);
});

test('a cancel and the time limit end it', async () => {
  const stop = new AbortController();
  const started = Date.now();
  setTimeout(() => stop.abort(), 300);
  assert.equal((await failure(harness({ fixture: 'slow' }, { signal: stop.signal }).deliver())).code, 'cancelled');
  assert.equal((await failure(harness({ fixture: 'slow' }, { limitMs: 300 }).deliver())).code, 'timeout');
  assert.ok(Date.now() - started < 15_000);
});

test('only a web address becomes a link', () => {
  assert.equal(webAddress('https://a.example/x'), 'https://a.example/x');
  for (const no of ['javascript:alert(1)', 'file:///etc/passwd', 'not one', 5, undefined]) assert.equal(webAddress(no), undefined);
});

test('the example in the docs works as it is written', async () => {
  for (const page of ['send-program.md', 'send-program.zh-CN.md']) {
    const text = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'integrating', page), 'utf8');
    const program = join(tempDir('open-artifacts-send-example-'), 'to-blog.mjs');
    writeFileSync(program, /```js\r?\n([\s\S]*?)```/.exec(text)![1]!);
    const example: SendTargetConfig = { command: ['node', program] };
    const { ctx, job } = harness({ folder: dir });
    const description = await describeSendProgram(example, ctx, { env, tmpRoot: dir });
    assert.deepEqual([description.format, description.update, description.fields!.map((field) => field.name)], ['markdown', 'replace', ['slug']]);
    const deliver = (previous?: SendRecord['remote']) => sendProgram('blog', example, description, { env, tmpRoot: dir }).deliver({ ...job, fields: { slug: 'hello' }, pictures: {}, ...(previous ? { previous } : {}) }, ctx);
    const first = await deliver();
    assert.deepEqual([first.state, first.remote.id, first.url ?? first.remote.url], ['created', 'hello.md', 'https://blog.example/hello']);
    assert.equal(readFileSync(join(dir, 'hello.md'), 'utf8'), '---\ntitle: "Hello"\n---\n\n# Hello\n');
    assert.equal((await deliver(first.remote)).state, 'updated');
  }
});

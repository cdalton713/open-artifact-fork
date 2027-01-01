/**
 * The send service (`send/service.ts`) with providers and an artifact of the test's own: what a send fills in, converts,
 * checks and hands over; what it keeps for the next one; one at a time, a cancel, the time limit; its failures; signing
 * in; and that no key or token is in anything it answers, says to pages or logs.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { OpenArtifactsError, sendProviderOf, type SendArticle, type SendDocFacts, type SendFormat, type SendLibraryEvent, type SendProviderInfo, type SendRun } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendProvider, type SendTokens } from '../src/send/provider.ts';
import { micropubWith } from '../src/send/providers/micropub.ts';
import { SendService, type SendServiceOptions, type SendSource } from '../src/send/service.ts';
import { KeyKeeper } from '../src/key-keeper.ts';
import { memoryStore } from './key-store-fixture.ts';
import { startFakeMicropub, type FakeMicropub, type FakeMicropubOptions } from '../../../e2e/lib/fake-send-services.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'send-program.mjs');
const SECRET = 'app-secret-0123456789-TAIL';
const ACCESS = 'access-token-abcdefghij';
const REFRESH = 'refresh-token-abcdefghij';
const ART = 'art_0123456789ab';
const BLOB = 'a'.repeat(32);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const services: SendService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.close();
});

const sites: FakeMicropub[] = [];
after(async () => {
  for (const site of sites) await site.close();
});

type Deliver = (job: SendJob, ctx: SendContext) => Promise<SendOutcome>;

interface World {
  service: SendService;
  events: SendLibraryEvent[];
  logs: string[];
  jobs: SendJob[];
  exports: Record<string, unknown>[];
  dir: string;
  tasks: unknown[];
  /** What the service was made with: another one of the same is the daemon started again. */
  options: SendServiceOptions;
  /** Everything it said to pages, logs and agents, for looking for a key in. */
  said(): string;
}

function provider(id: string, deliver: Deliver, over: Partial<SendProvider> = {}): SendProvider {
  return { info: sendProviderOf(id) as SendProviderInfo, test: async (ctx) => void (over.signIn ? await ctx.token() : null), deliver, ...over };
}

const article = (over: Partial<SendArticle> = {}): SendArticle => ({
  v: 1,
  title: 'A trip',
  digest: 'We went.',
  language: 'en',
  html: '<p>We went.</p><img src="oa-picture:p1">',
  characters: 8,
  pictures: [{ name: 'p1', key: 'k1', file: 'pictures/p1.png', mime: 'image/svg+xml', bytes: 1, alt: 'Us', w: 1, h: 1 }],
  notes: [{ code: 'dropped', what: 'video', count: 2 }],
  ...over,
});

const FACTS: SendDocFacts = { title: 'A trip', digest: 'We went. '.repeat(20), tabs: [{ id: 't1', name: 'One' }, { id: 't2', name: 'Two' }], pictures: [{ ref: `blob/${BLOB}`, alt: '', w: 1, h: 1 }] };

function world(providers: SendProvider[], over: { source?: Partial<SendSource>; options?: Partial<SendServiceOptions>; article?: (folder: string) => void } = {}): World {
  const dir = tempDir('open-artifacts-send-service-');
  const events: SendLibraryEvent[] = [];
  const logs: string[] = [];
  const jobs: SendJob[] = [];
  const exports: Record<string, unknown>[] = [];
  const tasks: unknown[] = [];
  writeFileSync(join(dir, 'blob.png'), PNG);
  const source: SendSource = {
    title: 'An artifact',
    formats: ['article', 'docx', 'markdown'] as SendFormat[],
    facts: true,
    async export(args) {
      exports.push(args);
      if (args.facts) return { answer: { ok: true, facts: { ...FACTS, ...(args.tab === 't2' ? { title: 'The way back' } : {}) } }, warnings: [] };
      const out = args.out as string;
      if (args.format === 'article') {
        mkdirSync(join(out, 'pictures'));
        writeFileSync(join(out, 'pictures', 'p1.png'), PNG);
        writeFileSync(join(out, 'article.json'), JSON.stringify(article()));
        over.article?.(out);
      } else writeFileSync(out, 'the document');
      return { answer: { ok: true, out, notes: args.format === 'article' ? [] : [{ code: 'kept_as_text', what: 'math', count: 1 }] }, warnings: [] };
    },
    async picture(ref) {
      if (ref !== `blob/${BLOB}` && ref !== 'file/img/cover.png') throw new OpenArtifactsError('invalid_argument', `${ref} is not an upload of this artifact.`);
      return join(dir, 'blob.png');
    },
    ...over.source,
  };
  const options: SendServiceOptions = {
    providers: providers.map((p) => ({ ...p, deliver: (job, ctx) => { jobs.push(job); return p.deliver(job, ctx); } })),
    source: async (id) => {
      if (id !== ART) throw new OpenArtifactsError('not_found', `No artifact ${id}.`);
      return source;
    },
    known: () => true,
    port: () => 4800,
    emit: (event) => events.push(event),
    log: (line) => logs.push(line),
    taskEnded: (type, body) => tasks.push({ type, body }),
    env: { PATH: process.env.PATH, HOME: dir },
    tmpRoot: dir,
    files: { targets: join(dir, 'send.json'), tokens: join(dir, 'send-tokens.json'), records: join(dir, 'send') },
    ...over.options,
  };
  const service = new SendService(options);
  services.push(service);
  return { service, options, events, logs, jobs, exports, dir, tasks, said: () => JSON.stringify([events, logs, tasks]) };
}

const mp = { name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: SECRET } } };
const feishu = { name: 'fs', target: { provider: 'feishu', settings: { appId: 'cli_1' }, secrets: { appSecret: SECRET } } };
const program = (settings: Record<string, string> = {}) => ({ name: 'blog', target: { command: ['node', FIXTURE], settings, secrets: { key: SECRET } } });

const ended = (w: World, id: string): Promise<SendRun> => until(() => { const run = w.service.run(id); return run.state === 'running' ? null : run; }, 15_000);
const send = async (w: World, request: Record<string, unknown>): Promise<SendRun> => ended(w, (await w.service.start({ artifact: ART, ...request })).id);
const code = (expected: string) => (error: unknown): boolean => (error as { code?: string }).code === expected;
const draft = (id = 'media-1'): Deliver => async () => ({ state: 'draft', remote: { id, keep: { k1: 'cover' } }, url: 'https://mp.weixin.qq.com/' });

test('a send: what is left out comes from the document, the type converts, the provider gets checked files', async () => {
  let picture = '';
  const w = world([provider('wechat', async (job, ctx) => {
    ctx.progress('pictures', 1, 1);
    picture = readFileSync(job.article!.pictures[0]!.path).toString('hex');
    assert.equal(JSON.parse(readFileSync(job.file.path, 'utf8')).v, 1);
    assert.deepEqual([ctx.settings, ctx.secrets], [{ appId: 'wx1', apiBase: 'https://api.weixin.qq.com' }, { appSecret: SECRET }]);
    return { state: 'draft', remote: { id: 'media-1' }, url: 'https://mp.weixin.qq.com/', notes: [{ code: 'warning', what: 'Checked by hand.', count: 1 }] };
  })]);
  await w.service.set(mp);
  const run = await send(w, { to: 'mp', fields: { cover: `blob/${BLOB}`, comments: true } });
  assert.equal(run.state, 'done', JSON.stringify(run.error));
  assert.deepEqual(run.result, { state: 'draft', url: 'https://mp.weixin.qq.com/', notes: [{ code: 'dropped', what: 'video', count: 2 }, { code: 'warning', what: 'Checked by hand.', count: 1 }] });
  const job = w.jobs[0]!;
  assert.equal(picture, PNG.toString('hex'));
  assert.deepEqual([job.title, job.language, job.format, job.force, job.previous], ['A trip', 'en', 'article', false, undefined]);
  assert.equal(job.article!.pictures[0]!.mime, 'image/png', 'what the file is, not what the type says');
  assert.equal([...(job.fields.digest as string)].length, 120, 'the summary fills the field and no more');
  assert.deepEqual([job.fields.comments, 'cover' in job.fields, job.pictures.cover?.mime], [true, false, 'image/png']);
  assert.match(job.pictures.cover!.key, /^[0-9a-f]{32}$/);
  // Asked for the whole, then for the first part, then for that part converted.
  assert.deepEqual(w.exports.slice(0, 2), [{ facts: true }, { facts: true, tab: 't1' }]);
  const { out, ...convert } = w.exports[2]!;
  assert.deepEqual(convert, { format: 'article', title: 'A trip', pictures: sendProviderOf('wechat')!.article!.pictures, links: 'notes', tab: 't1' });
  await until(() => !existsSync(out as string));
  assert.deepEqual(readdirSync(w.dir).filter((name) => name.startsWith('open-artifacts-send-')), [], 'nothing is left behind');
  const progress = w.events.filter((e) => e.type === 'send/progress');
  assert.equal(progress[0]!.run.state, 'running');
  assert.equal(progress.at(-1)!.run.state, 'done');
});

test('the one part of a document keeps what was sent of it when there are more, and when there are none again', async () => {
  const facts = { ...FACTS, tabs: [] as SendDocFacts['tabs'], only: 't1' as string | undefined };
  const w = world([provider('wechat', async (job) => ({ state: job.previous ? 'updated' : 'draft', remote: { id: job.previous?.id ?? `media-${w.jobs.length}` } }))], {
    source: { export: async (args) => {
      if (args.facts) return { answer: { ok: true, facts }, warnings: [] };
      mkdirSync(join(args.out as string, 'pictures'));
      writeFileSync(join(args.out as string, 'pictures', 'p1.png'), PNG);
      writeFileSync(join(args.out as string, 'article.json'), JSON.stringify(article()));
      return { answer: { ok: true, out: args.out, notes: [] }, warnings: [] };
    } },
  });
  await w.service.set(mp);
  const fields = { cover: `blob/${BLOB}` };
  await send(w, { to: 'mp', title: 'First', fields });
  Object.assign(facts, { tabs: FACTS.tabs, only: undefined });
  assert.equal((await w.service.facts(ART, 't2')).last.mp, undefined, 'the new part was never sent');
  assert.equal((await w.service.facts(ART, 't1')).last.mp?.title, 'First');
  await send(w, { to: 'mp', tab: 't1', title: 'Second', fields });
  assert.equal(w.jobs[1]!.previous?.id, 'media-1');
  assert.equal((await w.service.facts(ART, 'all')).last.mp, undefined, 'a draft is one part’s, not the whole’s too');
  Object.assign(facts, { tabs: [], only: 't1' });
  assert.equal((await w.service.facts(ART)).last.mp?.title, 'Second');
  await send(w, { to: 'mp', fields });
  assert.equal(w.jobs[2]!.previous?.id, 'media-1');
});

test('the next send replaces the last one; "new" makes another; another part is its own', async () => {
  const w = world([provider('wechat', async (job) => ({ state: job.previous ? 'updated' : 'draft', remote: { id: job.previous?.id ?? `media-${w.jobs.length}`, version: String(w.jobs.length), keep: { k1: 'cover' } } }))]);
  await w.service.set(mp);
  const cover = w.service.upload(PNG).ref;
  await send(w, { to: 'mp', title: 'First', fields: { author: 'Someone', cover } });
  const facts = await w.service.facts(ART);
  assert.deepEqual([facts.last.mp?.title, Object.keys(facts.last.mp?.fields ?? {}).sort()], ['First', ['author']], 'nor an uploaded cover, gone in an hour, nor a summary that was the document’s first words');
  assert.equal(facts.runs.mp?.state, 'done');
  assert.equal((await send(w, { to: 'mp' })).result?.state, 'updated');
  assert.deepEqual(w.jobs[1]!.previous, { id: 'media-1', version: '1', keep: { k1: 'cover' } });
  assert.equal(w.jobs[1]!.title, 'A trip', 'a title that is left out is the document’s');
  assert.equal((await send(w, { to: 'mp', mode: 'new' })).result?.state, 'draft');
  await send(w, { to: 'mp', force: true });
  assert.deepEqual([w.jobs[3]!.previous?.id, w.jobs[3]!.force], ['media-3', true]);
  await send(w, { to: 'mp', tab: 'Two' });
  assert.deepEqual([w.jobs[4]!.previous, w.jobs[4]!.title], [undefined, 'The way back']);
  assert.equal((await w.service.facts(ART, 't2')).facts.title, 'The way back');
  const none = await send(w, { to: 'mp', tab: 'all', mode: 'update' });
  assert.deepEqual([none.state, none.error?.code, none.error?.data?.field], ['failed', 'invalid_request', 'mode']);
  assert.equal((await send(w, { to: 'mp', tab: 'Three' })).error?.code, 'not_found');
  // Another account: what was sent to the one before is not there.
  await w.service.set({ ...mp, target: { ...mp.target, settings: { appId: 'wx2' } } });
  assert.deepEqual((await w.service.facts(ART)).last, {});
});

test('what is wrong with the request is said at once; what is wrong with the content, in the run', async () => {
  const w = world([provider('wechat', draft()), provider('feishu', draft())]);
  await assert.rejects(w.service.start({ artifact: ART, to: 'mp' }), code('not_found'));
  await w.service.set(mp);
  for (const [request, expected] of [
    [null, 'invalid_request'],
    [{ artifact: ART, to: 'mp', html: 'x' }, 'invalid_request'],
    [{ artifact: ART, to: 'mp', mode: 'maybe' }, 'invalid_request'],
    [{ artifact: ART, to: 'mp', fields: { digest: 5 } }, 'invalid_request'],
    [{ artifact: 'art_ffffffffffff', to: 'mp' }, 'not_found'],
    [{ artifact: ART, to: 'constructor' }, 'not_found'],
  ] as const) await assert.rejects(w.service.start(request), code(expected), JSON.stringify(request));
  const failed = async (request: Record<string, unknown>): Promise<unknown[]> => {
    const { state, error } = await send(w, { to: 'mp', ...request });
    return [state, error?.code, error?.data?.field];
  };
  assert.deepEqual(await failed({ title: 'x'.repeat(65) }), ['failed', 'too_large', 'title']);
  assert.deepEqual(await failed({ title: ' ' }), ['failed', 'missing_field', 'title']);
  assert.deepEqual(await failed({ fields: { colour: 'red' } }), ['failed', 'invalid_request', 'colour']);
  assert.deepEqual(await failed({ fields: { cover: `blob/${'b'.repeat(32)}` } }), ['failed', 'invalid_request', 'cover']);
  assert.deepEqual(await failed({ fields: { cover: join(w.dir, 'blob.png') } }), ['failed', 'invalid_request', 'cover'], 'a page names no files');
  assert.deepEqual(await failed({ fields: { cover: `upload/${'b'.repeat(32)}` } }), ['failed', 'invalid_request', 'cover']);
  assert.equal(w.jobs.length, 0);
  // The command line and an agent may name a file; one that is no picture is refused.
  const file = (path: string): string => path;
  const given = await w.service.start({ artifact: ART, to: 'mp', fields: { cover: join(w.dir, 'blob.png') } }, { file });
  assert.equal((await ended(w, given.id)).state, 'done');
  const text = await w.service.start({ artifact: ART, to: 'mp', fields: { cover: join(w.dir, 'send.json') } }, { file });
  assert.deepEqual((await ended(w, text.id)).error?.data, { field: 'cover' });
  await w.service.set(feishu);
  const out = await send(w, { to: 'fs' });
  assert.equal(out.state, 'done', 'this provider of the test has no sign-in');
  assert.deepEqual([w.jobs.at(-1)!.format, w.jobs.at(-1)!.file.name], ['docx', 'A trip.docx']);
  assert.deepEqual(out.result?.notes, [{ code: 'kept_as_text', what: 'math', count: 1 }]);
  assert.equal((await send(w, { to: 'fs', mode: 'update' })).error?.code, 'invalid_request', 'each send there makes a new one');
});

test('one send at a time per artifact and target; a cancel ends it, and what went through is not called cancelled', async () => {
  let how: 'hang' | 'late' | 'uncertain' = 'hang';
  const reasons: string[] = [];
  const w = world([provider('wechat', (_, ctx) => new Promise((resolve, reject) => {
    ctx.signal.addEventListener('abort', () => {
      reasons.push((ctx.signal.reason as Error).name);
      if (how === 'hang') reject(new Error('aborted'));
      else if (how === 'late') resolve({ state: 'draft', remote: { id: 'made-all-the-same' } });
      else reject(new SendFailure('uncertain', 'It may be there.'));
    });
  }))]);
  await w.service.set(mp);
  const first = await w.service.start({ artifact: ART, to: 'mp' });
  assert.equal(w.service.busy(), true);
  await assert.rejects(w.service.start({ artifact: ART, to: 'mp' }), code('busy'));
  await until(() => w.jobs.length === 1);
  w.service.cancel(first.id);
  const run = await ended(w, first.id);
  assert.deepEqual([run.state, run.error?.code, reasons], ['cancelled', 'cancelled', ['AbortError']]);
  assert.equal(w.service.cancel(first.id).state, 'cancelled', 'a second cancel changes nothing');
  assert.equal(w.service.busy(), false);
  for (const [next, state, failure] of [['late', 'done', undefined], ['uncertain', 'failed', 'uncertain']] as const) {
    how = next;
    const jobs = w.jobs.length;
    const { id } = await w.service.start({ artifact: ART, to: 'mp' });
    await until(() => w.jobs.length > jobs);
    w.service.cancel(id);
    const end = await ended(w, id);
    assert.deepEqual([end.state, end.error?.code], [state, failure]);
  }
  assert.throws(() => w.service.run('snd_nope'), code('not_found'));
});

test('two requests at once start one send', async () => {
  const w = world([provider('wechat', draft())]);
  await w.service.set(mp);
  const both = await Promise.allSettled([w.service.start({ artifact: ART, to: 'mp' }), w.service.start({ artifact: ART, to: 'mp' })]);
  assert.deepEqual(both.map((one) => one.status).sort(), ['fulfilled', 'rejected']);
});

test('the time limit ends a send, and a provider can tell it from a cancel', async () => {
  let reason = '';
  const w = world([provider('wechat', (_, ctx) => new Promise((_resolve, reject) => {
    ctx.signal.addEventListener('abort', () => {
      reason = (ctx.signal.reason as Error).name;
      reject(ctx.signal.reason);
    });
  }))], { options: { limits: { sendMs: 300, graceMs: 50 } } });
  await w.service.set(mp);
  const run = await send(w, { to: 'mp' });
  assert.deepEqual([run.state, run.error?.code, reason], ['failed', 'timeout', 'TimeoutError']);
});

test('the time limit ends a send while the type converts; its folder goes once the type is done with it', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let out = '';
  const w = world([provider('wechat', draft())], {
    options: { limits: { sendMs: 150, graceMs: 50 } },
    source: {
      facts: false,
      export: async (args) => {
        out = args.out as string;
        await held;
        writeFileSync(join(out, 'late.txt'), 'late');
        return { answer: {}, warnings: [] };
      },
    },
  });
  await w.service.set(mp);
  const run = await send(w, { to: 'mp' });
  assert.deepEqual([run.state, run.error?.code], ['failed', 'timeout']);
  assert.ok(existsSync(out));
  release();
  await until(() => !existsSync(out));
});

test('an export is not believed: files outside its folder, links, other files than pictures', async () => {
  const secret = join(tempDir('open-artifacts-send-outside-'), 'secret.png');
  writeFileSync(secret, PNG);
  const picture = (file: string): string => JSON.stringify(article({ pictures: [{ ...article().pictures[0]!, file }] }));
  const cases: [string, (folder: string) => void][] = [
    ['a path that leaves', (folder) => writeFileSync(join(folder, 'article.json'), picture('../../blob.png'))],
    ['no such file', (folder) => writeFileSync(join(folder, 'article.json'), picture('pictures/p2.png'))],
    ['not a picture', (folder) => writeFileSync(join(folder, 'pictures', 'p1.png'), '<svg/>')],
    ['not JSON', (folder) => writeFileSync(join(folder, 'article.json'), '{')],
    ['another version', (folder) => writeFileSync(join(folder, 'article.json'), JSON.stringify({ ...article(), v: 2 }))],
  ];
  if (process.platform !== 'win32') {
    cases.push(['a link', (folder) => {
      symlinkSync(secret, join(folder, 'pictures', 'p2.png'));
      writeFileSync(join(folder, 'article.json'), picture('pictures/p2.png'));
    }]);
  }
  for (const [what, spoil] of cases) {
    const w = world([provider('wechat', draft())], { article: spoil });
    await w.service.set(mp);
    const run = await send(w, { to: 'mp' });
    assert.deepEqual([run.state, run.error?.code, w.jobs.length], ['failed', 'upstream_error', 0], what);
  }
});

test('a failure keeps its code, its fix and its data; one that is no failure of ours says little and logs the rest', async () => {
  let error: unknown = new SendFailure('ip_not_allowed', `Refused for ${SECRET}.`, { fix: `Add 1.2.3.4, not ${encodeURIComponent(SECRET)}.`, data: { ip: '1.2.3.4', upstream: { code: 40164, message: `secret=${SECRET}` } }, log: `body with ${SECRET}` });
  const w = world([provider('wechat', async () => { throw error; }, { check: (job) => { if (job.title === 'No') throw new SendFailure('missing_field', 'A cover is needed.', { data: { field: 'cover' } }); } })]);
  await w.service.set(mp);
  const run = await send(w, { to: 'mp' });
  assert.deepEqual([run.error?.code, run.error?.data?.ip, run.error?.data?.upstream?.code], ['ip_not_allowed', '1.2.3.4', 40164]);
  assert.match(w.logs.join('\n'), /body with \[key\]/);
  error = new TypeError(`fetch failed for https://api.example/?secret=${SECRET}`);
  const odd = await send(w, { to: 'mp' });
  assert.deepEqual([odd.error?.code, odd.error?.message], ['upstream_error', 'It could not be sent.']);
  assert.match(w.logs.join('\n'), /fetch failed/);
  assert.equal((await send(w, { to: 'mp', title: 'No' })).error?.data?.field, 'cover');
  assert.deepEqual((await w.service.facts(ART)).last, {}, 'a send that failed left nothing to replace');
  assert.ok(!`${w.said()}${JSON.stringify([run, odd])}`.includes(SECRET), w.logs.join('\n'));
});

test('a target that is not set up says what is missing and is not sent to', async () => {
  const w = world([provider('wechat', draft())]);
  await w.service.set({ name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: '${MP_SECRET}' } } });
  const [view] = (await w.service.list()).targets;
  assert.deepEqual([view!.ready, view!.secrets], [false, { appSecret: { env: { name: 'MP_SECRET', set: false } } }]);
  assert.match(view!.problem!, /MP_SECRET/);
  assert.equal((await send(w, { to: 'mp' })).error?.code, 'bad_credentials');
  assert.equal((await w.service.test({ name: 'mp' })).error?.code, 'bad_credentials');
  assert.deepEqual((await w.service.list()).providers.map((p) => p.id), ['wechat'], 'only the services this build can send to');
  assert.equal(w.jobs.length, 0);
});

test('an unsaved target is tested as the form has it, with the kept secret when it goes to the same place', async () => {
  const seen: Record<string, string>[] = [];
  const w = world([provider('wechat', draft(), {
    test: async (ctx) => void seen.push(ctx.secrets),
    checkSettings: (settings) => { if (settings.apiBase?.startsWith('http:')) throw new SendFailure('invalid_request', 'An https address is needed.', { data: { field: 'apiBase' } }); },
  })]);
  await w.service.set(mp);
  assert.equal((await w.service.test({ name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1' } } })).ok, true);
  assert.deepEqual(seen, [{ appSecret: SECRET }]);
  assert.equal((await w.service.test({ name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1', apiBase: 'https://elsewhere.example' } } })).error?.code, 'bad_credentials', 'the kept secret does not go to another address');
  assert.equal((await w.service.test({ target: { provider: 'wechat', secrets: { appSecret: 'a-new-secret' } } })).error?.data?.field, 'appId');
  await assert.rejects(w.service.set({ name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1', apiBase: 'http://elsewhere.example' } } }), code('invalid_request'));
  assert.equal(seen.length, 1);
});

test('a program of the person’s: described, its fields, its own words for a step, its record', async () => {
  const w = world([]);
  const folder = join(w.dir, 'sent');
  await w.service.set(program({ folder }));
  const [view] = (await w.service.list()).targets;
  assert.deepEqual([view!.ready, view!.label, view!.format, view!.update], [true, 'A folder', 'markdown', 'replace']);
  const run = await send(w, { to: 'blog', fields: { section: 'News' } });
  assert.equal(run.state, 'done', JSON.stringify(run.error));
  assert.equal(readFileSync(join(folder, readdirSync(folder)[0]!), 'utf8'), 'the document');
  assert.equal((await send(w, { to: 'blog' })).result?.state, 'updated');
  assert.ok(w.events.some((e) => e.type === 'send/progress' && e.run.stepText === 'Copying the file'));
  const result = await w.service.test({ name: 'blog' });
  assert.deepEqual([result.ok, result.description?.fields?.length], [true, 4]);
  await w.service.set(program({ folder, fixture: 'echo-key' }));
  const leaked = await send(w, { to: 'blog' });
  assert.equal(leaked.error?.code, 'bad_credentials');
  await w.service.set(program({ folder, fixture: 'echo-result' }));
  const echoed = await send(w, { to: 'blog' });
  assert.equal(echoed.state, 'done');
  assert.ok(!`${w.said()}${JSON.stringify([leaked, echoed, await w.service.list(), await w.service.facts(ART)])}`.includes(SECRET));
  await w.service.set(program({ fixture: 'bad-describe' }));
  assert.match((await w.service.list()).targets[0]!.problem!, /fields\[0\]\.type/);
  assert.match((await send(w, { to: 'blog' })).error!.message, /fields\[0\]\.type/);
});

test('a program that is slow to describe itself does not hold the list; the pages hear when it has', async () => {
  const w = world([], { options: { limits: { describeWaitMs: 50 } } });
  const { list } = await w.service.set(program({ fixture: 'slow-describe', pauseMs: '800' }));
  assert.deepEqual([list.targets[0]!.ready, list.targets[0]!.problem], [false, 'Its program has not said yet what it takes.']);
  const heard = w.events.length;
  await until(() => w.events.length > heard, 10_000);
  assert.equal((await w.service.list()).targets[0]!.ready, true);
});

test('an agent’s send that takes long becomes a task, whose end comes later', async () => {
  let finish!: (outcome: SendOutcome) => void;
  const w = world([provider('wechat', () => new Promise((resolve) => { finish = resolve; }))], { options: { limits: { answerWaitMs: 200 } } });
  await w.service.set(mp);
  const answer = await w.service.call('docs', { artifact: ART, to: 'mp' }, {});
  assert.ok('task' in answer && answer.pending, JSON.stringify(answer));
  await until(() => w.jobs.length === 1);
  finish({ state: 'draft', remote: { id: 'm' } });
  const [end] = await until(() => (w.tasks.length ? w.tasks : null));
  assert.deepEqual(end, { type: 'docs', body: { task: (answer as { task: string }).task, done: true, result: { to: 'mp', label: 'WeChat Official Account', state: 'draft', notes: ['Left out: video (2).'] } } });
});

test('removing a target ends its send and takes its key and records with it', async () => {
  const w = world([provider('wechat', (_, ctx) => new Promise((resolve, reject) => {
    if (w.jobs.length === 1) resolve({ state: 'draft', remote: { id: 'm' } });
    else ctx.signal.addEventListener('abort', () => reject(new Error('stopped')));
  }))]);
  await w.service.set(mp);
  await send(w, { to: 'mp' });
  assert.equal(readdirSync(join(w.dir, 'send')).length, 1);
  const { id } = await w.service.start({ artifact: ART, to: 'mp' });
  await until(() => w.jobs.length === 2);
  const { list } = await w.service.remove({ name: 'mp' });
  assert.deepEqual(list.targets, []);
  assert.equal((await ended(w, id)).state, 'cancelled');
  assert.deepEqual(readdirSync(join(w.dir, 'send')), []);
  assert.ok(!readFileSync(join(w.dir, 'send.json'), 'utf8').includes(SECRET));
  await assert.rejects(w.service.remove({ name: 'mp' }), code('not_found'));
});

test('agents are let send to one target: kept in the file, said in the lists, heard by the pages', async () => {
  const w = world([provider('feishu', draft())], { options: { agent: (target) => (target.agentMaySend ? 'allowed' : 'refused') } });
  assert.equal((await w.service.set(feishu)).list.targets[0]!.agent, 'refused');
  w.events.length = 0;
  const { list, said } = await w.service.allowAgent({ name: 'fs', allowed: true });
  assert.deepEqual([list.targets[0]!.agent, said, w.events], ['allowed', 'agents may send to the send target fs', [{ type: 'send/changed' }]]);
  const kept = (): Record<string, unknown> => JSON.parse(readFileSync(join(w.dir, 'send.json'), 'utf8')).targets.fs;
  assert.deepEqual(kept(), { ...feishu.target, agentMaySend: true });
  assert.equal((await w.service.allowAgent({ name: 'fs', allowed: false })).said, 'agents may not send to the send target fs');
  assert.deepEqual(kept(), feishu.target);
  await assert.rejects(w.service.allowAgent({ name: 'fs' }), code('invalid_request'));
  await assert.rejects(w.service.allowAgent({ name: 'fs', allowed: 'yes' as never }), code('invalid_request'));
  await assert.rejects(w.service.allowAgent({ name: 'nowhere', allowed: true }), code('not_found'));
  assert.deepEqual(kept(), feishu.target);
});

test('a picture that is a file of the folder: a cover the document names itself, kept for the next send', async () => {
  const facts = { ...FACTS, tabs: [], pictures: [{ ref: 'file/img/cover.png', alt: '', w: 1, h: 1 }], properties: { cover: 'file/img/cover.png' } };
  const w = world([provider('wechat', draft())], { source: { async export(args) {
    if (args.facts) return { answer: { ok: true, facts }, warnings: [] };
    mkdirSync(join(args.out as string, 'pictures'));
    writeFileSync(join(args.out as string, 'pictures', 'p1.png'), PNG);
    writeFileSync(join(args.out as string, 'article.json'), JSON.stringify(article()));
    return { answer: { ok: true }, warnings: [] };
  } } });
  await w.service.set(mp);
  assert.equal((await send(w, { to: 'mp' })).state, 'done', w.said());
  assert.equal(w.jobs[0]!.pictures.cover?.mime, 'image/png');
  await send(w, { to: 'mp', fields: { cover: 'file/img/cover.png' } });
  assert.equal((await w.service.facts(ART)).last.mp?.fields.cover, 'file/img/cover.png');
  assert.equal((await w.service.picture(ART, 'file/img/cover.png')).mime, 'image/png');
});

test('uploads: pictures only, of a size, for a while', async () => {
  const w = world([provider('wechat', draft())], { options: { limits: { uploadMs: 300 } } });
  assert.throws(() => w.service.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), code('invalid_request'));
  assert.throws(() => w.service.upload(Buffer.concat([PNG, Buffer.alloc(10 << 20)])), code('too_large'));
  const { ref } = w.service.upload(PNG);
  assert.deepEqual(await w.service.picture(ART, ref), { bytes: PNG, mime: 'image/png' });
  assert.equal((await w.service.picture(ART, `blob/${BLOB}`)).mime, 'image/png');
  await assert.rejects(w.service.picture(ART, join(w.dir, 'blob.png')), code('invalid_request'));
  await assert.rejects(w.service.picture(ART, 'upload/../blob.png'), code('invalid_request'));
  await new Promise((done) => setTimeout(done, 350));
  await assert.rejects(w.service.picture(ART, ref), code('invalid_request'));
});

// ---- signing in -----------------------------------------------------------------------------------------------------

function signInWorld(options: { exchange?: () => Promise<SendTokens>; deliver?: Deliver } = {}) {
  const asked: { authorize?: { redirectUri: string; state: string; challenge: string }; exchange?: { code: string; verifier: string; redirectUri: string }; refreshed: number; revoked: string[] } = { refreshed: 0, revoked: [] };
  const tokens = (): SendTokens => ({ accessToken: ACCESS, expiresAt: Date.now() + 3_600_000, refreshToken: REFRESH, account: 'someone' });
  const w = world([
    provider('feishu', options.deliver ?? (async (_, ctx) => ({ state: 'created', remote: { id: await ctx.token(), url: 'https://docs.example/1' } })), {
      signIn: {
        callbackHost: 'localhost',
        authorizeUrl: ({ redirectUri, state, challenge }) => {
          asked.authorize = { redirectUri, state, challenge };
          return `https://accounts.example/authorize?state=${state}`;
        },
        exchange: async ({ code: given, verifier, redirectUri, secrets }) => {
          assert.equal(secrets.appSecret, SECRET);
          asked.exchange = { code: given, verifier, redirectUri };
          return options.exchange ? options.exchange() : tokens();
        },
        refresh: async () => {
          asked.refreshed++;
          return { ...tokens(), accessToken: `${ACCESS}-${asked.refreshed}` };
        },
        revoke: async ({ tokens: old }) => void asked.revoked.push(old.accessToken),
      },
    }),
  ]);
  const back = (query: Record<string, string>) => w.service.callback(new URLSearchParams(query));
  const signIn = async (): Promise<string> => {
    await w.service.signIn({ name: 'fs' });
    const { state } = asked.authorize!;
    assert.equal((await back({ state, code: 'the-code-0123' })).page, 'done');
    return state;
  };
  return { w, asked, back, signIn };
}

test('signing in: PKCE, a state that works once, tokens in no answer', async () => {
  const { w, asked, back, signIn } = signInWorld();
  await assert.rejects(w.service.signIn({ name: 'fs' }), code('not_found'));
  await w.service.set(feishu);
  const view = async () => (await w.service.list()).targets[0]!;
  assert.deepEqual([(await view()).ready, (await view()).signIn], [false, { state: 'out', callback: 'http://localhost:4800/api/open-artifacts.send.callback' }]);
  assert.equal((await send(w, { to: 'fs' })).error?.code, 'needs_sign_in');
  const state = await signIn();
  assert.equal(asked.authorize!.challenge, createHash('sha256').update(asked.exchange!.verifier).digest('base64url'));
  assert.ok(asked.exchange!.verifier.length >= 43);
  assert.deepEqual([asked.exchange!.redirectUri, asked.authorize!.redirectUri], Array(2).fill('http://localhost:4800/api/open-artifacts.send.callback'));
  assert.deepEqual([(await view()).ready, (await view()).signIn?.state, (await view()).signIn?.account], [true, 'in', 'someone']);
  // Used up; made up; left out; of a sign-in that a later one replaced.
  assert.equal((await back({ state, code: 'again' })).page, 'stale');
  assert.equal((await back({ state: 'made-up', code: 'x' })).page, 'stale');
  assert.equal((await back({ code: 'x' })).page, 'stale');
  await w.service.signIn({ name: 'fs' });
  const replaced = asked.authorize!.state;
  await w.service.signIn({ name: 'fs' });
  assert.equal((await back({ state: replaced, code: 'x' })).page, 'stale');
  assert.equal((await back({ state: asked.authorize!.state, error: 'access_denied' })).page, 'refused');
  assert.equal(asked.exchange!.code, 'the-code-0123', 'nothing else was exchanged');
  const run = await send(w, { to: 'fs' });
  assert.equal(run.state, 'done');
  assert.equal((await w.service.test({ name: 'fs' })).ok, true);
  assert.equal((await w.service.test({ name: 'fs', target: { ...feishu.target, settings: { appId: 'cli_2' } } })).error?.code, 'needs_sign_in', 'a sign-in is for the settings it was made with');
  const { said, list } = await w.service.signOut({ name: 'fs' });
  assert.deepEqual([said, list.targets[0]!.signIn?.state, asked.revoked], ['signed out of the send target fs', 'out', [ACCESS]]);
  const everything = `${w.said()}${JSON.stringify([run, list])}`;
  for (const hidden of [SECRET, ACCESS, REFRESH, 'the-code-0123', asked.exchange!.verifier]) assert.ok(!everything.includes(hidden));
});

test('a sign-in for settings that changed meanwhile is not taken; a change of them drops the one there is', async () => {
  const { w, asked, back, signIn } = signInWorld();
  await w.service.set(feishu);
  await w.service.signIn({ name: 'fs' });
  const other = { ...feishu, target: { ...feishu.target, settings: { appId: 'cli_2' } } };
  await w.service.set(other);
  assert.equal((await back({ state: asked.authorize!.state, code: 'x' })).page, 'stale');
  assert.equal(asked.exchange, undefined, 'the secret did not go out');
  await signIn();
  await w.service.set({ ...other, target: { ...other.target, label: 'Work' } });
  assert.equal((await w.service.list()).targets[0]!.signIn?.state, 'in', 'a label changes nothing');
  await w.service.set(feishu);
  assert.equal((await w.service.list()).targets[0]!.signIn?.state, 'out');
  assert.deepEqual(asked.revoked, [ACCESS]);
});

test('a refused token is renewed once; a failed exchange signs nobody in', async () => {
  const handed: string[] = [];
  const { w, asked, signIn } = signInWorld({
    deliver: async (_, ctx) => {
      handed.push(await ctx.token(), await ctx.token(), await ctx.token({ renew: true }), await ctx.token());
      return { state: 'created', remote: { id: '1' } };
    },
  });
  await w.service.set(feishu);
  await signIn();
  assert.equal((await send(w, { to: 'fs' })).state, 'done');
  assert.deepEqual([handed, asked.refreshed], [[ACCESS, ACCESS, `${ACCESS}-1`, `${ACCESS}-1`], 1]);
  const failing = signInWorld({ exchange: async () => { throw new SendFailure('bad_credentials', `Wrong ${SECRET}`); } });
  await failing.w.service.set(feishu);
  await failing.w.service.signIn({ name: 'fs' });
  assert.equal((await failing.back({ state: failing.asked.authorize!.state, code: 'c0de' })).page, 'failed');
  assert.equal((await failing.w.service.list()).targets[0]!.signIn?.state, 'out');
  assert.ok(!failing.w.said().includes(SECRET));
});

test('progress reaches the pages a few times a second at most, and its last state always', async () => {
  const w = world([provider('wechat', async (_, ctx) => {
    for (let n = 1; n <= 200; n++) ctx.progress('pictures', n, 200);
    await new Promise((done) => setTimeout(done, 200));
    return { state: 'draft', remote: { id: 'm' } };
  })], { options: { limits: { progressMs: 60 } } });
  await w.service.set(mp);
  await send(w, { to: 'mp' });
  const seen = w.events.flatMap((e) => (e.type === 'send/progress' ? [e.run] : []));
  assert.ok(seen.length < 10, String(seen.length));
  assert.ok(seen.some((run) => run.done === 200));
  assert.equal(seen.at(-1)!.state, 'done');
});

test('a command line or an agent that updates keeps the fields it leaves out; a page says them all itself', async () => {
  const w = world([provider('wechat', draft())]);
  await w.service.set(mp);
  await send(w, { to: 'mp', fields: { author: 'Someone', comments: true } });
  const fields = async (request: Record<string, unknown>, caller?: { keepsFields: boolean }): Promise<unknown> => {
    assert.equal((await ended(w, (await w.service.start({ artifact: ART, to: 'mp', ...request }, caller)).id)).state, 'done');
    const { digest: _, ...rest } = w.jobs.at(-1)!.fields;
    return rest;
  };
  const cli = { keepsFields: true };
  assert.deepEqual(await fields({}, cli), { author: 'Someone', comments: true });
  assert.deepEqual(await fields({ fields: { author: 'Another' } }, cli), { author: 'Another', comments: true });
  assert.deepEqual(await fields({ mode: 'new' }, cli), { comments: true }, 'a new one starts from the document and the defaults');
  await send(w, { to: 'mp', fields: { author: 'Someone' } });
  assert.deepEqual(await fields({}), { comments: true });
  // Comments are on until someone turns them off, and then stay off.
  assert.deepEqual(await fields({ fields: { comments: false } }, cli), { comments: false });
  assert.deepEqual(await fields({}, cli), { comments: false });
});

/** A provider that puts `files` there, uses what is left, and then does as `end` says. */
const uploader = (files: () => string[], end: (ctx: SendContext) => Promise<SendOutcome>): { provider: SendProvider; went: string[] } => {
  const went: string[] = [];
  return {
    went,
    provider: provider('wechat', async (_, ctx) => {
      for (const key of files()) {
        if (ctx.left!.get(key)) continue;
        went.push(key);
        ctx.left!.put(key, `https://files.example.com/${key}`);
      }
      return end(ctx);
    }),
  };
};

test('the files of a send that failed are kept for the next one, until one ends well', async () => {
  let files = ['a', 'b'];
  let end = async (): Promise<SendOutcome> => { throw new SendFailure('invalid_request', 'Refused.', { data: { field: 'author' } }); };
  const { provider: mine, went } = uploader(() => files, () => end());
  const w = world([mine]);
  await w.service.set(mp);
  const refused = await send(w, { to: 'mp' });
  assert.deepEqual([refused.state, refused.kept, went], ['failed', 2, ['a', 'b']]);
  assert.equal(w.events.flatMap((event) => (event.type === 'send/progress' && event.run.state === 'failed' ? [event.run.kept] : []))[0], 2, 'the pages hear how many');
  files = ['a', 'b', 'c'];
  assert.equal((await send(w, { to: 'mp' })).kept, 3);
  assert.deepEqual(went, ['a', 'b', 'c']);
  // The daemon starts again: they are on the disk.
  const again = new SendService({ ...w.options, providers: [mine] });
  services.push(again);
  const other = { ...w, service: again };
  assert.deepEqual((await again.facts(ART)).last, {}, 'nothing was sent yet');
  end = async () => ({ state: 'draft', remote: { id: 'm' } });
  const done = await send(other, { to: 'mp' });
  assert.deepEqual([done.state, done.kept, went], ['done', undefined, ['a', 'b', 'c']]);
  // A post has them now: a new one gets its own.
  await send(other, { to: 'mp', mode: 'new' });
  assert.deepEqual(went, ['a', 'b', 'c', 'a', 'b', 'c']);
});

test('files are kept over a cancel, forgotten when nobody knows whether a post has them, and never another target’s or place’s', async () => {
  let end = (ctx: SendContext): Promise<SendOutcome> => new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new SendFailure('cancelled', 'Stopped.'))));
  const { provider: mine, went } = uploader(() => ['a'], (ctx) => end(ctx));
  const w = world([mine]);
  await w.service.set(mp);
  await w.service.set({ ...mp, name: 'second', target: { ...mp.target, settings: { appId: 'wx2' } } });
  const { id } = await w.service.start({ artifact: ART, to: 'mp' });
  await until(() => went.length === 1);
  w.service.cancel(id);
  assert.deepEqual([(await ended(w, id)).state, w.service.run(id).kept], ['cancelled', 1]);
  end = async () => { throw new SendFailure('uncertain', 'Nobody knows.'); };
  const unknown = await send(w, { to: 'mp' });
  assert.deepEqual([unknown.kept, went.length], [undefined, 1]);
  end = async () => { throw new SendFailure('invalid_request', 'Refused.'); };
  await send(w, { to: 'mp' });
  assert.equal(went.length, 2, 'the post nobody knows of may have the file');
  await send(w, { to: 'second' });
  assert.equal(went.length, 3);
  // Another account under the same name.
  await w.service.set({ ...mp, target: { ...mp.target, settings: { appId: 'wx3' } } });
  await send(w, { to: 'mp' });
  assert.equal(went.length, 4);
  await send(w, { to: 'second' });
  assert.equal(went.length, 4, 'the other target keeps its own');
  await w.service.remove({ name: 'mp' });
  await w.service.remove({ name: 'second' });
  assert.deepEqual(readdirSync(join(w.dir, 'send')), []);
});

test('a file that went up is not kept with the key in its address, nor for longer than a week', async () => {
  let address = `https://files.example.com/a?token=${SECRET}`;
  let went = 0;
  const w = world([provider('wechat', async (_, ctx) => {
    if (!ctx.left!.get('a')) { went++; ctx.left!.put('a', address); }
    throw new SendFailure('invalid_request', 'Refused.');
  })]);
  await w.service.set(mp);
  assert.equal((await send(w, { to: 'mp' })).kept, undefined);
  address = 'https://files.example.com/a';
  await send(w, { to: 'mp' });
  assert.equal((await send(w, { to: 'mp' })).kept, 1);
  assert.equal(went, 2);
  const file = join(w.dir, 'send', `${ART}.json`);
  const kept = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(!JSON.stringify(kept).includes(SECRET));
  kept.left.mp.a.at = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
  writeFileSync(file, JSON.stringify(kept));
  await send(w, { to: 'mp' });
  assert.equal(went, 3);
});

test('a wrong web address is said before the document is converted; what the document says of itself fills the fields left out', async () => {
  const properties = { author: 'Ana', summary: 'What it says itself.', 'source-url': 'https://example.com/original', comments: 'false', fansOnly: 'true' };
  const facts = { ...FACTS, tabs: [], properties };
  const w = world([provider('wechat', draft())], { source: { export: async (args) => {
    w.exports.push(args);
    if (args.facts) return { answer: { ok: true, facts }, warnings: [] };
    mkdirSync(join(args.out as string, 'pictures'));
    writeFileSync(join(args.out as string, 'pictures', 'p1.png'), PNG);
    writeFileSync(join(args.out as string, 'article.json'), JSON.stringify(article()));
    return { answer: { ok: true, notes: [] }, warnings: [] };
  } } });
  await w.service.set(mp);
  const wrong = await send(w, { to: 'mp', fields: { sourceUrl: 'The title of the original' } });
  assert.deepEqual([wrong.state, wrong.error?.data], ['failed', { field: 'sourceUrl', expected: 'url' }]);
  assert.match(wrong.error!.fix!, /https:\/\//);
  assert.ok(w.exports.every((args) => args.facts), 'the document was converted');
  await send(w, { to: 'mp' });
  // Its switches are the person's: the document turns none.
  assert.deepEqual(w.jobs[0]!.fields, { author: 'Ana', digest: 'What it says itself.', sourceUrl: 'https://example.com/original', comments: true });
  await send(w, { to: 'mp', fields: { author: '', sourceUrl: '' } });
  assert.deepEqual([w.jobs[1]!.fields.author, w.jobs[1]!.fields.sourceUrl], ['', ''], 'emptied by the person');
  assert.deepEqual((await w.service.facts(ART)).facts.properties, properties);
});

test('an address is left whole though a key starts as it does, and one with the key in it is no address', async () => {
  let url = 'https://docs.google.example/document/d/1';
  const w = world([provider('wechat', async () => ({ state: 'draft', remote: { id: '1', url }, url }))]);
  const key = 'google-key-0123456789';
  await w.service.set({ ...mp, target: { ...mp.target, secrets: { appSecret: key } } });
  assert.equal((await send(w, { to: 'mp' })).result?.url, url);
  assert.equal((await w.service.facts(ART)).last.mp?.url, url);
  url = `https://docs.google.example/document/d/1?key=${key}`;
  const run = await send(w, { to: 'mp' });
  assert.deepEqual([run.state, run.result?.url, (await w.service.facts(ART)).last.mp?.url], ['done', undefined, undefined]);
});

test('an artifact confined to a workspace is converted inside its own folder, and nothing stays there', async () => {
  const folder = join(tempDir('open-artifacts-send-confined-'), 'exports');
  const w = world([provider('wechat', draft())], { source: { folder } });
  await w.service.set(mp);
  assert.equal((await send(w, { to: 'mp' })).state, 'done');
  assert.ok((w.exports.at(-1)!.out as string).startsWith(join(realpathSync(dirname(folder)), 'exports', '.send-')));
  await until(() => !existsSync(folder), 5_000);
  mkdirSync(folder);
  assert.equal((await send(w, { to: 'mp' })).state, 'done');
  await until(() => readdirSync(folder).length === 0);
  assert.ok(existsSync(folder), 'one that was there before stays');
});

test('secrets in the key store: a provider gets them, never the references; one the store does not give stops the send', async () => {
  const memory = memoryStore();
  const handed: unknown[] = [];
  const providers = [
    provider('wechat', async (_, ctx) => {
      handed.push({ ...ctx.secrets });
      return { state: 'draft', remote: { id: 'm' } };
    }),
  ];
  const keys = () => new KeyKeeper({ storage: () => 'system', store: () => memory.store });
  const w = world(providers, { options: { keys: keys() } });
  await w.service.set(mp);
  const text = readFileSync(join(w.dir, 'send.json'), 'utf8');
  assert.ok(!text.includes(SECRET) && /"appSecret": "oskey:/.test(text));
  assert.equal((await send(w, { to: 'mp' })).state, 'done');
  assert.deepEqual(handed, [{ appSecret: SECRET }]);
  // Kept when it is left out, and still the same one.
  await w.service.set({ ...mp, target: { ...mp.target, label: 'Mine', secrets: {} } });
  assert.equal((await send(w, { to: 'mp' })).state, 'done');
  assert.deepEqual(handed[1], { appSecret: SECRET });

  memory.state.broken = 'get';
  const later = world(providers, { options: { keys: keys(), files: { targets: join(w.dir, 'send.json'), tokens: join(w.dir, 'send-tokens.json'), records: join(w.dir, 'send') } } });
  const list = await later.service.list();
  assert.equal(list.targets[0]!.ready, false);
  assert.match(list.keys!.problem!, /locked/);
  const run = await send(later, { to: 'mp' }).catch((error: Error) => error);
  assert.match(JSON.stringify(run instanceof Error ? run.message : run.error), /key store did not give/);
  assert.equal(handed.length, 2);
  assert.ok(![w.said(), later.said(), JSON.stringify([list, run])].some((said) => said.includes(SECRET) || /oskey:[0-9a-f]/.test(said)));
});

// ---- a blog or website, which says itself what it takes --------------------------------------------------------------

const micropub = micropubWith({ sourceWaitMs: 5, againMs: 5 });

/** A world with one site as its target `blog`, and that target. */
async function blogWorld(options: FakeMicropubOptions = {}, over: Parameters<typeof world>[1] = {}): Promise<{ w: World; fake: FakeMicropub; blog: { name: string; target: Record<string, unknown> }; kept: () => Record<string, any> }> {
  const fake = await startFakeMicropub(options);
  sites.push(fake);
  const w = world([micropub], over);
  const blog = { name: 'blog', target: { provider: 'micropub', settings: { endpoint: fake.endpoint }, secrets: { token: fake.token } } };
  return { w, fake, blog, kept: () => JSON.parse(readFileSync(join(w.dir, 'send.json'), 'utf8')).targets.blog };
}
const asked = (fake: FakeMicropub): number => fake.asked('/micropub', 'GET').filter((request) => request.query.q === 'config').length;

test('a site describes itself: its name, fields and limits stand over the usual ones, asked once in ten minutes', async () => {
  const { w, fake, blog } = await blogWorld();
  const [view] = (await w.service.set(blog)).list.targets;
  assert.deepEqual([view!.label, view!.ready, view!.drafts, view!.update, view!.leaves, view!.titleMax], ['My blog', true, 'yes', 'replace', 'document', 120]);
  assert.deepEqual(view!.fields.map((field) => field.name), ['digest', 'tags', 'cover', 'slug', 'publish', 'series']);
  await w.service.list();
  assert.equal(asked(fake), 1);
  fake.state.config = { 'open-artifacts': { v: 1, label: 'Renamed' } };
  assert.equal((await w.service.list()).targets[0]!.label, 'My blog');
  assert.deepEqual(await w.service.test({ name: 'blog' }), { ok: true, site: { label: 'Renamed', drafts: 'unknown', mediaHost: new URL(fake.origin).host } });
  assert.equal((await w.service.list()).targets[0]!.label, 'Renamed');
  // A form gives back the name it was shown, which is the site's own and not the person's.
  await w.service.set({ name: 'blog', target: { ...blog.target, label: 'Renamed' } });
  fake.state.config = undefined;
  await w.service.test({ name: 'blog' });
  assert.equal((await w.service.list()).targets[0]!.label, 'My blog');

  const run = await send(w, { to: 'blog', fields: { series: 'notes' } });
  assert.equal(run.state, 'done', JSON.stringify(run.error));
  assert.deepEqual([run.label, run.result!.state], ['My blog', 'draft']);
  const { out: _, tab: __, ...convert } = w.exports.at(-1)!;
  assert.deepEqual(convert, { format: 'article', title: 'A trip', pictures: { types: ['image/png', 'image/jpeg', 'image/webp'], maxBytes: 5 * 1024 * 1024, maxWidth: 2400 }, links: 'keep', look: 'plain', markdown: true, videos: { types: ['video/mp4'], maxBytes: 20 * 1024 * 1024 } });
  const { last } = await w.service.facts(ART);
  assert.deepEqual([last.blog?.title, last.blog?.fields], ['A trip', { series: 'notes' }]);
  assert.equal((await send(w, { to: 'blog', fields: { series: 'notes' } })).result?.state, 'updated');
  assert.deepEqual(w.jobs[1]!.last, { title: 'A trip', fields: { series: 'notes' } });
  assert.ok(!`${w.said()}${JSON.stringify([run, await w.service.list(), await w.service.facts(ART)])}${readFileSync(join(w.dir, 'send', `${ART}.json`), 'utf8')}`.includes(fake.token));
});

test('a site that cannot be read, or is slow, is listed with the usual fields and can still be sent to', async () => {
  const { w, fake, blog } = await blogWorld({ mode: 'wordpress' }, { options: { limits: { describeWaitMs: 50 } } });
  const host = new URL(fake.origin).host;
  fake.fail('/micropub', { error: 'server' }, { status: 503, times: 2 });
  await w.service.set(blog);
  await until(() => fake.requests.length >= 2);
  const [view] = (await w.service.list()).targets;
  assert.deepEqual([view!.label, view!.ready, view!.problem, view!.drafts, view!.fields.length], [host, true, undefined, 'unknown', 5]);
  // It answers again by now, and the send asks it itself.
  assert.equal((await send(w, { to: 'blog' })).result?.state, 'draft');

  const slow = await blogWorld({}, { options: { limits: { describeWaitMs: 50 } } });
  const held = slow.fake.hold('/micropub');
  const { list } = await slow.w.service.set(slow.blog);
  assert.deepEqual([list.targets[0]!.ready, list.targets[0]!.drafts, list.targets[0]!.label], [true, 'unknown', new URL(slow.fake.origin).host]);
  const heard = slow.w.events.length;
  held.release();
  await until(() => slow.w.events.length > heard);
  assert.deepEqual([(await slow.w.service.list()).targets[0]!.label, asked(slow.fake)], ['My blog', 1]);
});

test('a site is not asked before its address and token are there', async () => {
  const { w, fake, blog } = await blogWorld();
  await w.service.set({ name: 'blog', target: { ...blog.target, secrets: { token: '${SEND_TEST_NOT_SET}' } } });
  assert.deepEqual([(await w.service.list()).targets[0]!.ready, fake.requests.length], [false, 0]);
  await assert.rejects(w.service.set({ name: 'other', target: { provider: 'micropub', settings: { endpoint: 'http://blog.example.com/micropub' }, secrets: { token: 'a-token-0123' } } }), code('invalid_request'));
});

test('the host files go to is written by a passed test, never by a request, and goes with the address', async () => {
  const { w, fake, blog, kept } = await blogWorld({ media: 'other' });
  const host = new URL(fake.media.origin).host;
  await w.service.set({ name: 'blog', target: { ...blog.target, mediaHost: host } });
  assert.equal('mediaHost' in kept(), false);
  assert.equal((await send(w, { to: 'blog' })).error?.code, 'invalid_request');
  assert.equal(fake.media.requests.length, 0);

  assert.equal((await w.service.test({ name: 'blog' })).site?.mediaHost, host);
  assert.equal(kept().mediaHost, host);
  assert.equal((await send(w, { to: 'blog' })).state, 'done');
  assert.equal(fake.media.asked('/media').length, 1);
  // A new name is the same place; another address is not.
  await w.service.set({ name: 'blog', target: { ...blog.target, label: 'Mine', mediaHost: 'evil.example' } });
  assert.deepEqual([kept().label, kept().mediaHost], ['Mine', host]);
  await w.service.allowAgent({ name: 'blog', allowed: true });
  assert.equal(kept().mediaHost, host);
  await w.service.set({ name: 'blog', target: { ...blog.target, settings: { endpoint: `${fake.endpoint}?blog=2` } } });
  assert.equal('mediaHost' in kept(), false);

  // Tested in the form, then saved: the person has seen it.
  const target = { ...blog.target, settings: { endpoint: `${fake.endpoint}?blog=3` } };
  assert.equal((await w.service.test({ target })).ok, true);
  await w.service.set({ name: 'blog', target });
  assert.equal(kept().mediaHost, host);
});

test('a field for a new one only is neither missing in an update nor sent with it', async () => {
  const { w, fake, blog } = await blogWorld({ describe: { fields: [{ name: 'series', label: 'Series', type: 'text', required: true, newOnly: true }, { name: 'badge', label: 'Badge', type: 'picture', newOnly: true }] } });
  await w.service.set(blog);
  const missing = await send(w, { to: 'blog' });
  assert.deepEqual([missing.error?.code, missing.error?.data?.field], ['missing_field', 'series']);
  assert.equal((await send(w, { to: 'blog', fields: { series: 'notes', badge: `blob/${BLOB}`, publish: true } })).result?.state, 'created');
  const updated = await send(w, { to: 'blog', fields: { series: 'other', publish: false } });
  assert.equal(updated.result?.state, 'updated', JSON.stringify(updated.error));
  const { previous, fields, last } = w.jobs[1]!;
  assert.ok(previous);
  assert.deepEqual([Object.keys(fields), last], [['digest'], { title: 'A trip', fields: {} }]);
  const change = fake.asked('/micropub', 'POST')[1]!.json;
  // The summary is the document's first words, which nothing keeps: it goes along each time.
  assert.deepEqual([Object.keys(change), Object.keys(change.replace)], [['action', 'url', 'replace'], ['content', 'summary']]);
  // How it was made stays known, for the form of a new one.
  assert.deepEqual((await w.service.facts(ART)).last.blog?.fields, { series: 'notes', badge: `blob/${BLOB}`, publish: true });
});

test('an agent hears when a draft may be public already', async () => {
  const { w, blog } = await blogWorld({ mode: 'wordpress' });
  await w.service.set(blog);
  await w.service.allowAgent({ name: 'blog', allowed: true });
  const answer = JSON.stringify(await w.service.call('docs', { artifact: ART, to: 'blog' }, {}));
  assert.match(answer, /"state":"draft"/);
  assert.match(answer, /The site does not say whether it keeps drafts, so the post may be public already: ask the person to open it and look\./);
});

test('a check of a site: its steps and the post it leaves; other services have none', async () => {
  const { w, fake, blog } = await blogWorld();
  await w.service.set(blog);
  const result = await w.service.check({ name: 'blog' });
  assert.deepEqual([result.ok, result.steps.length, result.url], [true, 10, fake.addressOf([...fake.posts.values()][0]!)], JSON.stringify(result));
  fake.expireTokens();
  const refused = await w.service.check({ name: 'blog' });
  assert.deepEqual([refused.ok, refused.steps.map((step) => [step.id, step.state]), refused.url], [false, [['config', 'fail']], undefined]);

  const silent = await blogWorld({ mode: 'wordpress' });
  await silent.w.service.set(silent.blog);
  const stopped = await silent.w.service.check({ name: 'blog' });
  assert.deepEqual([stopped.ok, stopped.steps.map((step) => step.id), stopped.error?.code], [false, ['config'], 'invalid_request']);
  assert.equal((await silent.w.service.check({ name: 'blog', publish: true })).ok, true);

  const other = world([provider('wechat', draft())]);
  await other.service.set(mp);
  await assert.rejects(other.service.check({ name: 'mp' }), code('unsupported'));
  await assert.rejects(other.service.check({ name: 'nowhere' }), code('not_found'));
});

test('a check has a time limit of its own, and answers what it found until then', async () => {
  const { w, fake, blog } = await blogWorld({}, { options: { limits: { checkMs: 400 } } });
  await w.service.set(blog);
  const held = fake.hold('/media');
  const result = await w.service.check({ name: 'blog' });
  held.release();
  assert.deepEqual([result.ok, result.error?.code, result.steps.map((step) => step.id)], [false, 'timeout', ['config', 'token']]);
});

test('a site that repeats the token in its description and its words gets it shown nowhere', async () => {
  const { w, fake, blog } = await blogWorld();
  fake.state.config = { 'open-artifacts': { v: 1, label: `Blog ${fake.token}`, properties: ['post-status'], fields: [{ name: 'a', label: fake.token, help: `Use ${fake.token}` }] } };
  await w.service.set(blog);
  const tested = await w.service.test({ name: 'blog' });
  fake.fail('/micropub', { error_description: `No ${fake.token}` }, { method: 'POST', status: 400 });
  const run = await send(w, { to: 'blog' });
  assert.equal(run.state, 'failed');
  assert.ok(!`${w.said()}${JSON.stringify([tested, run, await w.service.list(), await w.service.facts(ART)])}`.includes(fake.token));
});

/**
 * Volcengine Ark (Seedance) through the real command against a fake vendor: a task created, asked after until it
 * succeeds, its video downloaded without the key; pictures as data URLs; a failed or expired task; the deadline and a
 * stopped run cancelling the task.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { after, before, test } from 'node:test';
import { commandRequest, errorOf, holdsKey, inputFile, jsonOf, KEY, MP4, PNG, QUICK, resultOf, run, start, startVendor, type FakeVendor, type SeenRequest } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const config = () => ({ provider: 'ark', baseUrl: `${vendor.url}/api/v3` });
const TASKS = '/api/v3/contents/generations/tasks';
const created = { id: 'cgt-2026-abc' };

/** A vendor whose task goes through `statuses`, one a look, then succeeds with a link to the file. */
function task(statuses: string[], end: object = { status: 'succeeded', content: { video_url: '' }, usage: { completion_tokens: 108900 } }) {
  let looks = 0;
  return (seen: SeenRequest) => {
    if (seen.method === 'POST' && seen.url === TASKS) return { body: created };
    if (seen.method === 'GET' && seen.url === `${TASKS}/${created.id}`) {
      const status = statuses[looks++];
      if (status) return { body: { id: created.id, status } };
      const answer = structuredClone(end) as { content?: { video_url: string } };
      if (answer.content && !answer.content.video_url) answer.content.video_url = `${vendor.url}/files/clip.mp4?sig=1`;
      return { body: { id: created.id, ...answer } };
    }
    if (seen.method === 'GET' && seen.url === '/files/clip.mp4?sig=1') return { headers: { 'content-type': 'video/mp4' }, body: MP4 };
    if (seen.method === 'DELETE') return { body: {} };
    return { status: 404, body: { error: { code: 'NotFound', message: 'no such thing' } } };
  };
}

test('video: queued, running, succeeded; the file is downloaded without the key; progress says each status', async () => {
  vendor.answer(task(['queued', 'running', 'running']));
  const ran = await run(commandRequest('video', { prompt: '小猫对着镜头打哈欠', seconds: 6.4, aspect: '16:9' }, config()), QUICK);
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'doubao-seedance-2-0-260128');
  assert.deepEqual(
    result.files.map((f: { path: string; mime: string }) => [basename(f.path), f.mime]),
    [['video-1.mp4', 'video/mp4']],
  );
  assert.deepEqual(new Uint8Array(readFileSync(result.files[0].path)), MP4);
  assert.deepEqual(
    vendor.seen.map((s) => `${s.method} ${s.url}`),
    [`POST ${TASKS}`, `GET ${TASKS}/cgt-2026-abc`, `GET ${TASKS}/cgt-2026-abc`, `GET ${TASKS}/cgt-2026-abc`, `GET ${TASKS}/cgt-2026-abc`, 'GET /files/clip.mp4?sig=1'],
  );
  for (const seen of vendor.seen.slice(0, 5)) assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  assert.equal(vendor.seen[5]!.headers.authorization, undefined, 'the link is downloaded without the key');
  assert.deepEqual(jsonOf(vendor.seen[0]!), {
    model: 'doubao-seedance-2-0-260128',
    content: [{ type: 'text', text: '小猫对着镜头打哈欠' }],
    resolution: '720p',
    ratio: '16:9',
    duration: 6,
    watermark: false,
  });
  const notes = ran.lines.filter((line) => 'progress' in line).map((line) => (line.progress as { note: string }).note);
  assert.deepEqual(
    notes.filter((note) => !note.startsWith('waiting')),
    ['queued', 'running', 'running'],
  );
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
  assert.match(ran.stderr, /108900 tokens/);
});

test('video: the first frame and a reference go as data URLs; draft picks the model and its lowest resolution; silent', async () => {
  vendor.answer(task([]));
  const first = inputFile('first.png', PNG);
  const reference = inputFile('product', PNG);
  const ran = await run(
    commandRequest(
      'video',
      { prompt: 'p', firstFrame: 'first-frame', references: ['reference-1'], size: { w: 1000, h: 1000 }, seconds: 40, quality: 'draft', audio: false },
      { ...config(), video: { models: { draft: 'doubao-seedance-2-6-261215' } } },
      {
        inputs: [
          { name: 'first-frame', path: first, mime: 'image/png' },
          { name: 'reference-1', path: reference, mime: '' },
        ],
        options: { waitSeconds: 60, seed: 11 },
      },
    ),
    QUICK,
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(resultOf(ran).model, 'doubao-seedance-2-6-261215');
  const dataUrl = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;
  // A size wins over the quality: its shorter side (1000) is nearest 1080p. 2.6 makes 4 to 30 s.
  assert.deepEqual(jsonOf(vendor.seen[0]!), {
    seed: 11,
    model: 'doubao-seedance-2-6-261215',
    content: [
      { type: 'text', text: 'p' },
      { type: 'image_url', image_url: { url: dataUrl }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: dataUrl }, role: 'reference_image' },
    ],
    resolution: '1080p',
    ratio: '1:1',
    duration: 30,
    generate_audio: false,
    watermark: false,
  });
});

test('video: with no size, the quality picks the resolution: draft the lowest, standard 720p, high 1080p', async () => {
  for (const [quality, resolution] of [
    ['draft', '480p'],
    ['standard', '720p'],
    ['high', '1080p'],
  ] as const) {
    vendor.answer(task([]));
    const ran = await run(commandRequest('video', { prompt: 'p', quality }, config()), QUICK);
    assert.equal(ran.code, 0, ran.stderr);
    const body = jsonOf(vendor.seen[0]!);
    assert.equal(body.resolution, resolution, quality);
    assert.equal(body.ratio, undefined);
    assert.equal(body.duration, undefined);
  }
});

test('video: two references are more than it takes, and a GIF is not a picture it takes; nothing is sent', async () => {
  vendor.answer(task([]));
  const picture = inputFile('a.png', PNG);
  const two = await run(
    commandRequest('video', { prompt: 'p', references: ['reference-1', 'reference-2'] }, config(), {
      inputs: [
        { name: 'reference-1', path: picture, mime: 'image/png' },
        { name: 'reference-2', path: picture, mime: 'image/png' },
      ],
    }),
  );
  assert.equal(errorOf(two).code, 'unsupported');
  const gif = inputFile('a.gif', new Uint8Array([...Buffer.from('GIF89a'), 1, 0, 1, 0, 0, 0, 0]));
  const ran = await run(commandRequest('video', { prompt: 'p', firstFrame: 'first-frame' }, config(), { inputs: [{ name: 'first-frame', path: gif, mime: 'image/gif' }] }));
  assert.equal(errorOf(ran).code, 'invalid_request');
  assert.match(errorOf(ran).message, /PNG, JPEG or WebP/);
  const unnamed = await run(commandRequest('video', { prompt: 'p', firstFrame: 'first-frame' }, config()));
  assert.equal(errorOf(unnamed).code, 'invalid_request');
  assert.equal(vendor.seen.length, 0);
});

test('video: a failed task keeps the vendor\'s words: sensitive content is refused, a quota is rate_limited; expired is upstream_error', async () => {
  vendor.answer(task(['running'], { status: 'failed', error: { code: 'OutputVideoSensitiveContentDetected', message: `The output video may contain sensitive content. ${KEY}` } }));
  const refused = await run(commandRequest('video', { prompt: 'p' }, config()), QUICK);
  assert.equal(refused.code, 1);
  assert.equal(errorOf(refused).code, 'refused');
  assert.match(errorOf(refused).message, /^Volcengine Ark: The output video may contain sensitive content\./);
  assert.ok(!holdsKey(refused.stdout + refused.stderr));
  vendor.answer(task([], { status: 'failed', error: { code: 'QuotaExceeded', message: 'Daily quota used up.' } }));
  assert.equal(errorOf(await run(commandRequest('video', { prompt: 'p' }, config()), QUICK)).code, 'rate_limited');
  vendor.answer(task(['queued'], { status: 'expired' }));
  assert.deepEqual(errorOf(await run(commandRequest('video', { prompt: 'p' }, config()), QUICK)), { code: 'upstream_error', message: 'Volcengine Ark: the task expired before it was made.' });
});

test('video: a refused key and a bad request are the usual HTTP failures', async () => {
  vendor.answer(() => ({ status: 401, body: { error: { code: 'AuthenticationError', message: `The API key ${KEY} is invalid` } } }));
  const ran = await run(commandRequest('video', { prompt: 'p' }, config()));
  assert.equal(errorOf(ran).code, 'session_expired');
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
  vendor.answer(() => ({ status: 400, body: { error: { code: 'InputTextSensitiveContentDetected', message: 'The request failed because the input text may contain sensitive information.' } } }));
  assert.equal(errorOf(await run(commandRequest('video', { prompt: 'p' }, config()))).code, 'refused');
});

test('video: past options.waitSeconds the task is cancelled and the run says how long it waited', async () => {
  vendor.answer(task(Array.from({ length: 1000 }, () => 'running')));
  const ran = await run(commandRequest('video', { prompt: 'p' }, config(), { options: { waitSeconds: 0.3 } }), QUICK);
  assert.equal(ran.code, 1);
  assert.deepEqual(errorOf(ran), { code: 'upstream_error', message: 'Volcengine Ark: the clip was not ready after 0.3 seconds of waiting; the task was cancelled.' });
  const deletes = vendor.seen.filter((s) => s.method === 'DELETE');
  assert.deepEqual(
    deletes.map((s) => [s.url, s.headers.authorization]),
    [[`${TASKS}/cgt-2026-abc`, `Bearer ${KEY}`]],
  );
  assert.equal('waitSeconds' in jsonOf(vendor.seen[0]!), false, 'the package\'s own option is not sent');
});

test('video: a stopped run deletes the task and answers cancelled', { skip: process.platform === 'win32' ? 'Windows ends a process without a SIGTERM it can handle' : false }, async () => {
  vendor.answer(task(Array.from({ length: 1000 }, () => 'queued')));
  let started!: () => void;
  const polling = new Promise<void>((done) => (started = done));
  const job = start(commandRequest('video', { prompt: 'p' }, config()), QUICK, (line) => {
    if ((line.progress as { note?: string } | undefined)?.note === 'queued') started();
  });
  await polling;
  const at = Date.now();
  job.child.kill('SIGTERM');
  const ran = await job.done;
  assert.ok(Date.now() - at < 1900, 'it ends before the daemon would kill it');
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'cancelled');
  assert.ok(vendor.seen.some((s) => s.method === 'DELETE' && s.url === `${TASKS}/cgt-2026-abc` && s.headers.authorization === `Bearer ${KEY}`));
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileText } from '../src/file-text.ts';

it('aborts a file without a first response at 30 seconds and refuses redirects', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let options!: RequestInit;
  const body = fileText((init) => {
    options = init;
    return new Promise(() => {});
  });
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  t.mock.timers.tick(29_999);
  assert.equal(options.signal?.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(body, { name: 'TimeoutError' });
  assert.equal(options.signal?.aborted, true);
});

function transfer() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }));
  const text = fileText(async () => response);
  return { text, stream };
}

it('renews the idle deadline for actual bytes, even halfway through a character', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { text, stream } = transfer();
  await setImmediate();
  for (const part of new TextEncoder().encode('\u56fe')) {
    t.mock.timers.tick(28_000);
    stream.enqueue(Uint8Array.of(part));
    await setImmediate();
  }
  stream.close();
  assert.equal(await text, '\u56fe');
});

it('times out an idle stream even with empty chunks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { text, stream } = transfer();
  stream.enqueue(Uint8Array.of(97));
  await setImmediate();
  t.mock.timers.tick(29_000);
  stream.enqueue(new Uint8Array());
  await setImmediate();
  t.mock.timers.tick(1_000);
  await assert.rejects(text, { name: 'TimeoutError' });
});

it('ends a slow stream after two minutes in all', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { text, stream } = transfer();
  for (let i = 0; i < 6; i++) {
    stream.enqueue(Uint8Array.of(97));
    await setImmediate();
    t.mock.timers.tick(20_000);
  }
  await assert.rejects(text, { name: 'TimeoutError' });
});

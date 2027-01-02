import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { fetchRetrying } from '../src/services/export/retrying-fetch.ts';

const FILE = 'https://x.test/a.woff2';

type Answer = 'never' | 'drop' | number | { after: number; status: number } | { after: number; drop: true };

/** A server that answers its requests in turn. */
function server(...answers: Answer[]) {
  const requests: Array<{ cache: RequestCache | undefined; signal: AbortSignal }> = [];
  const fetcher = ((_url: string, init: RequestInit = {}) => {
    const body = `answer ${requests.length + 1}`;
    requests.push({ cache: init.cache, signal: init.signal! });
    const answer = answers.shift() ?? 'never';
    return new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      const drop = () => reject(new TypeError('Failed to fetch'));
      if (answer === 'never') return;
      if (answer === 'drop') return drop();
      if (typeof answer === 'number') return resolve(new Response(body, { status: answer }));
      setTimeout(() => ('drop' in answer ? drop() : resolve(new Response(body, { status: answer.status }))), answer.after);
    });
  }) as typeof fetch;
  return { fetcher, requests };
}

/** Lets time pass, with what it sets off in between. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    await settle();
    mock.timers.tick(Math.min(500, left));
  }
  await settle();
}
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('a file that is slow to arrive', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  it('is asked for again beside the first request, and the first answer counts', async () => {
    const { fetcher, requests } = server('never', { after: 1000, status: 200 });
    const file = fetchRetrying(FILE, {}, fetcher);
    await pass(7999);
    assert.equal(requests.length, 1);
    await pass(2000);
    assert.equal(await (await file).text(), 'answer 2');
    assert.deepEqual(requests.map(({ cache }) => cache), [undefined, 'no-store']);
    assert.equal(requests[0]!.signal.aborted, true);
  });

  it('comes from the first request when that is sooner after all', async () => {
    const { fetcher } = server({ after: 9000, status: 200 }, 'never');
    const file = fetchRetrying(FILE, {}, fetcher);
    await pass(9500);
    assert.equal(await (await file).text(), 'answer 1');
  });

  it('is waited for while one of the two may still answer', async () => {
    const { fetcher, requests } = server({ after: 11_000, status: 200 }, 503);
    const file = fetchRetrying(FILE, {}, fetcher);
    await pass(11_500);
    assert.equal(await (await file).text(), 'answer 1');
    assert.equal(requests.length, 2);
  });

  it('cannot be read after twelve seconds', async () => {
    const { fetcher, requests } = server('never', 'never');
    const file = assert.rejects(fetchRetrying(FILE, {}, fetcher), { name: 'TimeoutError' });
    await pass(12_000);
    await file;
    assert.deepEqual(requests.map(({ signal }) => signal.aborted), [true, true]);
  });

  it('is asked for once more after a late failure', async () => {
    const { fetcher, requests } = server({ after: 6000, drop: true }, 200);
    const file = fetchRetrying(FILE, {}, fetcher);
    await pass(6500);
    assert.equal(await (await file).text(), 'answer 2');
    assert.deepEqual(requests.map(({ cache }) => cache), [undefined, 'reload']);
    await pass(6000);
    assert.equal(requests.length, 2);
  });

  it('is given up with the export', async () => {
    const stop = new AbortController();
    const { fetcher, requests } = server('never');
    const file = assert.rejects(fetchRetrying(FILE, { signal: stop.signal }, fetcher), { name: 'AbortError' });
    await pass(1000);
    stop.abort();
    await file;
    await pass(12_000);
    assert.equal(requests.length, 1);
  });
});

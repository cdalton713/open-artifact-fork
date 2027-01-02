/**
 * Tests of the look service with a worker: which drawing it paints next, and
 * what happens to one that nothing shows any more before its turn.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { svgToBase64DataUrl, type ImageElement } from '@openartifactsai/whiteboard-core';
import { hasPendingDrawingLooks, lookRequestKey, paintLooksForExport, requestDrawingLook, retainDrawingLook, startDrawingLooks, type LookRequest } from '../src/services/drawing-looks.ts';
import type { LookJob, LookJobResult } from '../src/services/drawing-look-paint.ts';
import { useDrawingLooks } from '../src/state/drawing-looks.ts';

const jobs: LookJob[] = [];
let answer: (result: LookJobResult) => void = () => undefined;

class LookWorker {
  addEventListener(type: string, listener: (event: { data: LookJobResult }) => void): void {
    if (type === 'message') answer = (data) => listener({ data });
  }
  postMessage(job: LookJob): void {
    jobs.push(job);
  }
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const drawing = (width: number): string => svgToBase64DataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="${String(width)}" height="50" fill="#3b82f6"/></svg>`);
const request = (width: number, rank?: number): LookRequest => ({ src: drawing(width), look: 'marker', scheme: 'light', w: 200, h: 100, scale: 1, ...(rank === undefined ? {} : { rank }) });
/** Widths of the drawings sent to the worker, in order. */
const sent = (): number[] => jobs.map((job) => Number(/rect width="(\d+)"/.exec(job.svg)?.[1]));
async function paintNext(blob: Blob | null = new Blob(['picture'])): Promise<void> {
  answer({ id: jobs.at(-1)!.id, blob });
  await settled();
}

describe('drawings waiting for their look', () => {
  let stop: () => void;
  const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

  beforeEach(() => {
    Object.defineProperty(globalThis, 'Worker', { value: LookWorker, configurable: true });
    jobs.length = 0;
    stop = startDrawingLooks();
  });
  afterEach(async () => {
    stop();
    if (jobs.length > 0) await paintNext(null);
    if (worker) Object.defineProperty(globalThis, 'Worker', worker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  it('paints the one nearest the middle next, and a drawing asked for twice once', async () => {
    const far = requestDrawingLook(request(10, 800));
    void requestDrawingLook(request(20, 300));
    void requestDrawingLook(request(30, 500));
    await settled();
    assert.deepEqual(sent(), [20]);
    const tile = requestDrawingLook(request(10));
    await paintNext();
    assert.deepEqual(sent(), [20, 10]);
    await paintNext();
    assert.equal(await tile, await far);
    assert.deepEqual(sent(), [20, 10, 30]);
    await paintNext();
    assert.equal(hasPendingDrawingLooks(), false);
    assert.equal(useDrawingLooks.getState().painted.size, 3);
  });

  it('does not paint one that left the view before its turn, until it is back', async () => {
    void requestDrawingLook(request(10));
    const { key } = lookRequestKey(request(20));
    const views = [retainDrawingLook(key), retainDrawingLook(key)];
    const waiting = requestDrawingLook(request(20));
    await settled();
    views[0]!();
    assert.equal(hasPendingDrawingLooks(), true);
    views[1]!();
    assert.equal(await waiting, undefined);
    await paintNext();
    assert.deepEqual(sent(), [10]);
    assert.equal(hasPendingDrawingLooks(), false);
    assert.equal(useDrawingLooks.getState().unpaintable.has(key), false);

    const release = retainDrawingLook(key);
    const back = requestDrawingLook(request(20));
    await settled();
    assert.deepEqual(sent(), [10, 20]);
    release();
    await paintNext();
    assert.ok(await back, 'one that has begun is finished');
  });

  it('tells the views which looks cannot be painted', async () => {
    const { key } = lookRequestKey(request(10));
    const failed = requestDrawingLook(request(10));
    await settled();
    await paintNext(null);
    assert.equal(await failed, undefined);
    assert.equal(useDrawingLooks.getState().unpaintable.has(key), true);
    assert.equal(await requestDrawingLook(request(10)), undefined);
    assert.equal(jobs.length, 1);

    const unread = { ...request(10), src: svgToBase64DataUrl('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><thing/></svg>') };
    assert.equal(await requestDrawingLook(unread), undefined);
    assert.equal(useDrawingLooks.getState().unpaintable.has(lookRequestKey(unread).key), true);
  });

  it('lets everything go when the board closes', async () => {
    void requestDrawingLook(request(10));
    const waiting = requestDrawingLook(request(20));
    await settled();
    stop();
    assert.equal(await waiting, undefined);
    assert.equal(hasPendingDrawingLooks(), false);
  });

  it('paints an export in the order of the board, ahead of what is far away', async () => {
    void requestDrawingLook(request(10, 400));
    await settled();
    void requestDrawingLook(request(20, 400));
    const images = [30, 40].map((width): ImageElement => ({ id: `d${String(width)}`, type: 'image', x: 0, y: 0, w: 200, h: 100, src: drawing(width), style: 'marker' }));
    const exported = paintLooksForExport(images, 'light', 1);
    for (let left = 4; left > 0; left--) await paintNext();
    assert.deepEqual(sent(), [10, 30, 40, 20]);
    const { looks, release } = await exported;
    assert.deepEqual([...looks.keys()], ['d30', 'd40']);
    release();
  });
});

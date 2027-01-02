import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildSceneWorkerSource } from '../src/code-frames/scene-worker.ts';
import { cloneData, fillArrayMethods, fillPageMethods } from '../src/lib/missing-methods.ts';

const METHODS = ['findLast', 'findLastIndex', 'at', 'toSorted', 'toReversed', 'toSpliced', 'with'];
const FORGET = METHODS.map((name) => `delete Array.prototype.${name};`).join('');

describe('methods a browser is missing', () => {
  it('are added to its lists, out of sight of for…in', () => {
    const answers: unknown = runInNewContext(`${FORGET}(${fillArrayMethods.toString()})(Array.prototype);
      const list = [3, 1, 2], seen = [];
      for (const key in list) seen.push(key);
      let refused = false;
      try { list.with(3, 0); } catch (error) { refused = error instanceof RangeError; }
      JSON.stringify([list.findLast((n) => n > 1), list.findLastIndex((n) => n > 2), list.findLastIndex((n) => n > 9), list.at(-1), list.at(1),
        list.toSorted(), list.toSorted((a, b) => b - a), list.toReversed(), list.toSpliced(1, 1, 8, 9), list.toSpliced(1), list.with(-1, 7), refused, list, seen]);`);
    assert.deepEqual(JSON.parse(String(answers)), [2, 0, -1, 2, 1, [1, 2, 3], [3, 2, 1], [2, 1, 3], [3, 8, 9, 2], [3], [3, 1, 7], true, [3, 1, 2], ['0', '1', '2']]);
  });

  it('are left as the browser has them', () => {
    const own = METHODS.map((name) => Object.getOwnPropertyDescriptor(Array.prototype, name)?.value as unknown);
    const { structuredClone: clone } = globalThis;
    const { timeout } = AbortSignal;
    fillPageMethods(globalThis);
    assert.deepEqual(METHODS.map((name) => Object.getOwnPropertyDescriptor(Array.prototype, name)?.value as unknown), own);
    assert.equal(globalThis.structuredClone, clone);
    assert.equal(AbortSignal.timeout, timeout);
  });

  it('reach the worker that runs a drawing', () => {
    const source = buildSceneWorkerSource({ width: 100, height: 100, sceneJs: 'self.last = [1, 2, 3].findLast((n) => n < 3); self.sorted = [2, 1].toSorted().join();', frameCode: '', slideId: 'a' });
    const self: { last?: number; sorted?: string } = {};
    runInNewContext(FORGET + source, { self });
    assert.deepEqual([self.last, self.sorted], [2, '1,2']);
  });

  it('give a page a signal that times out', async () => {
    const page = { Array, AbortSignal: {} as Partial<Pick<typeof AbortSignal, 'timeout'>>, structuredClone };
    fillPageMethods(page);
    const signal = page.AbortSignal.timeout!(5);
    assert.equal(signal.aborted, false);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    assert.equal((signal.reason as DOMException).name, 'TimeoutError');
  });
});

describe('a copy of data', () => {
  it('shares nothing with what it was made from', () => {
    const data: { list: unknown[]; when: Date; bytes: Uint8Array; names: Map<string, Set<number>>; self?: unknown } = {
      list: [1, { a: [undefined, null] }], when: new Date(5), bytes: new Uint8Array([1, 2, 3]).subarray(1), names: new Map([['x', new Set([1])]]),
    };
    data.self = data;
    const copy = cloneData(data);
    assert.deepEqual(copy.list, data.list);
    assert.notEqual(copy.list[1], data.list[1]);
    assert.deepEqual([copy.when.getTime(), [...copy.bytes], [...copy.names.get('x')!]], [5, [2, 3], [1]]);
    assert.equal(copy.self, copy);
    assert.throws(() => cloneData({ run: () => 1 }), { name: 'DataCloneError' });
  });
});

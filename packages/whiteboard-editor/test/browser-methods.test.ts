import assert from 'node:assert/strict';
import { it } from 'node:test';
import { provideListCopies, provideTimeout } from '../src/lib/browser-methods.ts';

it('fills only missing methods and leaves them out of enumeration', () => {
  const reverse = () => [];
  const target = { toReversed: reverse };
  assert.deepEqual(provideListCopies(target), ['toSorted', 'toSpliced', 'with']);
  assert.equal(target.toReversed, reverse);
  assert.deepEqual(provideListCopies(target), []);
  assert.deepEqual(Object.keys(target), ['toReversed']);
  for (const name of ['toSorted', 'toSpliced', 'with']) {
    const { writable, configurable } = Object.getOwnPropertyDescriptor(target, name)!;
    assert.equal(writable && configurable, true);
  }
});

it('copies sparse arrays and handles a missing deletion count and negative positions', () => {
  const target: Record<string, (this: number[], ...args: number[]) => number[]> = {};
  provideListCopies(target);
  const base = [4, 2, 7];
  const sparse = new Array<number>(3);
  sparse[2] = 7;
  assert.deepEqual(target.toSorted!.call(base), [2, 4, 7]);
  assert.deepEqual(target.toSpliced!.call(base, 1), [4]);
  assert.deepEqual(target.toSpliced!.call(base), base);
  assert.deepEqual(target.toSpliced!.call(base, 1, 0, 3), [4, 3, 2, 7]);
  assert.deepEqual(target.toReversed!.call(sparse), [7, undefined, undefined]);
  assert.deepEqual(target.with!.call(base, -1, 9), [4, 2, 9]);
  assert.deepEqual(target.with!.call(base, -0.4, 9), [9, 2, 7]);
  assert.throws(() => target.with!.call(base, 3, 9), RangeError);
  assert.deepEqual(base, [4, 2, 7]);
});

it('keeps a native timeout and otherwise aborts asynchronously with TimeoutError', async () => {
  const supplied = { timeout: AbortSignal.timeout };
  provideTimeout(supplied);
  assert.equal(supplied.timeout, AbortSignal.timeout);
  const old: Partial<Pick<typeof AbortSignal, 'timeout'>> = {};
  provideTimeout(old);
  const signal = old.timeout!(1);
  assert.equal(signal.aborted, false);
  await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  assert.equal(signal.reason.name, 'TimeoutError');
});

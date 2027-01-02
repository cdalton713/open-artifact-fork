import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hearOutsiders, type OutsidersHost } from '../src/lib/outsiders.ts';

/** A host whose first answer comes when `answer` or `fail` is called, and whose changes come from `tell`. */
function hostOf() {
  let answer: (outsiders: boolean) => void = () => {};
  let fail: () => void = () => {};
  const listeners = new Set<(outsiders: boolean) => void>();
  const first = new Promise<boolean>((resolve, reject) => {
    answer = resolve;
    fail = () => reject(new Error('offline'));
  });
  const host: OutsidersHost = {
    outsiders: () => first,
    onOutsiders: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, listeners, answer: (outsiders: boolean) => answer(outsiders), fail: () => fail(), tell: (outsiders: boolean) => listeners.forEach((listener) => listener(outsiders)) };
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('whether people from outside can open the board', () => {
  it('is not known until the host answers, then follows it', async () => {
    const { host, listeners, answer, tell } = hostOf();
    const heard: (boolean | undefined)[] = [];
    const stop = hearOutsiders(host, (outsiders) => heard.push(outsiders));
    assert.deepEqual(heard, [undefined]);
    answer(false);
    await settled();
    tell(true);
    assert.deepEqual(heard, [undefined, false, true]);
    stop();
    assert.deepEqual(heard, [undefined, false, true, false]);
    assert.equal(listeners.size, 0);
  });

  it('drops an answer older than a change', async () => {
    const { host, answer, tell } = hostOf();
    const heard: (boolean | undefined)[] = [];
    hearOutsiders(host, (outsiders) => heard.push(outsiders));
    tell(true);
    answer(false);
    await settled();
    assert.deepEqual(heard, [undefined, true]);
  });

  it('stays unknown when the answer fails', async () => {
    const { host, fail } = hostOf();
    const heard: (boolean | undefined)[] = [];
    hearOutsiders(host, (outsiders) => heard.push(outsiders));
    fail();
    await settled();
    assert.deepEqual(heard, [undefined]);
  });

  it('says nothing after it stopped, or for a host that cannot tell', async () => {
    const { host, answer } = hostOf();
    const heard: (boolean | undefined)[] = [];
    const stop = hearOutsiders(host, (outsiders) => heard.push(outsiders));
    stop();
    answer(true);
    await settled();
    assert.deepEqual(heard, [undefined, false]);
    heard.length = 0;
    hearOutsiders({}, (outsiders) => heard.push(outsiders))();
    hearOutsiders(undefined, (outsiders) => heard.push(outsiders))();
    assert.deepEqual(heard, []);
  });
});

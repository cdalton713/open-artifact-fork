import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPaintQueue, distanceFromCenter } from '../src/lib/paint-queue.ts';

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A queue whose paintings last until `finish` is called for them. */
function studio() {
  const queue = createPaintQueue<string>();
  const begun: string[] = [];
  const ends = new Map<string, (error?: Error) => void>();
  const paint = (key: string) => (): Promise<string> =>
    new Promise((resolve, reject) => {
      begun.push(key);
      ends.set(key, (error) => (error === undefined ? resolve(`${key} painted`) : reject(error)));
    });
  return {
    queue,
    begun,
    add: (key: string, rank: number) => queue.add(key, rank, paint(key)),
    async finish(key: string, error?: Error) {
      ends.get(key)?.(error);
      await settled();
    },
  };
}

describe('paintings in a queue', () => {
  it('paints one at a time, the nearest first, whatever was asked for first', async () => {
    const { add, begun, finish } = studio();
    const all = [add('far', 900), add('near', 10), add('middle', 300), add('middle too', 300)];
    await settled();
    assert.deepEqual(begun, ['near']);
    all.push(add('nearer', 5));
    await finish('near');
    assert.deepEqual(begun, ['near', 'nearer']);
    for (const key of ['nearer', 'middle', 'middle too', 'far']) await finish(key);
    assert.deepEqual(begun, ['near', 'nearer', 'middle', 'middle too', 'far']);
    assert.deepEqual(await Promise.all(all), ['far painted', 'near painted', 'middle painted', 'middle too painted', 'nearer painted']);
  });

  it('moves a waiting one ahead, never back', async () => {
    const { queue, add, begun, finish } = studio();
    void add('a', 1);
    await settled();
    void add('b', 20);
    void add('c', 30);
    queue.hurry('c', 15);
    queue.hurry('b', 40);
    await finish('a');
    assert.equal(begun.at(-1), 'c');
    await finish('c');
    assert.equal(begun.at(-1), 'b');
  });

  it('never begins one that was taken back, and lets one that has begun finish', async () => {
    const { queue, add, begun, finish } = studio();
    const first = add('a', 0);
    const second = add('b', 1);
    await settled();
    assert.equal(queue.drop('a'), false);
    assert.equal(queue.drop('b'), true);
    assert.equal(await second, undefined);
    await finish('a');
    assert.equal(await first, 'a painted');
    assert.deepEqual(begun, ['a']);
    const again = add('b', 1);
    await settled();
    await finish('b');
    assert.equal(await again, 'b painted');
  });

  it('goes on after one that failed', async () => {
    const { add, finish } = studio();
    const broken = add('a', 0);
    const fine = add('b', 1);
    await settled();
    const refused = assert.rejects(broken, /no canvas/);
    await finish('a', new Error('no canvas'));
    await refused;
    await finish('b');
    assert.equal(await fine, 'b painted');
  });

  it('takes back everything waiting at once', async () => {
    const { queue, add, begun, finish } = studio();
    void add('a', 0);
    await settled();
    const waiting = [add('b', 1), add('c', 2)];
    queue.clear();
    assert.deepEqual(await Promise.all(waiting), [undefined, undefined]);
    await finish('a');
    assert.deepEqual(begun, ['a']);
  });
});

it('ranks by the distance between the middles of a box and the window', () => {
  const windowSize = { width: 1000, height: 600 };
  assert.equal(distanceFromCenter({ left: 400, top: 250, width: 200, height: 100 }, windowSize), 0);
  assert.equal(distanceFromCenter({ left: 430, top: 290, width: 200, height: 100 }, windowSize), 50);
  assert.equal(distanceFromCenter({ left: -300, top: 250, width: 200, height: 100 }, windowSize), 700);
});

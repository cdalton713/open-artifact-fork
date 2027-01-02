import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { usePrint, watchPrinting, withPicture } from '../src/preview/print.ts';

const MIB = 1024 * 1024;

describe('printing the page', () => {
  it('is on from beforeprint to afterprint', () => {
    const page = new EventTarget();
    const stop = watchPrinting(page);
    const active = () => usePrint.getState().active;
    page.dispatchEvent(new Event('beforeprint'));
    assert.equal(active(), true);
    usePrint.setState({ loading: { sources: new Set(['logo']), bytes: 512 } });
    page.dispatchEvent(new Event('pointerdown'));
    assert.equal(active(), true, 'an event made by a script does not wait for the next input');
    page.dispatchEvent(new Event('afterprint'));
    assert.equal(active(), false);
    assert.equal(usePrint.getState().loading.sources.size, 0);
    page.dispatchEvent(new Event('beforeprint'));
    stop();
    assert.equal(active(), false);
    page.dispatchEvent(new Event('beforeprint'));
    assert.equal(active(), false);
  });

  it('ends at the next input after the browser\u2019s own print', () => {
    const page = new EventTarget();
    const stop = watchPrinting(page);
    for (const kind of ['pointerdown', 'keydown', 'wheel']) {
      const print = new Event('beforeprint');
      Object.defineProperty(print, 'isTrusted', { value: true });
      page.dispatchEvent(print);
      assert.equal(usePrint.getState().active, true, kind);
      page.dispatchEvent(new Event(kind));
      assert.equal(usePrint.getState().active, false, kind);
    }
    stop();
  });

  it('loads pictures up to 32 MiB, one of unknown size counting as 4', () => {
    const load = (sizes: (number | undefined)[]) => sizes.reduce(
      (loading, bytes, i) => withPicture(loading, { source: `${i}`, bytes }), { sources: new Set<string>() as ReadonlySet<string>, bytes: 0 });
    assert.equal(load(Array(9).fill(undefined)).sources.size, 8);
    assert.equal(load(Array(9).fill(0)).sources.size, 8);
    assert.deepEqual([...load([20 * MIB, 13 * MIB, 12 * MIB, 1]).sources], ['0', '2'], 'exactly the budget fits; past it a picture waits');
    const once = withPicture({ sources: new Set(['a']), bytes: 5 }, { source: 'a', bytes: 5 });
    assert.equal(once.bytes, 5, 'the same picture counts once');
  });
});

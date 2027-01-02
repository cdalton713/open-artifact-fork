import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { combineCopies, forgetCopies, parseRecovery, recoveryPrefix, type Known, type StoredCopy } from '../src/lib/recovery-copy.ts';

describe('recovery copies', () => {
  it('rejects unreadable and newer copies without trusting their slide ids', () => {
    const sample = { at: 2, slides: { a: 'a' } };
    for (const value of [null, 4, [], { ...sample, at: NaN }, { ...sample, v: 2 }, { ...sample, index: {} },
      { ...sample, bases: { a: false } }, { ...sample, slides: { constructor: '' } }, { ...sample, slides: { '../x': 'x' } }]) {
      assert.equal(parseRecovery(value), null);
    }
    assert.deepEqual(parseRecovery(sample), sample);
  });

  it('chooses the newest edit or deletion separately for each slide and the outline', () => {
    const first = { key: 'a', value: { at: 1, slides: { a: 'A', b: 'B' }, bases: { b: 'old' }, index: '1', outlineBase: null } };
    const second = { key: 'b', value: { at: 2, slides: { c: 'C', b: null }, bases: { b: 'new' } } };
    const third = { key: 'c', value: { at: 3, slides: {}, index: '3', outlineBase: '2' } };
    assert.deepEqual(combineCopies([second, first, third]).offer, {
      at: 3, slides: { a: 'A', b: null, c: 'C' }, bases: { b: 'new' }, index: '3', outlineBase: '2',
    });
    assert.deepEqual(combineCopies([]), { offer: null, later: [] });
  });

  it('isolates equal paths belonging to different hosts and viewers', () => {
    assert.notEqual(recoveryPrefix('a:b', 'c'), recoveryPrefix('a', 'b:c'));
    assert.notEqual(recoveryPrefix('a', 'c'), recoveryPrefix('a', 'd'));
  });
});

describe('an earlier copy behind a newer one', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const kept = new Map<string, string>();
  const slides = (text: string): Known => ({ slide: (_, other) => other === text, index: () => false });
  const save = (key: string, value: StoredCopy['value']): void => void kept.set(key, JSON.stringify(value));
  const stored = (): StoredCopy[] => [...kept].map(([key, text]) => ({ key, value: JSON.parse(text) as StoredCopy['value'] }));

  beforeEach(() => {
    kept.clear();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, text: string) => void kept.set(key, text), removeItem: (key: string) => void kept.delete(key) };
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  });
  afterEach(() => {
    if (real) Object.defineProperty(globalThis, 'localStorage', real);
  });

  it('is offered at the visit after the newer one was answered', () => {
    save('first', { at: 1, slides: { a: 'Old', b: 'B' }, bases: { a: 'Base', b: 'Was' }, index: '{}' });
    save('second', { at: 2, slides: { a: 'New' }, bases: { a: 'Base' } });
    const now = stored();
    const { offer, later } = combineCopies(now, slides('Base'));
    assert.deepEqual(offer?.slides, { a: 'New', b: 'B' });
    assert.equal(offer?.index, '{}');
    forgetCopies(now, later);
    assert.deepEqual(stored(), [{ key: 'first', value: { at: 1, slides: { a: 'Old' }, bases: { a: 'Base' } } }]);
    const next = stored();
    const then = combineCopies(next, slides('New'));
    assert.deepEqual(then.offer, { at: 1, slides: { a: 'Old' }, bases: { a: 'Base' } });
    forgetCopies(next, then.later);
    assert.deepEqual(stored(), []);
  });

  it('is passed over when the slide reads so already, or when the newer one says the same', () => {
    save('first', { at: 1, slides: { a: 'Old' } });
    save('second', { at: 2, slides: { a: 'New' } });
    assert.deepEqual(combineCopies(stored(), slides('Old')), { offer: { at: 2, slides: { a: 'New' }, bases: {} }, later: [] });
    assert.deepEqual(combineCopies(stored(), slides('New')), { offer: { at: 1, slides: { a: 'Old' }, bases: {} }, later: [] });
    save('first', { at: 1, slides: { a: 'New' } });
    assert.deepEqual(combineCopies(stored(), slides('Base')).later, []);
  });

  it('stays while newer work was written over it, and keeps no earlier deletion or outline', () => {
    save('first', { at: 1, slides: { a: null }, index: '1' });
    save('second', { at: 2, slides: { a: 'New' }, index: '2' });
    const now = stored();
    const { later } = combineCopies(now);
    assert.deepEqual(later, []);
    save('second', { at: 3, slides: { a: 'Newer' } });
    forgetCopies(now, later);
    assert.deepEqual(stored(), [{ key: 'second', value: { at: 3, slides: { a: 'Newer' } } }]);
  });
});

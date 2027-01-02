import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { lastSeen } from '../src/last-seen.ts';

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  } as Storage;
}

const pageAt = (search: string, top: boolean) => {
  const shell = { } as { top?: unknown };
  shell.top = top ? shell : {};
  Object.assign(globalThis, { window: { parent: shell, top: shell.top }, location: { search } });
};

describe('what a person last had open', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { location?: unknown }).location;
  });

  it('is kept for one kind of place in one artifact', () => {
    const storage = memory();
    lastSeen('tab', 'a', () => storage).keep('appendix');
    assert.equal(lastSeen('tab', 'a', () => storage).read(), 'appendix');
    assert.equal(lastSeen('page', 'a', () => storage).read(), null);
    assert.equal(lastSeen('tab', 'b', () => storage).read(), null);
  });

  it('is not kept without a scope, or when storage is refused', () => {
    const none = lastSeen('tab', null, memory);
    none.keep('appendix');
    assert.equal(none.read(), null);
    const refused = lastSeen('tab', 'a', () => { throw new Error('denied'); });
    refused.keep('appendix');
    assert.equal(refused.read(), null);
  });

  it('is neither read nor kept by an editor inside a card on another page', () => {
    const storage = memory();
    lastSeen('page', 'a', () => storage).keep('review');
    pageAt('', false);
    assert.equal(lastSeen('page', 'a', () => storage).read(), null);
    lastSeen('page', 'a', () => storage).keep('print');
    pageAt('', true);
    assert.equal(lastSeen('page', 'a', () => storage).read(), 'review');
  });
});

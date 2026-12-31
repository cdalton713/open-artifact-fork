/** Single-key shortcuts are on until someone turns them off, and the choice is kept. */

import assert from 'node:assert/strict';
import { it } from 'node:test';

const KEY = 'open-artifacts-whiteboard-letter-keys';

/** The preferences as a page opened with `stored` in its storage reads them. */
async function opened(stored: string | null) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const items = new Map<string, string>(stored === null ? [] : [[KEY, stored]]);
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    const page = `../src/state/preferences.ts?stored=${stored}`;
    const { usePreferences } = (await import(page)) as typeof import('../src/state/preferences.ts');
    const on = usePreferences.getState().letterKeys;
    usePreferences.getState().setLetterKeys(!on);
    return { on, kept: items.get(KEY) };
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

it('has single-key shortcuts on for someone who never chose', async () => {
  assert.deepEqual(await opened(null), { on: true, kept: '0' });
});

it('keeps them off for someone who turned them off, and on for someone who turned them on', async () => {
  assert.equal((await opened('0')).on, false);
  assert.equal((await opened('1')).on, true);
});

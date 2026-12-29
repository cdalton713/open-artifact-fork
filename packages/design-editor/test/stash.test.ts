import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildStash, recoverStash, readStash, STASH_KEEP_MS, stashDiff, stashPrompt } from '../src/lib/stash.ts';

const NOW = 1_700_000_000_000;

describe('unsaved-edit stash', () => {
  const input = {
    title: 'Landing',
    canvasText: '{"v":1,"a":2}',
    canvasSavedText: '{"v":1}',
    boards: { 'A.dc.html': { source: 'A2', saved: 'A1' }, 'B.dc.html': { source: 'B', saved: 'B' }, 'C.dc.html': { source: null, saved: 'C' } },
  };

  it('copies only what differs from the saved files', () => {
    assert.deepEqual(buildStash(input, NOW), { v: 1, at: NOW, title: 'Landing', canvas: '{"v":1,"a":2}', boards: { 'A.dc.html': 'A2' } });
    assert.equal(buildStash({ ...input, canvasText: input.canvasSavedText, boards: { 'B.dc.html': { source: 'B', saved: 'B' } } }, NOW), null);
  });

  it('replays a local deletion and a default change without losing new notes or text', () => {
    const canvas = (ids: string[]) => JSON.stringify({ v: 1, notes: Object.fromEntries(ids.map(id => [id, { text: id, x: 1, y: 2 }])) });
    const art = (label: string, x: number) => '<x-dc><p>' + label + '</p></x-dc><script data-dc-script data-props=\'{"x":{"default":' + x + '}}\'></script>';
    const stash = buildStash({
      title: 'A', canvasText: canvas([]), canvasSavedText: canvas(['before']),
      boards: { 'A.dc.html': { source: art('Oak', 7), saved: art('Oak', 1) } },
    }, NOW, { keepBase: true })!;
    const result = recoverStash(readStash(JSON.parse(JSON.stringify(stash)))!, {
      canvasText: canvas(['before', 'after']), boards: { 'A.dc.html': art('Ash', 1) },
    });
    assert.deepEqual(Object.keys(JSON.parse(result.canvas!).notes), ['after']);
    assert.equal(result.boards['A.dc.html'], art('Ash', 7));
    assert.equal(stashDiff(stash, { canvasText: result.canvas!, boards: result.boards }, NOW), null);
  });

  it('keeps the undo of an in-flight save until its outcome is known', () => {
    const stash = buildStash({ title: 'A', canvasText: '{}', canvasSavedText: '{}',
      boards: { a: { source: 'before', saved: 'before' } } }, NOW, { keepBase: true, sending: { a: 'sent' } })!;
    assert.equal(stashDiff(stash, { canvasText: '{}', boards: { a: 'before' } }, NOW), null);
    assert.deepEqual(stashDiff(stash, { canvasText: '{}', boards: { a: 'sent' } }, NOW), { canvas: false, boards: ['a'] });
    assert.equal(recoverStash(stash, { canvasText: '{}', boards: { a: 'sent' } }).boards.a, 'before');
  });

  it('undo while a layout save is in transit keeps another person\u2019s additions', () => {
    const layout = (x: number, extra = false) => JSON.stringify({
      v: 1, boards: { a: { x, y: 0, w: 360, h: 240 } }, notes: extra ? { one: { x: 0, y: 1, text: 'added' } } : {},
    });
    const before = layout(1);
    const stash = buildStash({
      title: 'Example', canvasText: before, canvasSavedText: before,
      boards: { a: { source: 'content', saved: 'content' } },
    }, NOW, { keepBase: true, sendingCanvas: layout(80), restored: ['a'] })!;
    const later = readStash(JSON.parse(JSON.stringify(stash)))!;
    const result = recoverStash(later, { canvasText: layout(80, true), boards: { a: null } });
    assert.equal(JSON.parse(result.canvas!).boards.a.x, 1);
    assert.equal(JSON.parse(result.canvas!).notes.one.text, 'added');
    assert.equal(result.boards.a, 'content');
    const elsewhere = recoverStash(later, { canvasText: layout(45), boards: {} });
    assert.equal(JSON.parse(elsewhere.canvas!).boards.a.x, 45);
  });

  it('validates what it reads back', () => {
    const stash = buildStash(input, NOW)!;
    assert.deepEqual(readStash(JSON.parse(JSON.stringify(stash))), stash);
    assert.equal(readStash({ v: 2, at: 1, boards: {} }), null);
    assert.equal(readStash({ v: 1, at: 1, boards: { a: 3 } }), null);
    assert.equal(readStash('nope'), null);
  });

  it('offers a stash only when it would change the loaded design', () => {
    const stash = buildStash(input, NOW)!;
    assert.deepEqual(stashDiff(stash, { canvasText: '{"v":1}', boards: { 'A.dc.html': 'A1' } }, NOW + 1000), { canvas: true, boards: ['A.dc.html'] });
    // Saved after all (same JSON, other spacing / key order).
    assert.equal(stashDiff(stash, { canvasText: '{ "a": 2, "v": 1 }', boards: { 'A.dc.html': 'A2' } }, NOW), null);
    // Too old.
    assert.equal(stashDiff(stash, { canvasText: '{}', boards: {} }, NOW + STASH_KEEP_MS + 1), null);
  });

  it('asks about the artboard or the design', () => {
    const title = (path: string) => path.replace('.dc.html', '');
    assert.equal(stashPrompt({ canvas: false, boards: ['A.dc.html'] }, 'Landing', title), 'Restore your unsaved changes to A?');
    assert.equal(stashPrompt({ canvas: true, boards: ['A.dc.html'] }, 'Landing', title), 'Restore your unsaved changes to Landing?');
    assert.equal(stashPrompt({ canvas: true, boards: [] }, '', title), 'Restore your unsaved changes to this design?');
  });
});

describe('stash storage', () => {
  it('is kept by the artifact and its viewer in the Shell: the page has another address after a restart', async () => {
    const { stashKey } = await import('../src/lib/stash.ts');
    assert.equal(stashKey('art_x', 'u1', '/design/before/'), stashKey('art_x', 'u1', '/design/after/'));
    assert.notEqual(stashKey('art_x', 'u1', '/design/t/'), stashKey('art_x', 'u2', '/design/t/'));
    assert.equal(stashKey(null, 'u1', '/design/t/'), 'open-artifacts-design:recovery:/design/t/');
  });

  it('round-trips through a Storage and survives a throwing one', async () => {
    const { stashStorage } = await import('../src/lib/stash.ts');
    const map = new Map<string, string>();
    const fake = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) } as unknown as Storage;
    const store = stashStorage('k', () => fake);
    const stash = { v: 1 as const, at: NOW, title: 'T', boards: { 'A.dc.html': 'x' } };
    store.write(stash);
    assert.deepEqual(store.read(), stash);
    store.write(null);
    assert.equal(store.read(), null);
    const broken = stashStorage('k', () => {
      throw new Error('blocked');
    });
    broken.write(stash);
    assert.equal(broken.read(), null);
  });
});

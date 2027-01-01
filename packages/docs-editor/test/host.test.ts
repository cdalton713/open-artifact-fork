// What a page that shows the doc inside itself asks of it, and what the doc tells that page.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { type DocTold, TELL_MS, docTold, hearHost, hostAsk, savedState, tellWhenChanged, useHost } from '../src/app/host.ts';

const ONE = 'a5c269d4-60e4';
const TWO = 'b1f0c2d3-71a5';

describe('what the page asks', () => {
  beforeEach(() => useHost.setState({ tab: null, writing: false }));

  it('reads a tab id and the writing tools, and nothing else', () => {
    assert.deepEqual(hostAsk({ tab: ONE, tools: 'writing' }), { tab: ONE, writing: true });
    assert.deepEqual(hostAsk({ tab: `file/${ONE}` }), { tab: ONE, writing: false });
    for (const input of [null, undefined, 'x', 3, [], [{ tab: ONE }], { tab: 'Chapter one' }, { tab: 7, tools: true }, { tools: 'all' }]) {
      assert.deepEqual(hostAsk(input), { tab: null, writing: false }, JSON.stringify(input));
    }
  });

  it('opens the tab an input names, and again only when the input names another', () => {
    const shown: string[] = [];
    const show = (tab: string) => shown.push(tab);
    hearHost({ tab: ONE }, show);
    // The Shell says the last input again after each load, and may say one twice.
    hearHost({ tab: ONE }, show);
    hearHost({ tab: ONE, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE]);
    assert.deepEqual(useHost.getState(), { tab: ONE, writing: true });
    hearHost({ tab: TWO, tools: 'writing' }, show);
    hearHost({ tab: ONE, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE, TWO, ONE]);
  });

  it('keeps the tab shown when an input names none, and gives the tab list back', () => {
    const shown: string[] = [];
    hearHost({ tab: ONE }, tab => shown.push(tab));
    hearHost({}, tab => shown.push(tab));
    hearHost(null, tab => shown.push(tab));
    assert.deepEqual(shown, [ONE]);
    assert.equal(useHost.getState().tab, null);
  });
});

describe('what the doc tells', () => {
  it('says saved only when nothing waits: the worst of the open tabs’ states', () => {
    assert.equal(savedState({}, true), 'saved');
    assert.equal(savedState({ a: 'saved', b: 'saving' }, true), 'saving');
    assert.equal(savedState({ a: 'syncing' }, true), 'saving');
    assert.equal(savedState({ a: 'saving', b: 'unsaved' }, true), 'unsaved');
    assert.equal(savedState({ a: 'reconnecting', b: 'saving' }, true), 'reconnecting');
    assert.equal(savedState({ a: 'stopped', b: 'unsaved' }, true), 'stopped');
    assert.equal(savedState({ a: 'saved' }, false), 'readonly');
  });

  it('adds the tab shown to the others for the whole doc, and says null until the others are counted', () => {
    assert.deepEqual(docTold({ tab: ONE, words: 120, others: 880, rev: 7, state: 'saved' }), { tab: ONE, words: 120, documentWords: 1000, rev: 7, saved: true, state: 'saved' });
    assert.deepEqual(docTold({ tab: ONE, words: 120, others: null, rev: 7, state: 'saving' }), { tab: ONE, words: 120, documentWords: null, rev: 7, saved: false, state: 'saving' });
    assert.equal(docTold({ tab: ONE, words: 0, others: 0, rev: 1, state: 'readonly' }).saved, true);
  });

  it('tells at once, then a moment after a change, and only what differs from what it told last', () => {
    const told: DocTold[] = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    let now: DocTold | null = null;
    const changed = tellWhenChanged(() => now, said => told.push(said.doc), (run, ms) => timers.push({ run, ms }));
    const pass = () => timers.splice(0).forEach(timer => timer.run());
    // Nothing to tell before a tab shows.
    assert.equal(told.length, 0);
    now = docTold({ tab: ONE, words: 1, others: null, rev: 1, state: 'saved' });
    changed();
    changed();
    changed();
    assert.deepEqual(timers.map(timer => timer.ms), [TELL_MS]);
    pass();
    assert.equal(told.length, 1);
    // The same facts again are not told twice.
    changed();
    pass();
    assert.equal(told.length, 1);
    now = { ...now, words: 2, state: 'saving', saved: false };
    changed();
    now = { ...now, words: 3 };
    pass();
    assert.deepEqual(told.map(each => each.words), [1, 3]);
  });
});

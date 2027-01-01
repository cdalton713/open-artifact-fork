// What a page that shows the doc inside itself asks of it, and what the doc tells that page.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ASK_MARK_MAX, type DocTold, TELL_MS, docTold, hearHost, hostAsk, missingTab, savedState, tellWhenChanged, useHost } from '../src/app/host.ts';

const ONE = 'a5c269d4-60e4';
const TWO = 'b1f0c2d3-71a5';

describe('what the page asks', () => {
  beforeEach(() => useHost.setState({ tab: null, unknown: null, writing: false, askAgent: true, ask: null }));

  it('reads a tab id and the writing tools, and nothing else', () => {
    assert.deepEqual(hostAsk({ tab: ONE, tools: 'writing' }), { tab: ONE, unknown: null, writing: true, askAgent: true, ask: null });
    assert.deepEqual(hostAsk({ tab: `file/${ONE}` }), { tab: ONE, unknown: null, writing: false, askAgent: true, ask: null });
    assert.deepEqual(hostAsk({ tab: 'Chapter one' }), { tab: null, unknown: 'Chapter one', writing: false, askAgent: true, ask: null });
    for (const input of [null, undefined, 'x', 3, [], [{ tab: ONE }], { tab: '' }, { tab: 7, tools: true }, { tools: 'all' }]) {
      assert.deepEqual(hostAsk(input), { tab: null, unknown: null, writing: false, askAgent: true, ask: null }, JSON.stringify(input));
    }
  });

  it('keeps Ask Agent unless the page says it asks the agent itself', () => {
    assert.equal(hostAsk({}).askAgent, true);
    assert.equal(hostAsk({ askAgent: false }).askAgent, false);
    for (const askAgent of [true, 0, 'no', null, 'false']) assert.equal(hostAsk({ askAgent }).askAgent, true, JSON.stringify(askAgent));
  });

  it('reads the page’s mark for an asking: a short string or a whole number', () => {
    assert.equal(hostAsk({ ask: 'chapter-2' }).ask, 'chapter-2');
    assert.equal(hostAsk({ ask: 0 }).ask, 0);
    assert.equal(hostAsk({ ask: 'x'.repeat(ASK_MARK_MAX) }).ask, 'x'.repeat(ASK_MARK_MAX));
    for (const ask of ['', 'x'.repeat(ASK_MARK_MAX + 1), 1.5, Number.NaN, true, null, {}, [1]]) assert.equal(hostAsk({ ask }).ask, null, JSON.stringify(ask));
  });

  it('opens the tab an input names, and again only when the input names another', () => {
    const shown: string[] = [];
    const show = (tab: string) => shown.push(tab);
    hearHost({ tab: ONE }, show);
    // The Shell says the last input again after each load, and may say one twice.
    hearHost({ tab: ONE }, show);
    hearHost({ tab: ONE, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE]);
    assert.deepEqual(useHost.getState(), { tab: ONE, unknown: null, writing: true, askAgent: true, ask: null });
    hearHost({ tab: TWO, tools: 'writing' }, show);
    hearHost({ tab: ONE, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE, TWO, ONE]);
  });

  it('opens the tab again for an input with another mark, and not for the same mark said again', () => {
    const shown: string[] = [];
    const show = (tab: string) => shown.push(tab);
    hearHost({ tab: ONE, ask: 1 }, show);
    hearHost({ tab: ONE, ask: 1 }, show);
    hearHost({ tab: ONE, ask: 1, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE]);
    // The person followed a link to another tab since; the page asks for its tab once more.
    hearHost({ tab: ONE, ask: 2, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE, ONE]);
    assert.equal(useHost.getState().ask, 2);
    // A mark taken away is no new asking.
    hearHost({ tab: ONE, tools: 'writing' }, show);
    assert.deepEqual(shown, [ONE, ONE]);
    assert.equal(useHost.getState().ask, null);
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
    assert.deepEqual(docTold({ tab: ONE, words: 120, others: 880, rev: 7, state: 'saved' }), { tab: ONE, words: 120, documentWords: 1000, punctuation: 0, documentPunctuation: 0, rev: 7, saved: true, state: 'saved' });
    assert.deepEqual(docTold({ tab: ONE, words: 120, punctuation: 20, others: { words: 880, punctuation: 100 }, rev: 7, state: 'saved' }), { tab: ONE, words: 120, documentWords: 1000, punctuation: 20, documentPunctuation: 120, rev: 7, saved: true, state: 'saved' });
    assert.deepEqual(docTold({ tab: ONE, words: 120, others: null, rev: 7, state: 'saving' }), { tab: ONE, words: 120, documentWords: null, punctuation: 0, documentPunctuation: null, rev: 7, saved: false, state: 'saving' });
    assert.equal(docTold({ tab: ONE, words: 0, others: 0, rev: 1, state: 'readonly' }).saved, true);
  });

  it('says the page’s mark back, and the tab asked for that the doc does not have', () => {
    const facts = { tab: ONE, words: 1, others: 0, rev: 1, state: 'saved' as const };
    assert.deepEqual(Object.keys(docTold({ ...facts, asked: null, missing: null })), ['tab', 'words', 'documentWords', 'punctuation', 'documentPunctuation', 'rev', 'saved', 'state']);
    assert.equal(docTold({ ...facts, asked: 0 }).asked, 0);
    assert.equal(docTold({ ...facts, asked: 'c2', missing: TWO }).missing, TWO);
    assert.equal(missingTab({ tab: TWO, unknown: null }, [{ id: ONE }]), TWO);
    assert.equal(missingTab({ tab: ONE, unknown: null }, [{ id: ONE }]), null);
    assert.equal(missingTab({ tab: null, unknown: null }, [{ id: ONE }]), null);
    assert.equal(missingTab(hostAsk({ tab: 'no-such-tab' }), [{ id: ONE }]), 'no-such-tab');
  });

  it('tells again when only the mark or the missing tab changed', () => {
    const told: { doc: DocTold }[] = [];
    let now: DocTold = docTold({ tab: ONE, words: 1, others: 0, rev: 1, state: 'saved' });
    const runs: (() => void)[] = [];
    const changed = tellWhenChanged(() => now, each => told.push(each), run => runs.push(run));
    now = { ...now, asked: 2 };
    changed();
    runs.shift()!();
    now = { ...now, missing: TWO };
    changed();
    runs.shift()!();
    assert.deepEqual(told.map(each => [each.doc.asked, each.doc.missing]), [[undefined, undefined], [2, undefined], [2, TWO]]);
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

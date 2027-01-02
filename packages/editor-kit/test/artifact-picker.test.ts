import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArtifactMatch, ArtifactMatches } from '@openartifactsai/runtime';
import { ARTIFACT_PICKER_ROWS, createArtifactPicker, searchWords, type ArtifactChoice, type ArtifactPickerSource } from '../src/artifact-picker.ts';

const address = (id: string): string => `open-artifacts://artifact/${id}`;
const match = (id: string, title = id, type = 'docs'): ArtifactMatch => ({ id, href: address(id), title, type });
const many = (count: number, from = 0): ArtifactMatch[] => Array.from({ length: count }, (_, i) => match(`a${from + i}`));
const linkIn = (text: string): string | undefined =>
  /^https:\/\/host\/a\/(\w+)$/.exec(text)?.[1] !== undefined ? address(/(\w+)$/.exec(text)![1]!) : text.startsWith('open-artifacts:') ? text : undefined;
const settle = (): Promise<void> => new Promise((done) => setTimeout(done));

/** A host whose answers come when the test lets them. */
function slowHost(): { source: ArtifactPickerSource; asked: string[]; answer(i: number, results: ArtifactMatches | Error): Promise<void> } {
  const asked: string[] = [];
  const open: Array<{ ok(answer: ArtifactMatches): void; no(error: Error): void }> = [];
  return {
    asked,
    source: {
      linkIn,
      search: (query) => {
        asked.push(query);
        return new Promise((ok, no) => open.push({ ok, no }));
      },
    },
    answer(i, results) {
      if (results instanceof Error) open[i]!.no(results);
      else open[i]!.ok(results);
      return settle();
    },
  };
}

describe('the artifact picker', () => {
  it('lists what the host has as it opens, eight at most, from two pages when one is short', async () => {
    const calls: Array<[string, string | undefined]> = [];
    const picker = createArtifactPicker({
      linkIn,
      search: async (query, cursor) => {
        calls.push([query, cursor]);
        return cursor ? { results: many(10, 5), cursor: '15' } : { results: many(5), cursor: '5' };
      },
    });
    assert.equal(picker.state().searching, true);
    await settle();
    assert.deepEqual(calls, [['', undefined], ['', '5']]);
    assert.deepEqual(picker.state().choices.map((c) => c.title), many(ARTIFACT_PICKER_ROWS).map((m) => m.title));
    const full = createArtifactPicker({ linkIn, search: async (_query, cursor) => (assert.equal(cursor, undefined), { results: many(10), cursor: '10' }) });
    await settle();
    assert.equal(full.state().choices.length, ARTIFACT_PICKER_ROWS);
  });

  it('keeps the first page when the second fails', async () => {
    const picker = createArtifactPicker({ linkIn, search: async (_q, cursor) => { if (cursor) throw new Error('gone'); return { results: many(2), cursor: '2' }; } });
    await settle();
    assert.equal(picker.state().choices.length, 2);
  });

  it('leaves out the artifact being edited, untitled ones and repeats', async () => {
    const picker = createArtifactPicker({
      linkIn,
      offers: (href) => href !== address('self'),
      search: async () => ({ results: [match('self'), match('b', ' '), match('c', ' Plan '), match('c', 'Plan')] }),
    });
    await settle();
    assert.deepEqual(picker.state().choices, [{ href: address('c'), title: 'Plan', type: 'docs' }]);
  });

  it('searches for a hundred characters at most, never half a character', () => {
    assert.equal(searchWords(`  ${'x'.repeat(140)}`).length, 100);
    assert.equal(searchWords(`${'x'.repeat(99)}\u{1f600}`), 'x'.repeat(99));
  });

  it('shows only a pasted link, without asking the host', async () => {
    const host = slowHost();
    const picker = createArtifactPicker({ ...host.source, offers: (href) => href !== address('self') });
    await host.answer(0, { results: many(3) });
    picker.type(' https://host/a/b1 ');
    assert.deepEqual(picker.state(), { text: ' https://host/a/b1 ', choices: [{ href: address('b1'), title: 'host/a/b1' }], searching: false, nothing: false });
    assert.equal(host.asked.length, 1);
    picker.type('https://host/a/self');
    assert.equal(host.asked.length, 2, 'its own link is only words');
    assert.deepEqual(picker.state().choices, []);
  });

  it('keeps what still fits while a search is out, and drops answers that come late', async () => {
    const host = slowHost();
    const picker = createArtifactPicker(host.source);
    await host.answer(0, { results: [match('a', 'Budget'), match('b', 'Roadmap')] });
    picker.type('road');
    assert.deepEqual([picker.state().choices.map((c) => c.title), picker.state().searching], [['Roadmap'], true]);
    picker.type('bud');
    await host.answer(1, { results: [match('b', 'Roadmap')] });
    assert.equal(picker.state().searching, true);
    await host.answer(2, { results: [match('a', 'Budget')] });
    assert.deepEqual([picker.state().choices.map((c) => c.title), picker.state().searching], [['Budget'], false]);
  });

  it('says nothing was found for an empty answer and for an error', async () => {
    const host = slowHost();
    const picker = createArtifactPicker(host.source);
    await host.answer(0, { results: [] });
    assert.equal(picker.state().nothing, true);
    picker.type('x');
    assert.equal(picker.state().nothing, false);
    await host.answer(1, new Error('offline'));
    assert.deepEqual([picker.state().nothing, picker.state().searching], [true, false]);
  });

  it('takes only links where the host cannot search', () => {
    const picker = createArtifactPicker({ linkIn });
    assert.deepEqual(picker.state(), { text: '', choices: [], searching: false, nothing: false });
    picker.type('plan');
    assert.equal(picker.state().nothing, true);
    picker.type('https://host/a/b1');
    assert.equal(picker.state().choices.length, 1);
  });

  it('takes the first one on Enter, once the search under way answers', async () => {
    const host = slowHost();
    const taken: ArtifactChoice[] = [];
    const take = (choice: ArtifactChoice): void => void taken.push(choice);
    const picker = createArtifactPicker(host.source);
    picker.takeFirst(take);
    await host.answer(0, { results: many(2) });
    assert.deepEqual(taken.map((c) => c.title), ['a0']);
    picker.takeFirst(take);
    assert.equal(taken.length, 2);
    picker.type('zz');
    picker.takeFirst(take);
    picker.type('zzz');
    await host.answer(1, { results: many(2) });
    await host.answer(2, { results: many(1) });
    assert.equal(taken.length, 2, 'typing on calls it off');
    picker.type('zz');
    picker.takeFirst(take);
    picker.close();
    await host.answer(3, { results: many(1) });
    assert.equal(taken.length, 2, 'so does closing');
  });
});

/** The card of a place both wrote in: what it shows. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyOps, type DocState, parseMarkdown } from '@openartifactsai/docs-core';
import { type ClashRecord, clashCard, clashSaid } from '../src/offline/clashes.ts';
import { type Clash, rejoin } from '../src/sync/apart.ts';
import { diffPage } from '../src/sync/diff.ts';
import { docToPage, type PageNode } from '../src/sync/page.ts';

let ids = 1;
const tab = (markdown: string): DocState => ({ rev: 1, blocks: parseMarkdown(markdown, { take: () => `b.${ids++}` }) });
const me = { sess: 'm', next: 1 };
const others = { sess: 'o', next: 1 };
const paragraph = (text: string): PageNode => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) });
/** The ops of a page whose lines are rewritten: `null` takes a line out. */
function edits(doc: DocState, session: typeof me, lines: Record<number, string | null>): Array<Record<string, unknown>> {
  const page = docToPage(doc);
  for (const [line, text] of Object.entries(lines)) if (text !== null) page.content![Number(line)] = { ...page.content![Number(line)]!, content: paragraph(text).content };
  page.content = page.content!.filter((_, line) => lines[line] !== null);
  return diffPage(doc, page, session).ops;
}
const changed = (doc: DocState, lines: Record<number, string | null>): DocState => applyOps(doc, edits(doc, others, lines), others, {}).doc;
/** The tab, and the clash, once a page that made `mine` apart meets `theirs`. */
function met(doc: DocState, mine: Record<number, string>, theirs: Record<number, string | null>): { doc: DocState; clash: Clash } {
  const joined = rejoin(doc, changed(doc, theirs), [{ ops: edits(doc, me, mine) }], me, () => undefined, () => 's1')!;
  assert.equal(joined.clashes.length, 1);
  return { doc: joined.doc, clash: joined.clashes[0]! };
}

describe('the card of a place both wrote in', () => {
  const line = (fee: string) => `It is new. The fee is ${fee} dollars a month. Pay in May.`;
  const { doc, clash } = met(tab(line('100')), { 0: line('130') }, { 0: line('120') });
  const record = (over: Partial<ClashRecord> = {}): ClashRecord => ({ ...clash, ...over });

  it('shows the two versions with their sentence, the doc’s first', () => {
    const card = clashCard(doc, 's1', record({ by: 'Ana' }))!;
    assert.equal(card.accept, 'Keep yours');
    assert.equal(card.leave, 'Keep theirs');
    assert.deepEqual(card.versions, {
      around: 'The fee is … dollars a month.',
      list: [{ label: 'Ana wrote', text: '120' }, { label: 'You wrote offline', text: '130' }],
    });
    assert.equal(clashSaid(card), 'The fee is … dollars a month., Ana wrote, 120, You wrote offline, 130');
  });

  it('names nobody it does not know', () => {
    const card = clashCard(doc, 's1', record())!;
    assert.equal(card.versions!.list[0]!.label, 'In the doc now');
    assert.equal(card.leave, 'Keep the other');
    assert.equal(clashCard(doc, 's1', record({ by: 'Agent', agent: true }))!.leave, 'Keep the other');
    assert.equal(clashCard(doc, 's1', undefined), null);
  });

  it('keeps only the two choices once the suggestion reads otherwise', () => {
    const card = clashCard(doc, 's1', record({ mine: '99' }))!;
    assert.deepEqual([card.accept, card.leave, card.versions], ['Keep yours', 'Keep the other', undefined]);
  });

  it('offers added words alone to keep or leave out', () => {
    const { doc, clash } = met(tab('The fee is 100 dollars a month.'), { 0: 'The fee is 130 dollars a month.' }, { 0: 'The fee is a month.' });
    const card = clashCard(doc, 's1', clash)!;
    assert.deepEqual([card.accept, card.leave, card.versions], ['Keep yours', 'Leave it out', undefined]);
  });

  it('says why a line that was taken out is offered again', () => {
    const { doc, clash } = met(tab('One.\n\nTwo.\n\nThree.'), { 1: 'Two and more.' }, { 1: null });
    assert.equal(clash.kind, 'line');
    const card = clashCard(doc, 's1', { ...clash, by: 'Ana' })!;
    assert.deepEqual([card.accept, card.leave, card.why], ['Put it back', 'Leave it out', 'Ana removed this text before your edit was saved online.']);
    const long = clashCard(doc, 's1', { ...clash, by: 'Someone With A Long Name' })!;
    assert.equal(long.why, 'Edited offline. This text was removed before the edit was saved online.');
  });
});

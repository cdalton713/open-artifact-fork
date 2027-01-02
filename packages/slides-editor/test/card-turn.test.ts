import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, updateNodeAt, type Slide } from '@openartifactsai/slides-core';
import { deckAt, frameMove, frameVisit, isSlidePlace, turnedFrom } from '../src/lib/card-turn.ts';
import { cardAt, isCard } from '../src/lib/cards.ts';
import type { HistoryStep } from '../src/state/deck.ts';

const DECK = 'open-artifacts://artifact/art_a1234567890';
const OTHER = 'open-artifacts://artifact/art_b1234567890';
const PAGE = 'http://127.0.0.1:9/a/art_a1234567890?toolbar=0&open_artifacts_card=read';

describe('a deck turned in its frame', () => {
  it('leaves the link alone where the deck opens, and returns to that link', () => {
    const visit = frameVisit(`${PAGE}#view-inline`);
    assert.equal(deckAt(visit, '#slide-~first', DECK), undefined);
    assert.equal(deckAt(visit, '#slide-~second', DECK), `${DECK}#slide-~second`);
    assert.equal(deckAt(visit, '#slide-~third', `${DECK}#slide-~second`), `${DECK}#slide-~third`);
    assert.equal(deckAt(visit, '#slide-~first', `${DECK}#slide-~third`), DECK);
  });

  it('keeps a place given by number as the link has it', () => {
    const visit = frameVisit(`${PAGE}#slide-2`);
    const href = `${DECK}#slide-2`;
    assert.equal(deckAt(visit, '#slide-~second', href), undefined);
    assert.equal(deckAt(visit, '#slide-~third', href), `${DECK}#slide-~third`);
    assert.equal(deckAt(visit, '#slide-~second', `${DECK}#slide-~third`), href);
  });

  it('starts from the linked slide once that slide is there', () => {
    const visit = frameVisit(`${PAGE}#slide-~late`);
    const href = `${DECK}#slide-~late`;
    assert.equal(deckAt(visit, '#slide-~first', href), undefined);
    assert.equal(deckAt(visit, '#slide-~late', href), undefined);
    assert.equal(deckAt(visit, '#slide-~first', href), `${DECK}#slide-~first`);
  });

  it('never gives a card the link of another artifact', () => {
    const visit = frameVisit(PAGE);
    deckAt(visit, '#slide-~first', OTHER);
    assert.equal(deckAt(visit, '#slide-~first', DECK), `${DECK}#slide-~first`);
  });

  it('takes the place of a slide in the deck only', () => {
    assert.ok(isSlidePlace('#slide-~a1'));
    for (const other of ['#slide-~a1.only', '#view-inline', '', '#page=x', null, 3]) assert.equal(isSlidePlace(other), false);
  });
});

describe('the frame after its link changed', () => {
  it('stays where the person turned to, and goes back on undo without loading again', () => {
    const visit = frameVisit(PAGE);
    assert.equal(frameMove(visit, PAGE), undefined);
    deckAt(visit, '#slide-~first', DECK);
    deckAt(visit, '#slide-~second', DECK);
    assert.equal(frameMove(visit, `${PAGE}#slide-~second`), undefined);
    assert.equal(frameMove(visit, PAGE), `${PAGE}#slide-~first`);
    assert.equal(frameMove(visit, PAGE), undefined);
    assert.equal(frameMove(visit, `${PAGE}#slide-~second`), `${PAGE}#slide-~second`);
  });

  it('goes to any place of an artifact that says nothing of where it is', () => {
    const visit = frameVisit(`${PAGE}#page=a`);
    assert.equal(frameMove(visit, `${PAGE}#page=b`), `${PAGE}#page=b`);
    assert.equal(frameMove(visit, `${PAGE}#page=a`), `${PAGE}#page=a`);
  });
});

describe('the undo step of a turn', () => {
  const card = (href: string, left: number): string =>
    `<div data-artifact="${href}" data-live="read" style="position:absolute;left:${left}px;top:0px;width:800px;height:450px"><p>Plan</p></div>`;
  const before = compileSlide(`<section id="s1" style="background:#ffffff;color:#1a1a1a">${card(DECK, 0)}${card(OTHER, 900)}</section>`, { id: 's1' }).slide;
  const after = updateNodeAt(before, [0], (node) =>
    isCard(node) ? { ...node, artifact: { ...node.artifact, href: `${DECK}#slide-~second` } } : node);
  const step = (change: Partial<HistoryStep> = {}): HistoryStep => ({ label: 'Turn deck', slides: { s1: { before, after } }, at: 0, ...change });
  const joins = (last: HistoryStep | undefined, slide: Slide = after, path = [0]): string | undefined => turnedFrom(last, 'Turn deck', slide, path);

  it('is joined by the next turn of the same deck', () => {
    assert.equal(cardAt(after, [0])?.artifact.href, `${DECK}#slide-~second`);
    assert.equal(joins(step()), DECK);
  });

  it('is not joined by another deck, after another change, or by any other step', () => {
    assert.equal(joins(step(), after, [1]), undefined);
    assert.equal(joins(step(), { ...after, notes: 'More' }), undefined);
    assert.equal(joins(step({ label: 'Move' })), undefined);
    assert.equal(joins(step({ slides: { s1: { before, after }, s2: { before, after } } })), undefined);
    assert.equal(joins(undefined), undefined);
  });
});

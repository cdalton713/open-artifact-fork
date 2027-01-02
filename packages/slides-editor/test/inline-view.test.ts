import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deckSurface, inlineSlides, isInlineView, isSmallCard, pagerStep, pagerText, savingInTrouble, slideAfterChange, stepsInCard, takesTyping } from '../src/lib/inline-view.ts';

describe('inline view', () => {
  it('needs both a framing page and the inline fragment', () => {
    const parent = {};
    assert.equal(isInlineView({ parent, location: { hash: '#view-inline' } }), true);
    assert.equal(isInlineView({ parent, location: { hash: '#slide-~3' } }), false);
    const top = { parent: null as unknown, location: { hash: '#view-inline' } };
    top.parent = top;
    assert.equal(isInlineView(top), false);
  });

  it('uses a reader in plain frames and read-only cards but preserves the full host editor', () => {
    const place = '#slide-~intro';
    assert.equal(deckSurface(false, false, place, null, false), 'editor');
    assert.equal(deckSurface(true, true, place, null, false), 'editor');
    assert.equal(deckSurface(true, true, place, 'edit', false), 'editor');
    assert.equal(deckSurface(true, false, place, 'edit', false), 'inline');
    assert.equal(deckSurface(true, true, place, 'read', false), 'inline');
    for (const hash of ['#watch', '#view-pieces', '#view-inline']) assert.equal(deckSurface(true, true, hash, 'edit', false), 'inline');
    assert.equal(deckSurface(false, false, '#view-inline', null, false), 'editor');
    assert.equal(deckSurface(true, true, place, 'edit', true), 'thumbnail');
  });

  it('leaves only the slide in a card too small for the bars around it', () => {
    assert.equal(isSmallCard(320, 400), true);
    assert.equal(isSmallCard(640, 200), true);
    assert.equal(isSmallCard(360, 240), false);
  });

  it('steps through builds in a card or a part of a page, not where a page frames the view by itself', () => {
    assert.equal(stepsInCard({ search: '?toolbar=0&ask=0&open_artifacts_card=read', hash: '#view-inline' }), true);
    assert.equal(stepsInCard({ search: '?open_artifacts_card=read', hash: '#slide-~intro' }), true);
    assert.equal(stepsInCard({ search: '?open_artifacts_embed=1', hash: '' }), true);
    assert.equal(stepsInCard({ search: '', hash: '#view-inline' }), false);
    assert.equal(stepsInCard({ search: '?open_artifacts_card=read', hash: '#view-pieces' }), false);
  });

  it('shows the bars of a small card only for a save that failed, hangs or can no longer be made', () => {
    assert.equal(savingInTrouble({ save: 'saved', waiting: false, dirty: false }), false);
    assert.equal(savingInTrouble({ save: 'dirty', waiting: false, dirty: true }), false);
    assert.equal(savingInTrouble({ save: 'saving', waiting: false, dirty: true }), false);
    assert.equal(savingInTrouble({ save: 'saving', waiting: true, dirty: true }), true);
    assert.equal(savingInTrouble({ save: 'offline', waiting: false, dirty: true }), true);
    assert.equal(savingInTrouble({ save: 'readonly', waiting: false, dirty: false }), false);
    assert.equal(savingInTrouble({ save: 'readonly', waiting: false, dirty: true }), true);
  });

  it('leaves skipped slides out unless every slide is skipped', () => {
    assert.deepEqual(inlineSlides(['a', 'b', 'c'], (id) => id === 'b'), ['a', 'c']);
    assert.deepEqual(inlineSlides(['a', 'b'], () => true), ['a', 'b']);
    assert.deepEqual(inlineSlides([], () => false), []);
  });

  it('keeps its slide, or the place it was at, when the deck changes', () => {
    assert.equal(slideAfterChange(['a', 'b', 'c'], 'b', 1), 'b');
    assert.equal(slideAfterChange(['a', 'c'], 'b', 1), 'c');
    assert.equal(slideAfterChange(['a'], 'c', 2), 'a');
    assert.equal(slideAfterChange([], 'a', 0), null);
    assert.equal(slideAfterChange(['a', 'b'], null, 0), 'a');
  });

  it('counts from one and names the slide for screen readers', () => {
    assert.deepEqual(pagerText(0, 3, 'Plan'), { counter: '1 / 3', announcement: 'Slide 1 of 3: Plan' });
    assert.deepEqual(pagerText(2, 3, undefined), { counter: '3 / 3', announcement: 'Slide 3 of 3' });
  });

  it('pages with the bare arrow keys from anywhere but a text field', () => {
    const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
      key: k,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      ...mods,
    });
    assert.equal(pagerStep(key('ArrowLeft'), false), -1);
    assert.equal(pagerStep(key('ArrowRight'), false), 1);
    assert.equal(pagerStep(key('ArrowDown'), false), 0);
    assert.equal(pagerStep(key('ArrowRight', { shiftKey: true }), false), 0);
    assert.equal(pagerStep(key('ArrowRight', { metaKey: true }), false), 0);
    assert.equal(pagerStep(key('ArrowLeft', { altKey: true }), false), 0);
    assert.equal(pagerStep(key('ArrowLeft', { ctrlKey: true }), false), 0);
    assert.equal(pagerStep(key('ArrowRight'), true), 0);
    assert.equal(pagerStep(key('PageDown'), false), 0);
    assert.equal(pagerStep(key('PageDown'), false, true), 1);
    assert.equal(pagerStep(key('PageUp'), false, true), -1);
    assert.equal(pagerStep(key('ArrowRight'), false, true), 1);
    assert.equal(pagerStep(key('PageUp', { shiftKey: true }), false, true), 0);
    assert.equal(pagerStep(key('PageUp'), true, true), 0);
  });

  it('counts inputs, text areas, list boxes and editable content as text fields', () => {
    assert.equal(takesTyping({ tagName: 'INPUT' }), true);
    assert.equal(takesTyping({ tagName: 'textarea' }), true);
    assert.equal(takesTyping({ tagName: 'SELECT' }), true);
    assert.equal(takesTyping({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(takesTyping({ tagName: 'BUTTON' }), false);
    assert.equal(takesTyping(null), false);
  });
});

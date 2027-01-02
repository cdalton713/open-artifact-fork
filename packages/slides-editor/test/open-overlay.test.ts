import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { anyOverlayOpen, hasModalDialog, type OverlayElement } from '../src/lib/open-overlay.ts';

/** An element that matches the selectors listed in `is`. */
const el = (...is: string[]): OverlayElement => ({ matches: (selector) => selector.split(',').some((part) => is.includes(part.trim())) });
const nowhere = (): boolean => false;

describe('open overlay', () => {
  it('sees an open menu, popover or dialog', () => {
    assert.equal(anyOverlayOpen([], nowhere), false);
    assert.equal(anyOverlayOpen([el()], nowhere), true);
  });

  it('skips a popup on its way out or hidden', () => {
    assert.equal(anyOverlayOpen([el('[data-ending-style]')], nowhere), false);
    assert.equal(anyOverlayOpen([el('[data-closed]')], nowhere), false);
    assert.equal(anyOverlayOpen([el('[hidden]'), el()], nowhere), true);
  });

  it('counts the link card only while the focus is in it', () => {
    const card = el('[data-link-card]');
    assert.equal(anyOverlayOpen([card], nowhere), false);
    assert.equal(anyOverlayOpen([card], (e) => e === card), true);
  });
});

describe('a dialog that has the page to itself', () => {
  /** A page with one element that carries the attributes `has`. */
  const page = (...has: string[]): Document => ({
    querySelector: (selector: string) => selector.split(',').some((part) => [...part.matchAll(/\[[^\]]+\]/g)].every(([attribute]) => has.includes(attribute))) ? {} : null,
  }) as unknown as Document;

  it('is seen by its mark while it is open, and not on its way out', () => {
    assert.equal(hasModalDialog(page('[role="dialog"]', '[data-modal-dialog]', '[data-open]')), true);
    assert.equal(hasModalDialog(page('[role="dialog"]', '[data-modal-dialog]', '[data-closed]')), false);
    assert.equal(hasModalDialog(page('[role="dialog"]', '[aria-modal="true"]')), true);
  });

  it('is not a menu, a popover or a page with nothing open', () => {
    assert.equal(hasModalDialog(page('[role="menu"]', '[data-open]')), false);
    assert.equal(hasModalDialog(page('[role="dialog"]', '[data-open]')), false);
    assert.equal(hasModalDialog(page()), false);
  });
});

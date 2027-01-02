import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFocusReturns, type FocusPage, type FocusPlace } from '../src/dialog-focus.ts';

class Place implements FocusPlace {
  isConnected = true;
  name: string;
  parent: Place | null;
  kind: string;
  constructor(name: string, parent: Place | null = null, kind = '') {
    this.name = name;
    this.parent = parent;
    this.kind = kind;
  }
  matches(selector: string): boolean {
    return this.kind !== '' && selector.includes(this.kind);
  }
  closest(selector: string): Place | null {
    return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
  contains(other: FocusPlace | null): boolean {
    for (let at = other as Place | null; at; at = at.parent) if (at === this) return true;
    return false;
  }
}

function page() {
  const body = new Place('body');
  const frames: Array<() => void> = [];
  const doc = Object.assign(new EventTarget(), {
    activeElement: body as Place | null,
    body,
    defaultView: { requestAnimationFrame: (run: () => void) => frames.push(run) },
  }) satisfies FocusPage<Place>;
  return {
    doc,
    body,
    focus(place: Place) {
      doc.activeElement = place;
      doc.dispatchEvent(new Event('focusin'));
    },
    frame() {
      for (const run of frames.splice(0)) run();
    },
  };
}

const dialog = (name: string) => new Place(name, new Place(`${name} portal`, null, 'data-base-ui-portal'), 'data-modal-dialog');

describe('where the focus goes as a dialog closes', () => {
  it('goes back to what opened it, or to the next one still there', () => {
    const create = createFocusReturns<Place>();
    const { doc, body, focus } = page();
    const button = new Place('button', body);
    focus(button);
    const outer = create();
    const first = dialog('first');
    outer.opens(doc);
    outer.shows(first);
    const inFirst = new Place('in first', first);
    focus(inFirst);
    const inner = create();
    const second = dialog('second');
    inner.opens(doc);
    inner.shows(second);
    focus(new Place('in second', second));
    assert.equal(inner.target(doc), inFirst);
    inFirst.isConnected = false;
    assert.equal(inner.target(doc), first, 'the dialog around it, still open');
    outer.closes();
    assert.equal(inner.target(doc), button, 'not a dialog that is closing');
    button.isConnected = false;
    assert.equal(inner.target(doc), true);
  });

  it('is not given to anything in a dialog that closes with it', () => {
    const create = createFocusReturns<Place>();
    const { doc, body, focus } = page();
    const button = new Place('button', body);
    focus(button);
    const outer = create();
    const first = dialog('first');
    outer.opens(doc);
    outer.shows(first);
    focus(new Place('in first', first));
    const inner = create();
    const second = dialog('second');
    inner.opens(doc);
    inner.shows(second);
    focus(new Place('in second', second));
    inner.closes();
    outer.closes();
    assert.equal(inner.target(doc), button);
  });

  it('is left alone where the person has put it', () => {
    const create = createFocusReturns<Place>();
    const { doc, body, focus } = page();
    focus(new Place('button', body));
    const one = create();
    one.opens(doc);
    one.shows(dialog('one'));
    focus(new Place('field', body));
    assert.equal(one.target(doc), false);
  });

  it('is handed over by a dialog that another one replaces', async () => {
    for (const how of ['left the page', 'is closing'] as const) {
      const create = createFocusReturns<Place>();
      const { doc, body, focus } = page();
      const button = new Place('button', body);
      focus(button);
      const old = create();
      const first = dialog('first');
      old.opens(doc);
      old.shows(first);
      focus(new Place('in first', first));
      old.closes();
      if (how === 'left the page') doc.activeElement = body;
      const next = create();
      const second = dialog('second');
      next.opens(doc);
      next.shows(second);
      focus(new Place('in second', second));
      assert.equal(next.target(doc), button, how);
      next.closes();
      await Promise.resolve();
      doc.activeElement = body;
      const later = create();
      later.opens(doc);
      later.shows(dialog('later'));
      assert.equal(later.target(doc), true, 'one opened later starts afresh');
    }
  });

  it('knows an opener that takes the focus within two frames of the dialog', () => {
    const create = createFocusReturns<Place>();
    const { doc, body, focus, frame } = page();
    const one = create();
    const popup = dialog('one');
    one.opens(doc);
    one.shows(popup);
    frame();
    const late = new Place('late', body);
    focus(new Place('guard', body, 'data-base-ui-focus-guard'));
    focus(late);
    focus(new Place('in one', popup));
    frame();
    focus(new Place('also in one', popup));
    assert.equal(one.target(doc), late);

    const two = create();
    doc.activeElement = body;
    two.opens(doc);
    two.shows(popup);
    frame();
    frame();
    focus(new Place('too late', body));
    focus(new Place('in two', popup));
    assert.equal(two.target(doc), true);
  });
});

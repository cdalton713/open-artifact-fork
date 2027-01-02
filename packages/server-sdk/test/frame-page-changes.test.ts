/**
 * Showing the person a part of the page: whether it can be seen, where the page scrolls for it
 * (client/page/into-view.ts), and which part a new version changed most (client/page/follow-changes.ts).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { el, page, showPage, type PageElement } from './page-dom.ts';

showPage([]);
const { bringIntoView, canBeSeen } = await import('../src/frame/client/page/into-view.ts');
const { largestChange, textBlocks } = await import('../src/frame/client/page/follow-changes.ts');

const asElement = (part: PageElement): Element => part as never;
/** Where the window (600 px high) is after it was asked for a part of `height` at `top`, from `scrollY`. */
const after = (part: { top: number; height: number; tag?: string }, scrollY = 0, others: PageElement[] = []): number => {
  const wanted = el(part.tag ?? 'p', part, 'Wanted');
  showPage([...others, wanted], { scrollY });
  const moved = bringIntoView(asElement(wanted), { instant: true });
  assert.equal(moved, page.scrollY !== scrollY);
  return page.scrollY;
};

describe('bringing a part of the page into view', () => {
  it('puts a short part in the middle', () => assert.equal(after({ top: 2000, height: 100 }), 1750));
  it('shows a part of more than half the screen from its start', () => {
    assert.equal(after({ top: 2000, height: 400 }), 1984);
    assert.equal(after({ top: 2000, height: 1500 }), 2000, 'all of the screen for one that needs it');
  });
  it('stays where it is when all of the part is on the screen, or starts near its top', () => {
    assert.equal(after({ top: 2000, height: 100 }, 1500), 1500);
    assert.equal(after({ top: 2000, height: 1500 }, 1900), 1900);
  });
  it('wants a heading in the upper half, where its text is below it', () => {
    assert.equal(after({ top: 2000, height: 40, tag: 'h2' }, 1550), 1720);
    assert.equal(after({ top: 2000, height: 40, tag: 'h2' }, 1800), 1800);
  });
  it('goes below a header that stays on the screen', () => {
    const header = (height: number): PageElement => el('header', { top: 0, height }, 'Menu', {}, { position: 'fixed' });
    assert.equal(after({ top: 2000, height: 100 }, 0, [header(100)]), 1700, 'the middle of what is left');
    assert.equal(after({ top: 2000, height: 400 }, 0, [header(100)]), 1884);
    assert.equal(after({ top: 2000, height: 100 }, 1950, [header(100)]), 1700, 'one the header covers is not in view');
  });
  it('leaves the page alone for a part that is always on the screen', () => {
    const bar = el('p', { top: 0, height: 40 }, 'Always here', {}, { position: 'fixed' });
    showPage([bar], { scrollY: 900 });
    assert.equal(bringIntoView(asElement(bar)), false);
    assert.equal(page.scrollY, 900);
  });
  it('scrolls the box the part is in as well', () => {
    const row = el('p', { top: 1500, height: 100 }, 'A row far down');
    const list = el('div', { top: 1000, height: 300 }, [row], {}, { overflowY: 'auto' });
    Object.assign(list, { scrollHeight: 900, clientHeight: 300 });
    showPage([list], { scrollY: 1000 });
    bringIntoView(asElement(row), { instant: true });
    assert.equal(list.scrollTop, 400, 'the row in the middle of its box');
  });
});

describe('whether a part can be seen', () => {
  const inPanel = (css: Record<string, string>, content: number): boolean => {
    const text = el('p', { top: 0, height: 20 }, 'In a panel');
    const panel = el('div', { top: 0, height: 0 }, [text], {}, css);
    Object.assign(panel, { scrollHeight: content, clientHeight: 0 });
    showPage([panel]);
    return canBeSeen(asElement(text));
  };
  it('not in a panel that is closed over it, or when it is not shown', () => {
    assert.equal(inPanel({ overflowY: 'hidden' }, 20), false);
    assert.equal(inPanel({ overflowY: 'visible' }, 20), true);
    const none = el('p', { top: 0, height: 20 }, 'Not shown', {}, { display: 'none' });
    showPage([none]);
    assert.equal(canBeSeen(asElement(none)), false);
  });
});

describe('what a new version changed', () => {
  const texts = (parts: PageElement[]): number[] => {
    showPage(parts);
    return textBlocks()!.map(({ text }) => text);
  };
  const say = (words: string): PageElement => el('p', { top: 0, height: 20 }, words);

  it('is read by paragraph, heading or row, without scripts and styles', () => {
    showPage([
      el('h2', { top: 0, height: 20 }, ['Costs ', el('em', { top: 0, height: 20 }, 'by team')]),
      el('table', { top: 0, height: 20 }, [el('tr', { top: 0, height: 20 }, [el('td', { top: 0, height: 20 }, 'Design'), el('td', { top: 0, height: 20 }, '12')])]),
      el('script', { top: 0, height: 0 }, 'let hidden = 1'),
      el('div', { top: 0, height: 20 }, 'Loose words'),
    ]);
    assert.deepEqual(textBlocks()!.map(({ el: of, length }) => [of.localName, length]), [['h2', 13], ['tr', 9], ['div', 11]], 'the words, a blank between any two');
  });

  it('is the longest text that was not there', () => {
    const before = texts([say('One'), say('Two'), say('Three'), say('Four'), say('Five')]);
    showPage([say('One'), say('Two, and more'), say('Three'), say('Four, and a good deal more'), say('Five')]);
    const changed = largestChange(before, textBlocks()!);
    assert.equal(changed, textBlocks()![3]!.el);
    assert.equal(largestChange(before, textBlocks()!, (part) => part !== changed), textBlocks()![1]!.el, 'the next one when that cannot be seen');
  });

  it('is nothing in particular when most of the page is new, or none of it', () => {
    const before = texts([say('One'), say('Two'), say('Three')]);
    showPage([say('One'), say('Another'), say('Another still')]);
    assert.equal(largestChange(before, textBlocks()!), null);
    showPage([say('Three'), say('One')]);
    assert.equal(largestChange(before, textBlocks()!), null);
  });

  it('is not looked for in a page of more than 3000 texts', () => {
    showPage(Array.from({ length: 3001 }, (_, i) => say(`Entry ${i}`)));
    assert.equal(textBlocks(), null);
  });
});

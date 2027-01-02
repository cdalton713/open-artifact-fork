import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, contextId, elementPrint, findCommented, findById, isElementPrint, itemMarkers, nodeAt, nodeText, type ElementPrint, type ListNode, type NodePath, type Slide } from '../src/index.ts';

const slideOf = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide;

interface Kept {
  el: string;
  print: ElementPrint;
}

/** What a comment on the element at `path` keeps. */
function commentOn(body: string, path: NodePath): Kept {
  const slide = slideOf(body);
  const print = elementPrint(slide, path);
  assert.ok(print);
  return { el: contextId(slide, path)!, print };
}

/** Where that comment is after the slide became `body`: its state and what it is on. */
function after(kept: Kept, body: string): string {
  const slide = slideOf(body);
  // As it comes back from storage.
  const { state, path } = findCommented(slide, kept.el, JSON.parse(JSON.stringify(kept.print)) as ElementPrint);
  const node = path && nodeAt(slide, path);
  return node ? `${state} ${path.join('.')} ${nodeText(node)}`.trim() : state;
}

const PAGE = '<h1>Quarterly review</h1><p>Revenue grew by a third</p><p>Costs stayed level</p><p>Next steps for the team</p>';

describe('a comment on a slide written anew', () => {
  it('goes with its words when the elements change order', () => {
    const kept = commentOn(PAGE, [2]);
    assert.equal(after(kept, PAGE), 'ok 2 Costs stayed level');
    assert.equal(after(kept, '<h1>Quarterly review</h1><p>Costs stayed level</p><p>Revenue grew by a third</p><p>Next steps for the team</p>'), 'moved 1 Costs stayed level');
    assert.equal(after(kept, '<h1>Another title</h1><p>Hello there</p><div><p>Costs <b>stayed</b>  level</p></div>'), 'moved 2.0 Costs stayed level');
  });

  it('stays in place when only its own words changed, and is gone with them otherwise', () => {
    const kept = commentOn(PAGE, [2]);
    assert.equal(after(kept, PAGE.replace('Costs stayed level', 'Costs fell slightly')), 'ok 2 Costs fell slightly');
    assert.equal(after(kept, PAGE.replace('<p>Costs stayed level</p>', '')), 'gone');
    assert.equal(after(kept, '<h1>Quarterly review</h1><p>Revenue grew by a third</p>'), 'gone');
    // Another count of elements and other neighbors: nothing says this is the one.
    assert.equal(after(kept, '<h1>Quarterly review</h1><p>One</p><p>Two</p><p>Three</p><p>Four</p>'), 'gone');
  });

  it('stays in place when every word of the slide was put otherwise', () => {
    const kept = commentOn(PAGE, [2]);
    assert.equal(after(kept, '<h1>Quartalsbericht</h1><p>Der Umsatz stieg</p><p>Die Kosten blieben</p><p>Wie es weitergeht</p>'), 'ok 2 Die Kosten blieben');
    // The first words are still there, so the slide was not only reworded.
    assert.equal(after(kept, '<h1>Quarterly review</h1><p>Der Umsatz stieg</p><p>Die Kosten blieben</p><p>Wie es weitergeht</p>'), 'gone');
  });

  it('follows a few letters only between the same neighbors', () => {
    const kept = commentOn('<p>Alpha text here</p><p>12%</p><p>Beta text here</p><p>Gamma text here</p>', [1]);
    assert.equal(after(kept, '<p>Gamma text here</p><p>Alpha text here</p><p>12%</p><p>Beta text here</p>'), 'moved 2 12%');
    assert.equal(after(kept, '<p>Gamma text here</p><p>Alpha text here</p><p>Beta text here</p><p>12%</p>'), 'gone');
  });

  it('tells elements that hold the same apart by their neighbors and their number', () => {
    const three = '<p>First goal</p><p>To be decided</p><p>Second goal</p><p>To be decided</p><p>Third goal</p><p>To be decided</p>';
    const kept = commentOn(three, [3]);
    assert.deepEqual([kept.print.nth, kept.print.of], [2, 3]);
    assert.equal(after(kept, `<h1>Goals of the year</h1>${three}`), 'moved 4 To be decided');
    // One of the three is gone: which one is not known.
    assert.equal(after(kept, '<p>First goal</p><p>To be decided</p><p>Second goal</p><p>To be decided</p><p>Third goal</p>'), 'gone');
    // A fourth one: the neighbors still say which it was.
    assert.equal(after(kept, `<p>To be decided</p>${three}`), 'moved 4 To be decided');
  });

  it('goes with an element that is boxed, and with the box when that is what it was on', () => {
    const cards = '<div style="display:flex"><div><h3>Speed</h3><p>Twice as fast</p></div><div><h3>Price</h3><p>Half the cost</p></div></div>';
    const text = commentOn(cards, [0, 1, 1]);
    const box = commentOn(cards, [0, 1]);
    const swapped = '<h1>Why us</h1><div style="display:flex"><div><h3>Price</h3><p>Half the cost</p></div><div><h3>Speed</h3><p>Twice as fast</p></div></div>';
    assert.equal(after(text, swapped), 'moved 1.0.1 Half the cost');
    assert.equal(after(box, swapped), 'moved 1.0 Price\nHalf the cost');
  });

  it('leaves a comment on an element alone that has an id, or is inside one', () => {
    const slide = slideOf('<p id="lead">Hello</p><div id="card" style="position:absolute;left:0;top:0;width:400px;height:300px"><p>Inside words</p><p>More inside words</p></div>');
    assert.equal(elementPrint(slide, findById(slide, 'lead')!), undefined);
    const inside = elementPrint(slide, [1, 0])!;
    assert.equal(inside.inside, true);
    const kept = { el: 'card/0', print: inside };
    const card = (words: string, rest = ''): string => `${rest}<div id="card" style="position:absolute;left:0;top:0;width:400px;height:300px">${words}</div>`;
    assert.equal(after(kept, card('<p>More inside words</p><p>Inside words</p>')), 'moved 0.1 Inside words');
    // The same words outside of the card are other words.
    assert.equal(after(kept, card('<p>Something else</p>', '<p>Inside words</p>')), 'gone');
    assert.equal(after(kept, '<p>Inside words</p>'), 'gone');
  });

  it('keeps tables, charts and pictures by what they hold', () => {
    const table = '<table><tr><td>Plan</td><td>Price</td></tr><tr><td>Basic</td><td>$9</td></tr></table>';
    const picture = `<img src="/_blob/${'a'.repeat(32)}" alt="A" style="width:200px;height:200px">`;
    const other = `<img src="/_blob/${'b'.repeat(32)}" alt="A" style="width:200px;height:200px">`;
    const page = `<h1>Plans and pictures</h1>${table}${picture}${other}`;
    assert.equal(after(commentOn(page, [1]), `<h1>New title for it</h1><p>Some words</p>${picture}${table}`), 'moved 3 Plan\tPrice\nBasic\t$9');
    assert.match(after(commentOn(page, [3]), `${other}<h1>Plans and pictures</h1>${table}${picture}`), /^moved 0/);
  });

  it('stays on a drawing that was drawn anew', () => {
    const drawing = (size: number): string => `<svg viewBox="0 0 10 10" style="width:300px;height:300px"><circle cx="5" cy="5" r="${size}"/></svg>`;
    const kept = commentOn(`<h1>How it works</h1>${drawing(4)}<p>Read from the left</p>`, [1]);
    assert.match(after(kept, `<h1>How it works</h1>${drawing(3)}<p>Read from the left</p>`), /^ok 1/);
    // The words after it changed as well, and there is more on the slide.
    assert.match(after(kept, `<h1>How it works</h1>${drawing(3)}<p>Start at the top</p><p>And go on from there</p>`), /^ok 1/);
    assert.equal(after(kept, `<h1>What it costs</h1>${drawing(3)}<p>Start at the top</p><p>And go on from there</p>`), 'gone');
  });

  it('stays on the slide when it was on the layout, and follows a name alone without a print', () => {
    const slide = slideOf(PAGE);
    const layout = contextId(slide, [0])!.split('/')[0]!;
    assert.deepEqual(findCommented(slide, layout), { state: 'slide', path: null });
    assert.deepEqual(findCommented(slide, `${layout}/1`), { state: 'ok', path: [1] });
    assert.deepEqual(findCommented(slide, `${layout}/9`), { state: 'gone', path: null });
  });

  it('keeps no print when more than 99 elements hold the same', () => {
    assert.equal(elementPrint(slideOf('<p>Same words</p>'.repeat(100)), [4]), undefined);
    assert.equal(elementPrint(slideOf('<p>Same words</p>'.repeat(99)), [4])?.of, 99);
  });

  it('reads back only a whole print', () => {
    const { print } = commentOn(PAGE, [1]);
    assert.ok(isElementPrint(JSON.parse(JSON.stringify(print))));
    assert.ok(JSON.stringify(print).length < 200);
    for (const bad of [null, 'x', {}, { ...print, own: 3 }, { ...print, edges: ['abc'] }, { ...print, nth: '1' }, { ...print, inside: 'yes' }]) assert.equal(isElementPrint(bad), false);
  });
});

describe('a comment on a line whose marker was typed', () => {
  const pinned = (body: string): string => `<h1>Plan of the day</h1>${body}`;
  const typed = (markers: readonly string[]): string => pinned(`<div style="position:absolute;left:100px;top:300px;width:600px;height:300px">${['Book the room', 'Send the invitations', 'Bring the slides'].map((text, i) => `<p>${markers[i]}${text}</p>`).join('')}</div>`);
  const list = (type: string, attrs = ' data-build-in="fade"'): string => pinned(`<ol${attrs} style="position:absolute;left:100px;top:300px;width:600px;height:300px;list-style-type:${type}"><li>Book the room</li><li>Send the invitations</li><li>Bring the slides</li></ol>`);

  it('is on the list that draws it now', () => {
    const cases: [string, string[]][] = [
      ['decimal', ['1. ', '2. ', '3. ']],
      ['decimal-paren', ['1) ', '2) ', '3) ']],
      ['lower-roman-parens', ['(i) ', '(ii) ', '(iii) ']],
      ['circled-decimal', ['\u2460 ', '\u2461 ', '\u2462 ']],
      ['decimal', ['\u25cf ', '\u25cf ', '\u25cf ']],
    ];
    for (const [type, markers] of cases) {
      const words = 'Book the room\nSend the invitations\nBring the slides';
      assert.equal(after(commentOn(typed(markers), [1, 1]), list(type)), `moved 1 ${words}`, type);
      assert.equal(after(commentOn(typed(markers), [1]), list(type)), `ok 1 ${words}`, type);
    }
  });

  it('is gone when the list does not come in by steps or draws other markers', () => {
    const kept = commentOn(typed(['1) ', '2) ', '3) ']), [1, 1]);
    assert.equal(after(kept, list('decimal-paren', '')), 'gone');
    assert.equal(after(kept, list('upper-alpha')), 'gone');
  });

  it('knows the markers of nested and counting-down lists', () => {
    const markers = (html: string): string[] => itemMarkers(slideOf(html).children[0] as ListNode);
    assert.deepEqual(markers('<ol start="3"><li>a<ol><li>b</li><li>c</li></ol></li><li>d<ol><li>e</li></ol></li></ol>'), ['3. ', 'a. ', 'b. ', '4. ', 'a. ']);
    assert.deepEqual(markers('<ol reversed><li>a</li><li>b</li></ol>'), ['2. ', '1. ']);
    assert.deepEqual(markers('<ul><li>a<ul><li>b</li></ul></li></ul>'), ['\u2022 ', '\u25e6 ']);
    assert.deepEqual(markers('<ol start="27" style="list-style-type:upper-alpha-parens"><li>a</li></ol>'), ['(AA) ']);
    assert.deepEqual(markers('<ul style="list-style:none"><li>a</li></ul>'), ['']);
  });
});

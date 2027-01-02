import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attributeValue, elementChildren, parseTemplate, type HtmlElement } from '@openartifactsai/dc';
import { arrowStep, atStackEnd, isStacked, layerDrop, layerOrder, stepNeighbour, noteRowOrder, rowRange, type ListRow } from '../src/lib/outline-layers.ts';
import { buildOutline, climbAfter, leavesStacked, outdentOf, reorderOp } from '../src/lib/outline.ts';

const positioned = (element: HtmlElement): boolean => (attributeValue(element, 'style') ?? '').includes('absolute');
const stacked = (element: HtmlElement): boolean => isStacked(element, positioned);

/** Siblings from a word each: a capital is positioned, a small letter is in the flow. */
function row(word: string) {
  const model = parseTemplate([...word].map((c) => `<div id="${c}"${c === c.toUpperCase() ? ' style="position: absolute"' : ''}></div>`).join(''));
  const siblings = elementChildren(model.nodes);
  const byName = (name: string) => siblings.find((element) => attributeValue(element, 'id') === name)!;
  return { siblings, byName };
}
const names = (elements: readonly HtmlElement[]) => elements.map((element) => attributeValue(element, 'id')).join('');

describe('which layers stack', () => {
  it('counts positioned elements, what a graphic draws, and conditions made only of those', () => {
    const model = parseTemplate('<svg><g><path></path></g></svg><sc-if value="{{a}}"><div style="position: absolute"></div></sc-if><sc-for list="{{l}}"><div></div></sc-for><sc-if value="{{a}}"></sc-if>');
    const [svg, one, two, empty] = elementChildren(model.nodes);
    assert.equal(stacked(svg!), false);
    assert.equal(stacked(elementChildren(elementChildren(svg!)[0]!)[0]!), true);
    assert.equal(stacked(one!), true);
    assert.equal(stacked(two!), false);
    assert.equal(stacked(empty!), false);
  });

  it('lists the top layer first and keeps the flow as it reads', () => {
    for (const [source, listed] of [['ABC', 'CBA'], ['pq', 'pq'], ['BpqD', 'DpqB'], ['aBC', 'CBa'], ['Ba', 'aB'], ['aBc', 'Bac']] as const) {
      assert.equal(names(layerOrder(row(source).siblings, stacked)), listed, source);
    }
  });
});

describe('where a dropped row goes', () => {
  const drop = (source: string, dragged: string, target: string, where: 'before' | 'after') => {
    const { siblings, byName } = row(source);
    const place = layerDrop({ siblings, dragged: [...dragged].map(byName), target: byName(target), where, stacked });
    return place ? `${place.position} ${names([place.target])}` : null;
  };

  it('turns the sides round between stacked rows', () => {
    // Listed C B a: C dropped under B.
    assert.equal(drop('aBC', 'C', 'B', 'after'), 'before B');
    assert.equal(drop('ABC', 'A', 'C', 'before'), 'after C');
  });

  it('does nothing beside itself', () => {
    assert.equal(drop('ABC', 'B', 'C', 'after'), null);
    assert.equal(drop('pqr', 'q', 'p', 'after'), null);
  });

  it('keeps the flow among the flow', () => {
    assert.equal(drop('pqr', 'r', 'p', 'before'), 'before p');
    assert.equal(drop('pqB', 'p', 'B', 'before'), null);
  });

  it('puts a stacked layer above or under the whole flow', () => {
    // Listed D p q B.
    assert.equal(drop('BpqD', 'D', 'q', 'after'), 'before p');
    assert.equal(drop('BpqD', 'B', 'p', 'before'), 'before D');
    assert.equal(drop('Bpq', 'B', 'p', 'before'), 'after q');
    assert.equal(drop('BpqD', 'D', 'p', 'after'), null);
  });

  it('opens a place inside the flow only to what already sits there', () => {
    // Listed D C a b: C sits between a and b.
    assert.equal(drop('aCbDE', 'E', 'C', 'after'), null);
    assert.equal(drop('aCbDE', 'E', 'C', 'before'), 'after b');
    assert.equal(drop('aCDbE', 'E', 'C', 'after'), null);
    // Listed E D C a b: C goes just under E, the lowest place above the flow.
    assert.equal(drop('aCDbE', 'C', 'D', 'before'), 'after b');
  });
});

describe('one step among siblings', () => {
  const step = (source: string, picked: string, direction: -1 | 1) => {
    const { siblings, byName } = row(source);
    const run = [...picked].map(byName);
    const beyond = stepNeighbour(siblings, run, direction, stacked, run.every(stacked));
    return beyond ? names([beyond]) : null;
  };

  it('reaches past the flow only for stacked layers', () => {
    assert.equal(step('AfB', 'B', -1), 'f');
    assert.equal(step('ABf', 'B', -1), 'A');
    assert.equal(step('AfB', 'A', 1), 'f');
    assert.equal(step('AfgB', 'A', 1), 'g');
    assert.equal(step('Afg', 'A', 1), 'g');
    assert.equal(step('abC', 'a', 1), 'b');
  });

  it('counts stacked siblings at an end only when one is selected', () => {
    const end = (source: string, picked: string, direction: -1 | 1) => {
      const { siblings, byName } = row(source);
      return atStackEnd(siblings, [...picked].map(byName), direction, stacked);
    };
    assert.equal(end('abC', 'b', 1), true);
    assert.equal(end('Abc', 'b', -1), true);
    assert.equal(end('Abc', 'A', -1), true);
    assert.equal(end('Bac', 'B', 1), false);
  });

  it('reads the arrows one way for a stack and the other for the flow', () => {
    const steps = (isStack: boolean) => [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([dx, dy]) => arrowStep(dx!, dy!, isStack));
    assert.deepEqual(steps(true), [1, 1, -1, -1]);
    assert.deepEqual(steps(false), [-1, 1, 1, -1]);
  });
});

describe('rows of canvas objects', () => {
  it('lists the newest first and the sections after them, smallest first', () => {
    const notes = { a: { x: 0, y: 0 }, s1: { kind: 'section' as const, x: 0, y: 0, w: 500, h: 500 }, b: { x: 0, y: 0 }, s2: { kind: 'section' as const, x: 0, y: 0, w: 100, h: 100 } };
    assert.deepEqual(noteRowOrder(notes, ['a', 's1', 'b', 's2']), ['b', 'a', 's2', 's1']);
  });
});

describe('a Shift-click range', () => {
  const row = (key: string, level: number, selected = false, kind: ListRow['kind'] = 'element'): ListRow => ({ key, level, selected, kind, ...(kind === 'element' ? { board: 'm' } : {}) });
  const rows = [row('b', 0, false, 'board'), row('1', 1), row('2', 1), row('2a', 2), row('3', 1, true)];
  const keys = (out: ListRow[] | null) => out?.map((r) => r.key) ?? null;

  it('takes the rows from the anchor, without those inside one taken', () => {
    assert.deepEqual(keys(rowRange(rows, '3', '1')), ['1', '2', '3']);
  });

  it('falls back to the last selected row of the kind, and to nothing', () => {
    assert.deepEqual(keys(rowRange(rows, 'gone', '2')), ['2', '3']);
    assert.equal(rowRange(rows, '3', 'b'), null);
  });
});

describe('the layers list of an artboard', () => {
  const model = parseTemplate('<div><div id="A" style="position: absolute"></div><div id="B" style="position: absolute"></div><div id="C" style="position: absolute"></div></div>');
  const root = elementChildren(model.nodes)[0]!;
  const [a, b, c] = elementChildren(root).map((element) => model.tidOf.get(element)!);
  const isOn = (element: HtmlElement): boolean => isStacked(element, positioned);

  it('lists overlapping layers front first and drops a row where it is shown', () => {
    const [top] = buildOutline(model, undefined, isOn);
    assert.deepEqual(top!.children.map((node) => node.tid), [c, b, a]);
    // C dragged under B goes between A and B in the source.
    const op = reorderOp(model, [c!], b!, 'after', isOn);
    assert.ok(op?.kind === 'move');
    assert.deepEqual([op.target.tid, op.position], [b, 'before']);
    assert.equal(reorderOp(model, [c!], b!, 'before', isOn), null);
  });

  it('climbs out of a container from the row shown last in it', () => {
    assert.deepEqual(climbAfter(model, a!, 1, isOn), [a, model.tidOf.get(root)]);
    assert.deepEqual(climbAfter(model, c!, 1, isOn), [c]);
  });
});

describe('a drop below the last row of a container', () => {
  const setup = (html: string) => {
    const model = parseTemplate(html);
    const tid = (id: string) => model.tidOf.get(model.elements.find((element) => attributeValue(element, 'id') === id)!)!;
    const out = (dragged: string, row: string, levels: number) => {
      const place = outdentOf(model, [tid(dragged)], tid(row), levels, stacked);
      return place && [attributeValue(model.elements[place.tid]!, 'id'), place.shift];
    };
    return { model, tid, out };
  };

  it('goes as far out as asked', () => {
    const { out } = setup('<main id="page"><section id="outer"><div id="inner"><p id="a"></p><p id="last"></p></div></section><p id="other"></p></main>');
    assert.deepEqual([0, 1, 2, 9].map((levels) => out('other', 'last', levels)), [['last', 0], ['inner', 1], null, null]);
    assert.deepEqual([0, 1, 2].map((levels) => out('a', 'last', levels)), [['last', 0], ['inner', 1], ['outer', 2]]);
  });

  it('does not take a layer out from among the ones it overlaps', () => {
    const { model, tid, out } = setup('<main id="page"><section id="outer"><div id="inner"><p id="a" style="position: absolute"></p><p id="b" style="position: absolute"></p></div></section><p id="other"></p></main>');
    assert.equal(leavesStacked(model, tid('inner'), [tid('a')], stacked), true);
    assert.equal(leavesStacked(model, tid('inner'), [tid('other')], stacked), false);
    // Pulled left or not, it only goes behind the other one.
    assert.deepEqual([0, 1, 2].map((levels) => out('b', 'a', levels)), [['a', 0], ['a', 0], ['a', 0]]);
  });

  it('tries further out, then further in, from a level it cannot leave', () => {
    const { model, tid } = setup('<main id="page"><section id="outer"><div id="inner"><p id="a"></p><p id="last"></p></div><i id="badge" style="position: absolute"></i></section></main>');
    // Out of `inner` parts it from nothing; out of `outer` leaves the badge behind.
    assert.equal(leavesStacked(model, tid('inner'), [tid('a')], stacked), false);
    assert.equal(leavesStacked(model, tid('outer'), [tid('a')], stacked), true);
  });

  it('leaves a layer that is already there', () => {
    const { out } = setup('<main id="page"><section id="inner"><p id="last"></p></section><p id="next"></p></main>');
    assert.equal(out('next', 'last', 1), null);
    assert.equal(out('last', 'last', 0), null);
    assert.deepEqual(out('last', 'last', 1), ['inner', 1]);
  });
});

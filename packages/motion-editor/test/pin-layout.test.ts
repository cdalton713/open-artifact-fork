import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { layoutPins, pageAfter, type PinRow, type PinSpot } from '../src/comments/pin-layout.ts';

const row = (width: number): PinRow => ({ width, pin: 36, step: 30, button: 32 });
const at = (...xs: number[]): PinSpot[] => xs.map((x, index) => ({ id: `c${index}`, x }));

describe('comment pins over the scene cards', () => {
  it('puts a pin at its spot, kept inside the row', () => {
    const groups = layoutPins(at(100, 300, 498), row(500));
    assert.deepEqual(groups.map((group) => group.pins), [[{ id: 'c0', left: 100 }], [{ id: 'c1', left: 300 }], [{ id: 'c2', left: 464 }]]);
    assert.ok(groups.every((group) => group.more === null));
  });

  it('shows a few crowded pins side by side, in time order', () => {
    const [group, ...rest] = layoutPins(at(210, 200, 205), row(500));
    assert.equal(rest.length, 0);
    assert.deepEqual(group!.ids, ['c1', 'c2', 'c0']);
    assert.deepEqual(group!.pins.map((pin) => pin.left), [200, 230, 260]);
    assert.equal(group!.more, null);
  });

  it('keeps a small group at the row\'s end inside it', () => {
    const [group] = layoutPins(at(480, 485, 490), row(500));
    assert.deepEqual(group!.pins.map((pin) => pin.left), [404, 434, 464]);
  });

  it('gathers a crowd behind "+N", opens it alone, and closes it at the end', () => {
    const spots = at(200, 201, 202, 203, 204, 205, 450);
    const [crowd, alone] = layoutPins(spots, row(500));
    assert.equal(crowd!.pins.length, 3);
    assert.deepEqual(crowd!.more, { end: 200, hidden: 3 });
    assert.deepEqual(alone!.pins, [{ id: 'c6', left: 450 }]);
    const opened = pageAfter(spots, row(500), crowd!, null);
    assert.deepEqual(opened, { key: 'c0', page: 0 });
    const shown = layoutPins(spots, row(500), opened);
    assert.equal(shown.length, 1, 'the open group has the row to itself');
    assert.equal(shown[0]!.pins.length, 6);
    assert.deepEqual(shown[0]!.more, { end: 200, hidden: 0 });
    assert.equal(pageAfter(spots, row(500), shown[0]!, opened), null);
  });

  it('pages through a group longer than the row, from the second page when the first shows nothing new', () => {
    const spots = at(10, 11, 12, 13, 14, 15, 16);
    const [crowd] = layoutPins(spots, row(130));
    assert.equal(crowd!.pins.length, 3);
    const second = pageAfter(spots, row(130), crowd!, null);
    assert.deepEqual(second, { key: 'c0', page: 1 });
    const [page] = layoutPins(spots, row(130), second);
    assert.deepEqual(page!.pins.map((pin) => pin.id), ['c3', 'c4', 'c5']);
    assert.equal(page!.more!.hidden, 1);
    const third = pageAfter(spots, row(130), page!, second);
    assert.deepEqual(layoutPins(spots, row(130), third)[0]!.pins.map((pin) => pin.id), ['c6']);
  });

  it('closes a group that is gone, and shows nothing in a row too short for a pin', () => {
    assert.equal(layoutPins(at(10, 300), row(500), { key: 'c0', page: 0 }).some((group) => group.open), false);
    assert.deepEqual(layoutPins(at(10), row(60)), []);
  });
});

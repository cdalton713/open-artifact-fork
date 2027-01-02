import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EDGE_ANIMATION_MS, EDGE_CARD_MAX_ROOM, EDGE_DEFAULT_PITCH, EDGE_DOOR_REACH, EDGE_END_ROOM, EDGE_LINE_STEP, EDGE_LINES_LEFT,
  easedTimeAt, edgeCardCloses, edgeFadeKeyframes, edgeFadeTimings, edgeLineOpacity, edgeLinesGeometry, edgeLinesLayout, edgeLinesRoom, edgeOpenScrollTop, medianRowPitch,
  type EdgeLinesLayout,
} from '../src/lib/edge-lines.ts';

/** A list of `count` rows `pitch` apart, the first `first` px from the card's top, row `current` marked. */
function rows(count: number, pitch: number, current: number, first = pitch / 2) {
  return Array.from({ length: count }, (_, i) => ({ mid: first + i * pitch, left: 37, length: 8, current: i === current }));
}

/** The layout of a card `tall` px high whose list scrolls `hidden` px. */
function layout(count: number, current: number, { pitch = 84, tall = count * 84, hidden = 0, scrolled = 0, height = 600, ends = true } = {}): EdgeLinesLayout {
  return edgeLinesLayout({ rows: rows(count, pitch, current), tall, hidden, scrolled, height, ends });
}

test('the pitch is the median gap between rows, ignoring overlaps, with a default for one row', () => {
  assert.equal(medianRowPitch([10, 94, 178, 262]), 84);
  assert.equal(medianRowPitch([10, 94, 200, 284]), 84);
  assert.equal(medianRowPitch([10, 10, 94]), 84);
  assert.equal(medianRowPitch([50]), EDGE_DEFAULT_PITCH);
  assert.equal(medianRowPitch([0, 10.01]), Math.round(10.01 * 32) / 32);
});

test('the lines take at most 70% of the column, clear of the end buttons, in whole steps, up to a cap', () => {
  assert.equal(edgeLinesRoom(200, false), 136);
  assert.equal(edgeLinesRoom(100, true), 40);
  assert.equal(edgeLinesRoom(100, false), 64);
  assert.equal(edgeLinesRoom(2000, true), EDGE_CARD_MAX_ROOM);
  assert.equal(edgeLinesRoom(30, true), 0);
  for (const height of [57, 211, 333]) assert.equal(edgeLinesRoom(height, true) % EDGE_LINE_STEP, 0);
});

test('shrunk, the rows become lines one step apart, starting at the lines\' left', () => {
  const at = layout(5, 2);
  const geometry = edgeLinesGeometry(at);
  assert.equal(geometry.scale, EDGE_LINE_STEP / 84);
  assert.equal(geometry.spill, 0);
  assert.equal(geometry.slide, 0);
  // The rows' left inside the card lands on the lines' left once the card is shrunk and moved.
  assert.ok(Math.abs(EDGE_DOOR_REACH + geometry.nudge + geometry.scale * at.start - EDGE_LINES_LEFT) < 1e-9);
  const onScreen = at.lines.map((line) => (line.mid - geometry.whole / 2) * geometry.scale + geometry.slide);
  for (let i = 1; i < onScreen.length; i++) assert.ok(Math.abs(onScreen[i]! - onScreen[i - 1]! - EDGE_LINE_STEP) < 1e-9);
  assert.equal(geometry.currentMid, at.lines[2]!.mid);
});

test('uneven rows still give evenly spaced lines', () => {
  const uneven = [42, 126, 213, 294].map((mid, i) => ({ mid, left: 37, length: 8, current: i === 0 }));
  const at = edgeLinesLayout({ rows: uneven, tall: 336, hidden: 0, scrolled: 0, height: 600, ends: true });
  const { scale, whole } = edgeLinesGeometry(at);
  const steps = at.lines.map((line) => (line.mid - whole / 2) * scale / EDGE_LINE_STEP);
  for (const step of steps) assert.ok(Math.abs(step * 2 - Math.round(step * 2)) < 1e-9, `${step} is off the grid`);
});

test('a list longer than the room slides its lines so the current one stays in, and fades them toward the far end', () => {
  // 60 rows: 480px of lines for a 280px room (70% of 400).
  const tall = 500;
  const hidden = 60 * 84 - tall;
  const room = (current: number) => layout(60, current, { tall, hidden, height: 400 });
  const first = edgeLinesGeometry(room(0));
  assert.equal(room(0).room, 280);
  assert.ok(first.spill > 0);
  assert.equal(first.slide, first.spill);
  const last = edgeLinesGeometry(room(59));
  assert.equal(last.slide, -last.spill);
  assert.equal(edgeLinesGeometry(room(30)).slide % EDGE_LINE_STEP, 0);
  // The current line is inside the room wherever it is.
  for (const current of [0, 12, 30, 47, 59]) {
    const at = room(current);
    const g = edgeLinesGeometry(at);
    const y = (g.currentMid - g.whole / 2) * g.scale + g.slide;
    assert.ok(Math.abs(y) <= at.room / 2, `slide ${current} at ${y}`);
  }
  // At the start, lines past the bottom of the room fade; the first ones (nothing above them) don't.
  const start = room(0);
  assert.equal(edgeLineOpacity(start, start.lines[0]!.mid), 1);
  assert.equal(edgeLineOpacity(start, start.lines[59]!.mid), 0);
  // A short list never fades.
  const short = layout(5, 2);
  assert.ok(short.lines.every((line) => edgeLineOpacity(short, line.mid) === 1));
});

test('the closed card shifts with the scroll so the lines stay put', () => {
  const tall = 500;
  const hidden = 1000;
  const top = layout(20, 3, { tall, hidden, scrolled: 0 });
  const down = layout(20, 3, { tall, hidden, scrolled: 400 });
  const a = edgeLinesGeometry(top);
  const b = edgeLinesGeometry(down);
  assert.ok(Math.abs(b.shift - a.shift - 400 * a.scale) < 1e-9);
});

test('a list that fits opens unscrolled; a long one opens at the row under the pointer, or at the current row', () => {
  assert.equal(edgeOpenScrollTop(layout(5, 2), null), 0);
  assert.equal(edgeOpenScrollTop(layout(5, 2), 10), 0);
  const tall = 504;
  const hidden = 40 * 84 - tall;
  const long = (current: number) => layout(40, current, { tall, hidden, height: 600 });
  // From the keyboard: the current row in the middle of the card, on a row.
  const middle = edgeOpenScrollTop(long(20), null);
  assert.ok(long(20).lines.some((line) => line.mid === middle));
  assert.ok(Math.abs(middle - (long(20).lines[20]!.mid - tall / 2)) <= 84);
  // Near either end it snaps to that end.
  assert.equal(edgeOpenScrollTop(long(0), null), 0);
  assert.equal(edgeOpenScrollTop(long(39), null), hidden);
  // The pointer far below the current row: the list opens further down than for the current row alone.
  const g = edgeLinesGeometry(long(5));
  const lowLine = (long(5).lines[30]!.mid - g.whole / 2) * g.scale + g.slide;
  assert.ok(edgeOpenScrollTop(long(5), lowLine) > edgeOpenScrollTop(long(5), null));
});

test('opening, the lines go and the surface comes first; closing, the list goes before the surface', () => {
  const scale = EDGE_LINE_STEP / 84;
  const opening = edgeFadeTimings(scale, 'opening');
  assert.deepEqual(opening.lines.slice(0, 2), [0, 0]);
  assert.equal(opening.surface[0], 1);
  assert.ok(opening.list[1] > opening.surface[1]);
  const closing = edgeFadeTimings(scale, 'closing');
  assert.equal(closing.lines[0], 1);
  assert.ok(closing.list[1] < closing.surface[1]);
  for (const fades of [opening, closing]) {
    for (const [, start, end] of Object.values(fades)) assert.ok(start >= 0 && end <= 1 && start < end);
  }
});

test('fade keyframes hold until the fade starts (or where a reversed morph picks up), then reach the target', () => {
  assert.deepEqual(edgeFadeKeyframes(0, 0, [1, 0.1, 0.4]), [
    { opacity: 0, offset: 0 },
    { opacity: 0, offset: 0.1 },
    { opacity: 1, offset: 0.4 },
    { opacity: 1, offset: 1 },
  ]);
  const picked = edgeFadeKeyframes(0.5, 0.3, [1, 0.1, 0.4]);
  assert.equal(picked[1]!.offset, 0.3);
  assert.ok(Math.abs((picked[2]!.offset as number) - 0.6) < 1e-9);
  assert.equal(edgeFadeKeyframes(0, 0.9, [1, 0.1, 0.4])[2]!.offset, 1);
});

test('the eased time runs from 0 to 1, ahead of linear time, and a half-done morph resumes before its middle', () => {
  assert.ok(Math.abs(easedTimeAt(0)) < 1e-6);
  assert.ok(Math.abs(easedTimeAt(1) - 1) < 1e-6);
  let previous = -1;
  for (let p = 0; p <= 1; p += 0.05) {
    const t = easedTimeAt(p);
    assert.ok(t >= previous - 1e-9);
    previous = t;
  }
  // The easing rushes at first: half the way is done well before half the time.
  assert.ok(easedTimeAt(0.5) < 0.5);
  assert.ok(easedTimeAt(0.5) * EDGE_ANIMATION_MS < EDGE_ANIMATION_MS / 2);
});

test('with no rows the layout is empty and keeps its defaults', () => {
  const at = edgeLinesLayout({ rows: [], tall: 0, hidden: 0, scrolled: 0, height: 0, ends: true });
  assert.deepEqual(at.lines, []);
  assert.equal(at.start, 0);
  assert.equal(at.pitch, EDGE_DEFAULT_PITCH);
  assert.equal(at.room, 0);
  assert.equal(EDGE_END_ROOM, 24);
});

test('the card goes only when the pointer is off the lines and the card and nothing holds it', () => {
  const away = { onLines: false, onCard: false, hold: false };
  assert.equal(edgeCardCloses(away), true);
  assert.equal(edgeCardCloses({ ...away, onLines: true }), false);
  assert.equal(edgeCardCloses({ ...away, onCard: true }), false);
  assert.equal(edgeCardCloses({ ...away, hold: true }), false);
});

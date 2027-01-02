/**
 * Tests of the empty board's starters: when they show, the requests they
 * send, the cards shown without embeds, and the sketch each leaves.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOARD_STARTERS, SKETCH_H, SKETCH_W, shownStarters, sketchWidth, starterSketch, startersOffered, type StarterChances } from '../src/lib/board-starters.ts';

const ready: StarterChances = {
  owner: true,
  canEdit: true,
  agent: { available: true, busy: false },
  blank: true,
  company: false,
  occupied: false,
};

describe('board starters', () => {
  it('show to the owner of an empty page while an agent takes requests now', () => {
    assert.equal(startersOffered(ready), true);
  });

  it('stay away from anyone else, a page with something on it, or a board with company', () => {
    assert.equal(startersOffered({ ...ready, owner: false }), false);
    assert.equal(startersOffered({ ...ready, canEdit: false }), false);
    assert.equal(startersOffered({ ...ready, blank: false }), false);
    assert.equal(startersOffered({ ...ready, company: true }), false);
    assert.equal(startersOffered({ ...ready, occupied: true }), false);
  });

  it('stay away while no agent would start on the request now', () => {
    assert.equal(startersOffered({ ...ready, agent: { available: false, busy: false } }), false);
    assert.equal(startersOffered({ ...ready, agent: { available: true, busy: true } }), false);
    assert.equal(startersOffered({ ...ready, agent: { available: true, busy: false, waitingForPerson: true } }), false);
    // Queued for an agent that is not listening, the request would wait for the person's next message.
    assert.equal(startersOffered({ ...ready, agent: { available: true, busy: false, wakesIdle: false } }), false);
    assert.equal(startersOffered({ ...ready, agent: { available: true, busy: false, wakesIdle: true } }), true);
  });

  it('ask for each kind of board in plain words', () => {
    assert.deepEqual(
      BOARD_STARTERS.map((starter) => [starter.label, starter.request]),
      [
        ['Diagram', 'Make a diagram on this board.'],
        ['Timeline', 'Make a timeline on this board.'],
        ['Brainstorm', 'Brainstorm on this board.'],
        ['Prototype', 'Make a clickable prototype on this board.'],
      ],
    );
  });

  it('leave out the prototype where embeds are off', () => {
    assert.deepEqual(shownStarters(false).map((starter) => starter.id), ['diagram', 'timeline', 'brainstorm']);
    assert.equal(shownStarters(true).length, 4);
  });

  it('sketch inside their box', () => {
    for (const { id } of BOARD_STARTERS) {
      const parts = starterSketch(id);
      assert.ok(parts.length > 4, id);
      for (const part of parts) {
        const points = part.kind === 'line' ? part.points : [[part.x, part.y], [part.x + part.w, part.y + part.h]];
        for (const [x, y] of points) assert.ok(x! >= 0 && x! <= SKETCH_W && y! >= 0 && y! <= SKETCH_H, `${id} at ${x},${y}`);
      }
    }
  });

  it('size the sketch to the window', () => {
    assert.equal(sketchWidth(1600, 1000), (440 * SKETCH_W) / SKETCH_H);
    assert.equal(sketchWidth(500, 1000), 452);
    assert.equal(sketchWidth(1600, 500), (120 * SKETCH_W) / SKETCH_H);
  });
});

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createCardInput, type CardInput } from '../src/shell/card-input.ts';

describe('a live card between its page and its board', () => {
  let card: CardInput;
  let up: object[];
  let down: object[];
  beforeEach(() => {
    up = [];
    down = [];
    card = createCardInput({ toBoard: (message) => up.push(message), toPage: (message) => down.push(message) });
  });

  it('says it listens, and passes what the board takes to each document of the page', () => {
    card.ready();
    assert.deepEqual(up, [{ openArtifacts: 'card_ready' }]);
    card.pageLoaded();
    assert.deepEqual(down, [], 'the board said nothing yet');
    card.fromBoard({ wheel: true });
    card.pageLoaded();
    const said = { openArtifacts: 'card_takes', takes: { keys: false, wheel: true, zoom: false, drag: false } };
    assert.deepEqual(down, [said, said]);
  });

  it('passes up only what the board takes', () => {
    const page = (): void => {
      card.fromPage({ key: 'ArrowRight' });
      card.fromPage({ gesture: { kind: 'wheel', x: 0, y: 0, dx: 0, dy: 1 } });
      card.fromPage({ gesture: { kind: 'zoom', x: 0, y: 0, dy: 1 } });
      card.fromPage({ gesture: { kind: 'drag-start', x: 0, y: 0, screenX: 1, screenY: 1 } });
    };
    page();
    assert.deepEqual(up, []);
    card.fromBoard({ keys: true, zoom: true });
    page();
    assert.deepEqual(up, [
      { openArtifacts: 'card_key', key: 'ArrowRight' },
      { openArtifacts: 'card_gesture', gesture: { kind: 'zoom', x: 0, y: 0, dy: 1 } },
    ]);
    card.fromPage({ key: 'Enter' });
    card.fromPage({ gesture: { kind: 'zoom' } });
    assert.equal(up.length, 2);
  });

  it('ends a drag the board takes no more', () => {
    card.fromBoard({ drag: true });
    card.fromBoard({});
    card.fromPage({ gesture: { kind: 'drag-move', screenX: 1, screenY: 1 } });
    card.fromPage({ gesture: { kind: 'drag-cancel', screenX: 1, screenY: 1 } });
    assert.deepEqual(up, [{ openArtifacts: 'card_gesture', gesture: { kind: 'drag-cancel', screenX: 1, screenY: 1 } }]);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { blankScreenWords, showKeyReader } from '../src/lib/show-keys.ts';

const key = (k: string, shiftKey = false) => ({ key: k, shiftKey, metaKey: false, ctrlKey: false, altKey: false });

describe('keys while presenting', () => {
  it('jumps to the first playable slide numbered at least the typed number on Enter', () => {
    const read = showKeyReader();
    const numbers = [1, 2, 4, 7];
    assert.equal(read(key('5'), numbers, '0 0', true), 'digit');
    assert.deepEqual(read(key('Enter'), numbers, '0 0', true), { slide: 3 });
    assert.equal(read(key('Enter'), numbers, '0 0', true), null);
  });

  it('forgets the digits once the show moves, and takes no digits without single keys', () => {
    const read = showKeyReader();
    read(key('2'), [1, 2, 3], '0 0', true);
    assert.equal(read(key('Enter'), [1, 2, 3], '1 0', true), null);
    assert.equal(read(key('2'), [1, 2, 3], '1 0', false), null);
  });

  it('leaves Enter to the grid or the focused button until a number is typed', () => {
    const read = showKeyReader();
    assert.equal(read(key('Enter'), [1, 2, 3], '0 0', true), null);
    read(key('1'), [1, 2, 3, 12], '0 0', true);
    assert.equal(read(key('2'), [1, 2, 3, 12], '0 0', true), 'digit');
    assert.deepEqual(read(key('Enter'), [1, 2, 3, 12], '0 0', true), { slide: 3 });
    read(key('2'), [1, 2, 3], '0 0', true);
    read(key('ArrowRight'), [1, 2, 3], '0 0', true);
    assert.equal(read(key('Enter'), [1, 2, 3], '0 0', true), null);
  });

  it('opens the grid, pauses and toggles full screen by letter only with single keys on; F5 always', () => {
    const read = showKeyReader();
    for (const [pressed, action] of [['g', 'grid'], ['G', 'grid'], ['s', 'pause'], ['f', 'fullscreen']] as const) {
      assert.equal(read(key(pressed, pressed === 'G'), [1], '0 0', true), action);
      assert.equal(read(key(pressed), [1], '0 0', false), null);
    }
    assert.equal(read({ ...key('\u043f'), code: 'KeyG' }, [1], '0 0', true), 'grid');
    assert.equal(read(key('F5'), [1], '0 0', false), 'start');
  });

  it('blanks the screen and steps with letters when single keys are on', () => {
    const read = showKeyReader();
    assert.deepEqual(read(key('b'), [1], '0 0', true), { blank: 'black' });
    assert.deepEqual(read(key(','), [1], '0 0', true), { blank: 'white' });
    assert.equal(read(key('b'), [1], '0 0', false), null);
    assert.deepEqual(read(key(' ', true), [1], '0 0', false), { step: -1 });
    assert.equal(blankScreenWords('end'), 'End of presentation');
  });
});

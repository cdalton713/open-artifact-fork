import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { roomDown, uprightSize } from '../src/lib/vertical-room.ts';

describe('upright text', () => {
  const upright = { position: 'absolute', 'writing-mode': 'vertical-rl', left: '100px' } as const;

  it('reaches the bottom of the slide at most', () => {
    assert.deepEqual(uprightSize({ ...upright, top: '200px' }, true), { height: 'max-content', maxHeight: '880px' });
    assert.equal(uprightSize(upright, true)?.maxHeight, '1080px');
    assert.equal(uprightSize({ ...upright, bottom: '80px' }, true)?.maxHeight, '1000px');
  });

  it('takes twice the offset off when centered', () => {
    const centered = { ...upright, transform: 'translateY(-50%)' };
    assert.equal(roomDown({ ...centered, top: '50%' }, 1080), 1080);
    assert.equal(roomDown({ ...centered, top: 'calc(50% + 100px)' }, 1080), 880);
    assert.equal(roomDown({ ...centered, top: 'calc(50% - 100px)' }, 1080), 880);
    assert.equal(roomDown({ ...centered, transform: 'translate(-50%, -50%)', top: '440px' }, 1080), 880);
  });

  it('has the whole height where nothing is left, and inside a group', () => {
    assert.equal(roomDown({ top: '1200px' }, 1080), 1080);
    assert.equal(uprightSize({ ...upright, top: '200px' }, false)?.maxHeight, '1080px');
  });

  it('leaves alone a height that is set, text in the flow and level text', () => {
    assert.equal(uprightSize({ ...upright, top: '200px', height: '300px' }, true), null);
    assert.equal(uprightSize({ ...upright, top: '0', bottom: '0' }, true), null);
    assert.equal(uprightSize({ 'writing-mode': 'vertical-rl' }, true), null);
    assert.equal(uprightSize({ position: 'absolute', top: '200px' }, true), null);
  });
});

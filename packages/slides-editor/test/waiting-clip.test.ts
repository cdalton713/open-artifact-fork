import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { waitingClip } from '../src/lib/waiting-clip.ts';

describe('the clip a step forward starts', () => {
  it('is the first whose step has played', () => {
    const clips = [{ after: '2' }, {}, { after: '1' }];
    assert.equal(waitingClip(clips, 0), 1);
    assert.equal(waitingClip([clips[0]!, clips[2]!], 0), -1);
    assert.equal(waitingClip([clips[0]!, clips[2]!], 1), 1);
    assert.equal(waitingClip([clips[0]!, clips[2]!], 2), 0);
    assert.equal(waitingClip([{ after: '50' }], Infinity), 0);
    assert.equal(waitingClip([], Infinity), -1);
  });

  it('is never one left to its play button, unless it has the focus', () => {
    assert.equal(waitingClip([{ after: 'none' }], Infinity), -1);
    assert.equal(waitingClip([{}, { after: 'none', focused: true }], 0), 1);
    assert.equal(waitingClip([{}, { after: '9', focused: true }], 0), 1);
  });
});

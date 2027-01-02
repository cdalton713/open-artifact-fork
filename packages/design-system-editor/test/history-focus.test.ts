import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { historyLanding } from '../src/history/history-focus.ts';

const asset = (name: string): string => `ds-asset-${encodeURIComponent(name)}`;
const token = (name: string): string => `ds-token-${encodeURIComponent(name)}`;

describe('focus after undo and redo', () => {
  it('stays on the same row when it is still there', () => {
    assert.equal(historyLanding({ id: token('a'), ids: [token('a'), token('b')] }, [token('b'), token('a')]), token('a'));
  });

  it('follows a renamed tile to its new name', () => {
    const before = { id: asset('logos/new.png'), ids: [asset('logos/a.png'), asset('logos/new.png')] };
    assert.equal(historyLanding(before, [asset('logos/a.png'), asset('logos/old.png')]), asset('logos/old.png'));
  });

  it('follows a tile moved to another group by its file name', () => {
    const before = { id: asset('logos/mark.svg'), ids: [asset('logos/mark.svg'), asset('icons/x.svg'), asset('icons/y.svg')] };
    const after = [asset('icons/mark.svg'), asset('icons/x.svg'), asset('icons/y.svg'), asset('photos/z.jpg'), asset('photos/w.jpg')];
    assert.equal(historyLanding(before, after), asset('icons/mark.svg'));
  });

  it('goes to the row now in its place, or the one before it at the end', () => {
    const ids = [token('a'), token('b'), token('c')];
    assert.equal(historyLanding({ id: token('b'), ids }, [token('a'), token('c')]), token('c'));
    assert.equal(historyLanding({ id: token('c'), ids }, [token('a'), token('b')]), token('b'));
  });

  it('answers null when the section has no rows left', () => {
    assert.equal(historyLanding({ id: token('a'), ids: [token('a')] }, []), null);
  });
});

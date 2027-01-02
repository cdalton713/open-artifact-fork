import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyCanvas, type BoardEntry, type Canvas } from '@openartifactsai/design-core';
import { exportPages, otherPagesHaveArtboards, pageFolders, pngWithin, stillOnPage, viewTime } from '../src/lib/export-pages.ts';

const at = (x: number, y: number, more: Partial<BoardEntry> = {}): BoardEntry => ({ x, y, w: 100, h: 100, ...more });

const canvas = (): Canvas => ({
  ...emptyCanvas(),
  pages: [{ id: 'one', name: 'Drafts' }, { id: 'two', name: '  ' }, { id: 'none', name: 'Notes only' }, { id: 'loose', name: 'Pieces' }],
  boards: {
    'b.dc.html': at(200, 0, { page: 'one' }),
    'a.dc.html': at(0, 0, { page: 'one' }),
    'low.dc.html': at(0, 300, { page: 'one' }),
    'c.dc.html': at(0, 0, { page: 'two' }),
    'piece.dc.html': at(0, 0, { page: 'loose', frameless: true }),
  },
  order: ['b.dc.html', 'low.dc.html', 'a.dc.html', 'c.dc.html', 'piece.dc.html'],
});

describe('the pages an export of every page holds', () => {
  it('takes each page with framed artboards, the current one first, in canvas position order', () => {
    const pages = exportPages(canvas(), 'two');
    assert.deepEqual(pages.map((page) => [page.id, page.name, page.number]), [['two', 'Page 2', 2], ['one', 'Drafts', 1]]);
    assert.deepEqual(pages[1]!.boards, ['a.dc.html', 'b.dc.html', 'low.dc.html']);
  });

  it('is offered only when another page has a framed artboard', () => {
    assert.equal(otherPagesHaveArtboards(canvas(), 'one'), true);
    const alone = canvas();
    delete alone.boards['c.dc.html'];
    alone.order = alone.order.filter((path) => path !== 'c.dc.html');
    assert.equal(otherPagesHaveArtboards(alone, 'one'), false, 'loose pieces do not count');
    assert.equal(otherPagesHaveArtboards(alone, 'none'), true);
  });

  it('knows an artboard that was deleted, moved or lost its frame', () => {
    const doc = canvas();
    assert.equal(stillOnPage(doc, 'a.dc.html', 'one'), true);
    assert.equal(stillOnPage(doc, 'a.dc.html', 'two'), false);
    assert.equal(stillOnPage(doc, 'gone.dc.html', 'one'), false);
    assert.equal(stillOnPage(doc, 'piece.dc.html', 'loose'), false);
  });
});

describe('a page’s folder in the .zip', () => {
  const folders = (...names: string[]) => [...pageFolders(names.map((name, index) => ({ id: String(index), name, number: index + 1 }))).values()];

  it('cleans what a file system refuses and keeps 60 characters', () => {
    assert.deepEqual(folders('a/b: c?', '...', 'x'.repeat(80)), ['a b c', 'Page 2', 'x'.repeat(60)]);
    assert.deepEqual(folders(`${'y'.repeat(59)}. z`), ['y'.repeat(59)], 'no dot or space left at the cut');
  });

  it('puts _ after a device name', () => {
    assert.deepEqual(folders('con', 'CON.notes', 'com1', 'console', '_con'), ['con_', 'CON_.notes', 'com1_', 'console', '_con']);
  });

  it('numbers names that differ only in case, in page order', () => {
    const made = pageFolders([{ id: 'late', name: 'home', number: 3 }, { id: 'early', name: 'Home', number: 1 }]);
    assert.deepEqual([made.get('early'), made.get('late')], ['Home', 'home (2)']);
  });
});

describe('how far an export of every page goes', () => {
  const sized = (bytes: number) => new Blob([new Uint8Array(bytes)]);

  it('tries the next size when a picture is too big, and gives up after the last', async () => {
    const tried: number[] = [];
    const capture = async (scale: number) => { tried.push(scale); return sized(scale * 10); };
    assert.equal((await pngWithin([2, 1], capture, 20))!.size, 20);
    assert.equal((await pngWithin([2, 1], capture, 19))!.size, 10);
    assert.equal(await pngWithin([2, 1], capture, 9), null);
    assert.deepEqual(tried, [2, 2, 1, 2, 1]);
  });

  it('counts only time in view, and at most a minute between two readings', () => {
    let now = 0;
    let hidden = false;
    const spent = viewTime(() => now, () => hidden);
    now = 5_000;
    hidden = true;
    assert.equal(spent(), 5_000);
    now = 3_600_000;
    hidden = false;
    assert.equal(spent(), 5_000, 'hidden time');
    now += 2_000;
    assert.equal(spent(), 7_000);
    now += 3_600_000;
    assert.equal(spent(), 67_000, 'a sleeping computer');
  });
});

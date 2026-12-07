import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLibraryApi, type FetchLike } from '../src/lib/api.ts';
import {
  CENTER,
  arrowMove,
  canReposition,
  cover,
  moveFocus,
  placementStyle,
  refusedFile,
  sharpScale,
  smallestJpeg,
  thumbnailProblem,
  wordsProblem,
} from '../src/lib/thumbnail-picture.ts';

describe('thumbnail picture', () => {
  it('covers the thumbnail from the middle by default, and from the focus point when moved', () => {
    // A square image covers 1200×630 at 1200×1200: 570 px to spare in height.
    assert.deepEqual(cover({ width: 1200, height: 630 }, { width: 600, height: 600 }), { x: 0, y: -285, width: 1200, height: 1200 });
    assert.equal(cover({ width: 1200, height: 630 }, { width: 600, height: 600 }, { x: 0.5, y: 0 }).y + 0, 0);
    assert.deepEqual(cover({ width: 1200, height: 630 }, { width: 600, height: 600 }, { x: 0.5, y: 1 }), { x: 0, y: -570, width: 1200, height: 1200 });
  });

  it('moves only the way the image overflows, following the pointer, and stops at its edges', () => {
    const tall = { width: 600, height: 600 };
    assert.equal(canReposition(tall), true);
    assert.equal(canReposition({ width: 2400, height: 1260 }), false, 'exactly the thumbnail’s shape');
    // Dragging down by a tenth of the thumbnail shows more of the top: the focus goes up.
    const moved = moveFocus(CENTER, tall, 0.3, 0.1);
    assert.equal(moved.x, 0.5, 'no room sideways');
    assert.ok(moved.y < 0.5);
    assert.deepEqual(moveFocus(CENTER, tall, 0, 10), { x: 0.5, y: 0 });
    assert.deepEqual(moveFocus(CENTER, tall, 0, -10), { x: 0.5, y: 1 });
  });

  it('moves 2% per arrow key, 10% with Shift, and ignores other keys', () => {
    assert.deepEqual(arrowMove('ArrowLeft', false), [-0.02, 0]);
    assert.deepEqual(arrowMove('ArrowDown', true), [0, 0.1]);
    assert.equal(arrowMove('Enter', false), null);
  });

  it('places the preview as percentages of its box', () => {
    const style = placementStyle({ width: 600, height: 600 }, { x: 0.5, y: 1 });
    assert.equal(style.width, '100%');
    assert.equal(style.height, `${(1200 / 630) * 100}%`);
    assert.equal(style.top, `${(-570 / 630) * 100}%`);
  });

  it('keeps the best JPEG quality under 1 MB, else the smallest', () => {
    const tried: number[] = [];
    const sized = (bytes: Record<number, number>) => (quality: number): string => {
      tried.push(quality);
      return 'x'.repeat(Math.ceil(bytes[quality]! / 0.75));
    };
    smallestJpeg(sized({ 0.9: 2e6, 0.7: 9e5, 0.5: 5e5 }));
    assert.deepEqual(tried, [0.9, 0.7]);
    tried.length = 0;
    const last = smallestJpeg(sized({ 0.9: 3e6, 0.7: 2e6, 0.5: 1.5e6 }));
    assert.deepEqual(tried, [0.9, 0.7, 0.5]);
    assert.equal(last.length, Math.ceil(1.5e6 / 0.75));
  });

  it('draws sharper only from an image with pixels to spare, up to 1.6 times', () => {
    assert.equal(sharpScale({ width: 4000, height: 3000 }), 1.6);
    assert.equal(sharpScale({ width: 1500, height: 2000 }), 1.25);
    assert.ok(sharpScale({ width: 800, height: 600 }) < 1);
  });

  it('takes PNG and JPEG files under 50 MB', () => {
    assert.equal(refusedFile({ type: 'image/png', size: 10 }), null);
    assert.equal(refusedFile({ type: 'image/gif', size: 10 }), 'wrongType');
    assert.equal(refusedFile({ type: 'image/jpeg', size: 50_000_001 }), 'tooLarge');
  });

  it('names what went wrong from the status', () => {
    assert.equal(thumbnailProblem(400, true), 'unreadable');
    assert.equal(thumbnailProblem(400, false), 'thumbnailFailed');
    assert.equal(thumbnailProblem(422, false), 'noThumbnail');
    assert.equal(thumbnailProblem(401, false), 'sessionExpired');
    assert.equal(thumbnailProblem(404, true), 'refused');
    assert.equal(thumbnailProblem(500, true), 'thumbnailFailed');
    assert.equal(wordsProblem(403), 'refused');
    assert.equal(wordsProblem(502), 'failed');
  });

  it('sends the chosen JPEG as JSON, and null to go back to the captured one', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 'art_1', thumbnailPicked: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const api = createLibraryApi({ fetch });
    const view = await api.pickThumbnail('art_1', 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(view.thumbnailPicked, true);
    assert.equal(calls[0]!.url, '/api/open-artifacts.artifacts.thumbnail.pick');
    assert.equal(calls[0]!.init?.method, 'POST');
    assert.equal(new Headers(calls[0]!.init?.headers).get('Content-Type'), 'application/json');
    assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), { id: 'art_1', picture: 'data:image/jpeg;base64,/9j/2Q==' });
    await api.pickThumbnail('art_1', null);
    assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), { id: 'art_1', picture: null });
  });
});

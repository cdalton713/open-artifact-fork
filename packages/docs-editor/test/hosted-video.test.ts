import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { schema } from '../src/editor/schema.ts';
import { showsVideo } from '../src/images/geometry.ts';
import { hostedPlayerUrl, readPlayerMessage } from '../src/images/hosted-player.ts';
import { removedWords } from '../src/images/removed-said.ts';
import { lookupRefusal } from '../src/images/video-title.ts';
import { MEDIA_PICKS, ORDERED_ITEMS, slashItems } from '../src/insert/slash-items.ts';

const ID = 'jNQXAC9IVRw';
const PAGE = `https://www.youtube.com/watch?v=${ID}`;

describe('a YouTube video in the page', () => {
  it('counts as a video, not as a picture from the web', () => {
    const video = schema.nodes.media!.create({ src: PAGE, alt: 'Zoo' });
    assert.ok(showsVideo(video.attrs) && !showsVideo({ src: 'https://example.com/a.png' }));
    assert.equal(removedWords(video), 'Video removed');
  });

  it('starts as it loads, from where the link says, and knows the page it is on', () => {
    const url = new URL(hostedPlayerUrl({ id: ID, start: 90 }, 'http://127.0.0.1:4000'));
    assert.equal(url.origin + url.pathname, `https://www.youtube-nocookie.com/embed/${ID}`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { playsinline: '1', start: '90', enablejsapi: '1', origin: 'http://127.0.0.1:4000', autoplay: '1' });
  });

  it('reads what the player says of itself, and nothing else', () => {
    const say = (message: object) => readPlayerMessage(JSON.stringify(message));
    assert.deepEqual(say({ event: 'infoDelivery', info: { playerState: 1 } }), { kind: 'playing' });
    assert.deepEqual(say({ event: 'onStateChange', info: 2 }), { kind: 'paused' });
    assert.deepEqual(say({ event: 'initialDelivery', info: { playerState: 0 } }), { kind: 'ended' });
    assert.deepEqual(say({ event: 'onError', info: 150 }), { kind: 'error' });
    assert.deepEqual(say({ event: 'onAutoplayBlocked' }), { kind: 'blocked' });
    assert.deepEqual(say({ event: 'infoDelivery', info: { currentTime: 3 } }), { kind: 'alive' });
    for (const other of ['not json', '3', 'null', undefined, { hello: 1 }]) assert.equal(readPlayerMessage(other), null);
  });

  it('tells a private video from a missing one, and neither from a lookup that failed', () => {
    assert.deepEqual([401, 403, 400, 404, 200, 429, 500].map(lookupRefusal), ['private', 'private', 'missing', 'missing', null, null, null]);
  });

  it('is offered in the slash menu by what it is and where it comes from', () => {
    const place = { inTable: false, inQuoteOrItem: false, canPickImage: true, canFootnote: true };
    assert.ok(ORDERED_ITEMS.some(item => item.label === 'Embed a video link') && !MEDIA_PICKS.some(item => item.id === 'video-link'));
    for (const query of ['embed', 'youtube', 'video']) assert.ok(slashItems(query, place).some(item => item.id === 'video-link'), query);
  });
});

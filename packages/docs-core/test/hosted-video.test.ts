import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Block, blocksToMarkdown, hostedVideoAttrs, hostedVideoLine, hostedVideoOf, isAtom, isVideoMedia, parseMarkdown, videoStills, walk, youtubeLinkOf } from '../src/index.ts';

const ID = 'jNQXAC9IVRw';
const PAGE = `https://www.youtube.com/watch?v=${ID}`;
let serial = 0;
const ids = { take: () => `t-${++serial}` };
const parse = (markdown: string) => parseMarkdown(markdown, ids, {}, {});
const media = (blocks: Block[]) => [...walk(blocks)].flatMap(({ block }) => block.inline ?? []).flatMap(item => (isAtom(item) && item.atom === 'media' ? [item.attrs] : []));

describe('YouTube videos in a doc', () => {
  it('reads every kind of link to one video, with where it starts', () => {
    for (const link of [PAGE, `https://youtu.be/${ID}?si=abc`, `https://m.youtube.com/watch?app=desktop&v=${ID}`, `https://music.youtube.com/watch?v=${ID}`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}`])
      assert.equal(youtubeLinkOf(link)?.url, PAGE, link);
    assert.equal(youtubeLinkOf(`https://youtu.be/${ID}?t=1m30s`)?.url, `${PAGE}&t=90s`);
    assert.equal(youtubeLinkOf(`${PAGE}#t=1h2m3s`)?.start, 3723);
  });

  it('takes no channel, playlist, other site or script for a video', () => {
    for (const link of ['https://www.youtube.com/@jawed', 'https://www.youtube.com/embed/videoseries?list=PL1', 'https://vimeo.com/76979871', `https://youtube.com.evil.test/watch?v=${ID}`, `https://evil.test/?u=${PAGE}`, `javascript:alert("${PAGE}")`, `https://www.youtube.com/watch?v=${ID}"onload=x`, '', null, 3])
      assert.equal(youtubeLinkOf(link), null, String(link));
  });

  it('is a media atom with the video’s page and title; a stored file or a picture is not one', () => {
    assert.deepEqual(hostedVideoAttrs(`https://youtu.be/${ID}`, '  Me at\n the zoo '), { src: PAGE, alt: 'Me at the zoo' });
    assert.deepEqual(hostedVideoAttrs(`https://youtu.be/${ID}`), { src: PAGE });
    assert.equal(hostedVideoAttrs(PAGE, 'x'.repeat(400))?.alt?.length, 300);
    assert.deepEqual(hostedVideoOf({ src: PAGE, alt: 'Zoo' }), { id: ID, url: PAGE, title: 'Zoo' });
    assert.equal(hostedVideoOf({ src: PAGE, blob: 'blob/abc' }), null);
    assert.equal(hostedVideoOf({ src: 'https://example.com/a.png' }), null);
    assert.ok(isVideoMedia({ src: PAGE }) && isVideoMedia({ blob: 'blob/a', mime: 'video/mp4' }) && !isVideoMedia({ blob: 'blob/a', mime: 'image/png' }));
    assert.equal(hostedVideoLine({ id: ID, url: PAGE, title: '' }), `▶ YouTube video (youtube.com/watch?v=${ID})`);
  });

  it('goes through markdown and back, as an agent reads it and as a file holds it', () => {
    const title = 'Zoo [4K] *live* | part 1';
    const blocks = parse(`![${title.replace(/([[\]*|])/g, '\\$1')}](https://youtu.be/${ID}?t=5)`);
    const attrs = { src: `${PAGE}&t=5s`, alt: title };
    assert.deepEqual(media(blocks), [attrs]);
    const read = blocksToMarkdown(blocks);
    assert.match(read, /^!\[Zoo .*\]\(https:\/\/www\.youtube\.com\/watch\?v=jNQXAC9IVRw&t=5s\)$/);
    assert.deepEqual(media(parse(read)), [attrs]);
    const file = blocksToMarkdown(blocks, { stills: true });
    assert.ok(file.startsWith('[![') && file.includes(videoStills(ID)[1]) && file.endsWith(`](${PAGE}&t=5s)`), file);
    assert.deepEqual(media(parse(file)), [attrs]);
  });

  it('leaves links and linked pictures that are not a video as they were', () => {
    assert.deepEqual(media(parse(`[Watch it](${PAGE})`)), []);
    assert.deepEqual(media(parse(`[![Badge](https://example.com/badge.png)](${PAGE})`)), []);
    assert.deepEqual(media(parse(`[![Other](${videoStills('AAAAAAAAAAA')[1]})](${PAGE})`)), []);
  });
});

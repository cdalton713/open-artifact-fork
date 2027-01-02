import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EmbedNode, SlideNode } from '@openartifactsai/slides-core';
import { copiedNode, packPictures, readStills, unpackPictures } from '../src/lib/frame-picture.ts';

const frame: EmbedNode = {
  kind: 'embed',
  scene: true,
  ariaLabel: 'Drifting dots',
  html: '<script>frame(() => {})</script>',
  style: { position: 'absolute', left: '0px', top: '0px', width: '1920px', height: '1080px' },
};
const drawn = (length: number): string => 'data:image/png;base64,'.padEnd(length, 'A');

describe('a copy of a code frame', () => {
  it('is its picture, filling the same frame', () => {
    assert.deepEqual(copiedNode(frame, { drawn: drawn(70 * 1024), src: '/_blob/dots' }), {
      kind: 'image',
      src: '/_blob/dots',
      alt: 'Drifting dots',
      style: { ...frame.style, 'object-fit': 'fill' },
    });
  });
  it('is the frame itself when the picture is too long, not drawn or not stored', () => {
    assert.equal(copiedNode(frame, { drawn: drawn(71_681), src: '/_blob/dots' }), frame);
    assert.equal(copiedNode(frame, { drawn: drawn(80 * 1024), src: '/_blob/dots' }), frame);
    assert.equal(copiedNode(frame, undefined), frame);
    assert.equal(copiedNode(frame, { drawn: drawn(100) }), frame);
  });
  it('has no alt text when the frame has no label', () => {
    const { ariaLabel: _label, ...unnamed } = frame;
    assert.equal('alt' in copiedNode(unnamed, { drawn: drawn(71_680), src: '/_blob/dots' }), false);
  });
  it('leaves an ordinary embed alone', () => {
    const { scene: _scene, ...page } = frame;
    assert.equal(copiedNode(page, { drawn: drawn(100), src: '/_blob/dots' }), page);
  });
});

describe('code frames on the clipboard', () => {
  const words: SlideNode = { kind: 'text', tag: 'p', style: {}, runs: [{ text: 'Hi' }] };
  const second: EmbedNode = { ...frame, html: '<script>second</script>' };
  const pictures = new Map<SlideNode, string>([[frame, drawn(100)], [second, drawn(200)]]);

  it('travel as pictures and get the addresses their pictures are stored under', () => {
    const { nodes, stills } = packPictures([words, frame, second], (node) => pictures.get(node));
    assert.deepEqual(stills, [drawn(100), drawn(200)]);
    assert.deepEqual(nodes.map((node) => node.kind), ['text', 'image', 'image']);
    const here = unpackPictures(nodes, stills, (still) => `/_blob/${still.length}`);
    assert.deepEqual(here.map((node) => (node.kind === 'image' ? node.src : null)), [null, '/_blob/100', '/_blob/200']);
  });
  it('travel as they are without a picture that is short enough', () => {
    assert.deepEqual(packPictures([frame, second], () => undefined), { nodes: [frame, second], stills: [] });
    assert.deepEqual(packPictures([frame], () => drawn(80 * 1024)), { nodes: [frame], stills: [] });
  });
  it('come out as an empty frame when the picture could not be stored', () => {
    const { nodes, stills } = packPictures([frame], () => drawn(100));
    const [empty] = unpackPictures(nodes, stills, () => undefined);
    assert.equal(empty?.kind, 'image');
    assert.equal('src' in empty!, false);
  });
  it('are read from a clipboard only as short pictures, each at its place', () => {
    assert.deepEqual(readStills([drawn(100), 7, 'https://a.example/x.png', drawn(80 * 1024)]), [drawn(100), '', '', '']);
    assert.deepEqual(readStills(undefined), []);
    assert.deepEqual(readStills({ 0: drawn(100) }), []);
  });
  it('leaves other pictures alone', () => {
    const photo: SlideNode = { kind: 'image', src: '/_blob/0123456789abcdef0123456789abcdef', style: {} };
    assert.deepEqual(unpackPictures([photo], [drawn(100)], () => '/_blob/other'), [photo]);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, patchSourceSlide, readSourceSlide, serializeSlide, type Slide } from '../src/index.ts';

const AT = 'position:absolute;left:10px;top:10px;width:300px;height:60px';
const compile = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's' });
const deck = createSourceDeck('');
const readSource = (html: string) => readSourceSlide(html, deck, { id: 's', index: 0 });

describe('builds that come in piece by piece', () => {
  it('reads and writes lines and points after the effect', () => {
    for (const build of ['fade lines', 'rise 2 lines', 'fade 3 auto points']) {
      const { slide, diagnostics } = compile(`<p data-build-in="${build}" style="${AT}">a<br>b</p>`);
      assert.deepEqual(diagnostics, []);
      assert.ok(serializeSlide(slide).includes(`data-build-in="${build}"`), build);
    }
    assert.deepEqual(compile(`<ul data-build-in="fade points 2" style="${AT}"><li>a</li></ul>`).slide.children[0]!.buildIn, { effect: 'fade', order: 2, by: 'points' });
  });

  it('reads and writes the element whose click plays them, beside the lines', () => {
    for (const [build, spec] of [
      ['fade 2 lines on:map', { effect: 'fade', order: 2, by: 'lines', trigger: 'map' }],
      ['rise auto points on:map', { effect: 'rise', auto: true, by: 'points', trigger: 'map' }],
      ['fade on:map', { effect: 'fade', trigger: 'map' }],
    ] as const) {
      const { slide, diagnostics } = compile(`<ul data-build-in="${build}" style="${AT}"><li>a</li><li>b</li></ul>`);
      assert.deepEqual(diagnostics, []);
      assert.deepEqual(slide.children[0]!.buildIn, spec);
      assert.ok(serializeSlide(slide).includes(`data-build-in="${build}"`), build);
    }
  });

  it('has only entrances, of lists, texts and boxes, come apart', () => {
    const out = compile(`<p data-build-out="fade lines" style="${AT}">a</p>`);
    assert.deepEqual(out.slide.children[0]!.buildOut, { effect: 'fade' });
    assert.match(out.diagnostics[0]!.message, /is not an order 1.50, auto, lines, points or on:id; ignored/);
    const rule = compile(`<hr data-build-in="fade lines" style="${AT}">`);
    assert.deepEqual(rule.slide.children[0]!.buildIn, { effect: 'fade' });
    assert.match(rule.diagnostics[0]!.message, /this is not a list, text or box, so it comes in on one click/);
  });

  it('goes into a source slide', () => {
    const html = `<section id="s"><p data-build-in="fade 1" style="${AT}">a<br>b</p></section>`;
    const { slide } = readSource(html);
    const next: Slide = { ...slide, children: slide.children.map((child) => ({ ...child, buildIn: { effect: 'fade', order: 1, by: 'lines' } })) };
    assert.match(patchSourceSlide(html, slide, next, deck, { id: 's', index: 0 }) ?? '', /data-build-in="fade 1 lines"/);
  });
});

describe('clips that come after a step', () => {
  const BLOB = `/_blob/${'a'.repeat(32)}`;
  const upload = (attrs: string): string => `<img src="${BLOB}" data-video="${BLOB}" ${attrs} style="${AT}">`;
  const hosted = (attrs: string): string => `<img src="${BLOB}" data-video-youtube="dQw4w9WgXcQ" ${attrs} style="${AT}">`;
  const read = (body: string) => {
    const { slide, diagnostics } = compile(body);
    const node = slide.children[0]!;
    assert.ok(node.kind === 'image' && node.video);
    return { slide, after: node.video.after, messages: diagnostics.map((note) => note.message).filter((message) => message.includes('data-video-after')) };
  };

  it('is read on a clip that waits for a click, uploaded or hosted, and written back', () => {
    for (const body of [upload('data-video-start="click" data-video-after="2"'), hosted('data-video-after="2"')]) {
      const { slide, after, messages } = read(body);
      assert.equal(after, 2);
      assert.deepEqual(messages, []);
      assert.match(serializeSlide(slide), /data-video-after="2"/);
    }
    assert.equal(read(upload('data-video-start="click" data-video-after="none"')).after, 'none');
  });

  it('is dropped with a word where the clip starts by itself, or it names no step', () => {
    for (const attrs of ['data-video-after="2"', 'data-video-start="click" data-video-after="51"', 'data-video-start="click" data-video-after="soon"']) {
      const { slide, after, messages } = read(upload(attrs));
      assert.equal(after, undefined, attrs);
      assert.equal(messages.length, 1, attrs);
      assert.doesNotMatch(serializeSlide(slide), /data-video-after/);
    }
  });

  it('goes into a source slide', () => {
    const html = `<section id="s">${upload('data-video-start="click" data-video-after="2"')}</section>`;
    const { slide } = readSource(html);
    const node = slide.children[0]!;
    assert.ok(node.kind === 'image' && node.video);
    assert.equal(node.video.after, 2);
    const next: Slide = { ...slide, children: [{ ...node, video: { ...node.video, after: 5 } }] };
    assert.match(patchSourceSlide(html, slide, next, deck, { id: 's', index: 0 }) ?? '', /data-video-after="5"/);
  });
});

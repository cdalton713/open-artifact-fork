import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { ZipArchive } from '../src/import/zip-read.ts';
import { linkOfObject, objectLinkXml, wordsLinkXml, type LinkPlaces, type LinkTarget } from '../src/services/export/object-links.ts';
import { textBodyXml, writePptx, type SlideElement, type TextRun } from '../src/services/export/ooxml.ts';

const PLACE = 'position:absolute;left:100px;top:100px;width:200px;height:100px';
const BLOB = '/_blob/0123456789abcdef0123456789abcdef';
const PLACES: LinkPlaces = {
  ids: ['a', 'b', 'c'],
  at: 1,
  linkedSlide: (href) => (href === 'https://deck.example/#c' ? 'c' : null),
};
const ids = { link: (href: string) => `web:${href}`, jump: (slide: number) => `slide:${slide}` };

const linkOf = (html: string, path: number[] = [0], places = PLACES): LinkTarget | undefined => {
  const { slide } = compileSlide(`<section id="b">${html}</section>`, { id: 'b', lints: false });
  return linkOfObject(slide, path, places);
};
const card = (attrs: string): string => `<div ${attrs} style="${PLACE};background:#ff0000"></div>`;

describe('where an object links', () => {
  it('reads an address, a slide and a step of the show', () => {
    assert.deepEqual(linkOf(card('data-href="https://example.org/"')), { href: 'https://example.org/' });
    assert.deepEqual(linkOf(card('data-href="#c"')), { slide: 3 });
    assert.deepEqual(linkOf(card('data-href="https://deck.example/#c"')), { slide: 3 });
    assert.deepEqual(linkOf(card('data-href="next"')), { step: 'nextslide' });
    assert.deepEqual(linkOf(card('data-href="previous"')), { step: 'previousslide' });
    assert.deepEqual([linkOf(card('data-href="first"')), linkOf(card('data-href="last"'))], [{ step: 'firstslide' }, { step: 'lastslide' }]);
    assert.equal(linkOf(card('')), undefined);
  });

  it('is nowhere when the click would do nothing in the show', () => {
    assert.equal(linkOf(card('data-href="#gone"')), undefined);
    assert.equal(linkOf(card('data-href="next"'), [0], { ...PLACES, at: 2 }), undefined);
    assert.equal(linkOf(card('data-href="previous"'), [0], { ...PLACES, at: 0 }), undefined);
  });

  it('stays out of the file for a locked object', () => {
    assert.equal(linkOf(card('data-locked data-href="next"')), undefined);
  });

  it('holds for everything a linked box holds, below a link of its own', () => {
    const box = (inner: string): string => `<div data-href="#a" style="${PLACE};display:flex">${inner}</div>`;
    assert.deepEqual(linkOf(box('<p>One</p>'), [0, 0]), { slide: 1 });
    assert.deepEqual(linkOf(box(`<img src="${BLOB}" alt="A" data-href="#c" style="width:20px;height:20px">`), [0, 0]), { slide: 3 });
  });

  it('is the page of a hosted video for its picture', () => {
    const found = linkOf(`<img src="${BLOB}" alt="A" data-video-youtube="dQw4w9WgXcQ" style="${PLACE}">`);
    assert.ok(found && 'href' in found);
    assert.match(found.href, /^https:\/\/(?:www\.)?youtu/);
  });
});

describe('links in the file', () => {
  it('writes each kind of click', () => {
    assert.equal(objectLinkXml({ href: 'https://example.org/' }, ids), '<a:hlinkClick r:id="web:https://example.org/"/>');
    assert.equal(objectLinkXml({ slide: 3 }, ids), '<a:hlinkClick r:id="slide:3" action="ppaction://hlinksldjump"/>');
    assert.equal(objectLinkXml({ step: 'nextslide' }, ids), '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/>');
    assert.match(wordsLinkXml({ slide: 3 }, ids), /^<a:hlinkClick r:id="slide:3" action="[^"]+"><a:extLst>.*val="tx"\/><\/a:ext><\/a:extLst><\/a:hlinkClick>$/);
  });

  it('keeps linked words in their own color, underlined only where they are', () => {
    const words = (run: Partial<TextRun>): string => textBodyXml({ paragraphs: [{ runs: [{ text: 'Read', size: 40, ...run }], endSize: 40 }], inset: { l: 0, t: 0, r: 0, b: 0 } }, ids);
    const plain = words({ href: 'https://example.org/', underline: false, color: { hex: 'FF0000', alpha: 1 } });
    assert.match(plain, /<a:rPr[^>]* u="none"[^>]*><a:solidFill><a:srgbClr val="FF0000"\/><\/a:solidFill><a:hlinkClick [^>]*><a:extLst>.*hlinkClr/);
    assert.match(words({ href: 'https://example.org/', underline: true }), / u="sng"/);
  });

  it('puts the click on pictures, shapes and every shape of an icon, beside their description', async () => {
    const box = { x: 100, y: 100, w: 200, h: 100 };
    const fill = { type: 'solid', color: { hex: 'FF0000', alpha: 1 } } as const;
    const elements: SlideElement[] = [
      { type: 'shape', name: 'Card', box, geometry: { preset: 'rect' }, fill, description: 'Next page', link: { step: 'nextslide' } },
      { type: 'group', name: 'Icon', box, description: 'Arrow', link: { href: 'https://example.org/' }, shapes: [1, 2].map((n) => ({ type: 'shape', name: `Part ${n}`, box, geometry: { preset: 'rect' }, fill })) },
      { type: 'picture', name: 'Photo', box, media: 'photo', description: 'A photo', link: { slide: 1 } },
      { type: 'picture', name: 'Plain', box, media: 'photo', description: 'Another' },
    ];
    const zip = new ZipArchive(await writePptx({ title: 'Links', slides: [{ elements }], media: [{ key: 'photo', type: 'png', data: Uint8Array.of(1, 2, 3) }] }));
    const slide = (await zip.readText('ppt/slides/slide1.xml'))!;
    const properties = (name: string): string => new RegExp(`<p:cNvPr id="\\d+" name="${name}".*?(?:/>|</p:cNvPr>)(?=<p:cNv)`).exec(slide)![0];
    assert.match(properties('Card'), /descr="Next page".*hlinkshowjump\?jump=nextslide/);
    assert.match(properties('Icon'), /descr="Arrow"/);
    for (const name of ['Part 1', 'Part 2']) assert.match(properties(name), /<a:hlinkClick r:id="rId\d+"\/>/);
    assert.match(properties('Photo'), /descr="A photo".*hlinksldjump/);
    assert.doesNotMatch(properties('Plain'), /hlinkClick/);
    assert.match((await zip.readText('ppt/slides/_rels/slide1.xml.rels'))!, /Target="https:\/\/example\.org\/" TargetMode="External"/);
  });
});

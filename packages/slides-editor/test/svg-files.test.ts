import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type ImageNode, type Slide } from '@openartifactsai/slides-core';
import { cropRefusal } from '../src/components/stage/crop.ts';
import { pictureSources } from '../src/lib/shown-pictures.ts';
import { artifactFile, notePictureType, shownCrop, svgPicture } from '../src/lib/svg-files.ts';
import { readPictureTypes } from '../src/services/export/picture-types.ts';

const upload = (digit: string): string => `/_blob/${digit.repeat(32)}`;

function slideWith(...pictures: string[]): Slide {
  const html = `<section class="slide">${pictures.map((src, i) => `<img src="${src}" data-crop="2 50% 50%" data-flip="x" style="position:absolute;left:${i * 300}px;top:0;width:200px;height:100px">`).join('')}</section>`;
  return compileSlide(html, { id: 'one', lints: false }).slide;
}

describe('whether a picture is an SVG', () => {
  it('reads it from the address', () => {
    for (const src of ['project/ds/kit/logo.svg', 'project/ds/kit/LOGO.SVG?v=2', 'https://example.com/a.svg#icon', 'data:image/svg+xml;base64,AAAA', 'data:image/svg+xml,%3Csvg%3E']) assert.equal(svgPicture(src), true, src);
    for (const src of ['project/ds/kit/logo.png', 'https://example.com/a.png?from=b.svg', 'data:image/png;base64,AAAA', '']) assert.equal(svgPicture(src), false, src);
  });

  it('knows an upload once its type has been read', () => {
    assert.equal(svgPicture(upload('a')), undefined);
    notePictureType(upload('a'), 'image/svg+xml; charset=utf-8');
    notePictureType(`https://here.example${upload('b')}`, 'image/png');
    assert.equal(svgPicture(upload('a')), true);
    assert.equal(svgPicture(upload('b')), false);
  });
});

describe('the crop of a picture', () => {
  it('is kept on an SVG but not shown', () => {
    notePictureType(upload('c'), 'image/svg+xml');
    const slide = slideWith('project/ds/kit/logo.svg', upload('c'), 'project/ds/kit/photo.png');
    const [drawing, uploaded, photo] = slide.children as ImageNode[];
    for (const node of [drawing!, uploaded!]) {
      assert.ok(node.crop);
      assert.equal(shownCrop(node), undefined);
    }
    assert.deepEqual(shownCrop(photo!), photo!.crop);
  });

  it('cannot be changed on an SVG', () => {
    notePictureType(upload('d'), 'image/svg+xml');
    const slide = slideWith(upload('d'), 'project/ds/kit/photo.png');
    assert.match(cropRefusal(slide, [0]) ?? '', /SVG/);
    assert.equal(cropRefusal(slide, [1]), null);
  });
});

it('reads the types of cropped uploads that are not known before an export', async () => {
  notePictureType(upload('e'), 'image/png');
  const slide = slideWith(upload('e'), upload('9'), upload('9'), 'project/ds/kit/photo.png');
  const read: string[] = [];
  await readPictureTypes([{ slide }], {
    blob: async (src) => {
      read.push(src);
      return null;
    },
  });
  assert.deepEqual(read, [upload('9')]);
});

it('finds the files a set of objects shows', () => {
  const html = `<section class="slide">
    <div style="position:absolute;left:0;top:0;width:400px;height:300px"><img src="${upload('1')}" style="position:absolute;left:0;top:0;width:200px;height:100px"></div>
    <img src="${upload('1')}" style="position:absolute;left:500px;top:0;width:200px;height:100px">
    <img src="https://example.com/far.png" style="position:absolute;left:800px;top:0;width:200px;height:100px">
    <img src="data:image/png;base64,AAAA" style="position:absolute;left:800px;top:200px;width:200px;height:100px">
    <img src="${upload('2')}" data-video="${upload('3')}" style="position:absolute;left:800px;top:400px;width:200px;height:100px">
  </section>`;
  const { slide } = compileSlide(html, { id: 'one', lints: false });
  assert.deepEqual(pictureSources(slide.children), [upload('1'), upload('2')]);
  const drawing = 'data:image/svg+xml,%3Csvg%3E';
  const list = compileSlide('<section class="slide"><ul data-lines="image:project/ds/kit/tick.svg"><li>One</li></ul></section>', { id: 'two', lints: false }).slide;
  assert.deepEqual(pictureSources([{ kind: 'image', style: {}, src: drawing }, ...list.children]), [drawing, 'project/ds/kit/tick.svg']);
  assert.deepEqual(pictureSources([{ kind: 'svg', style: {}, markup: `<svg><image href="${upload('4')}"/></svg>` }]), [upload('4')]);
});

describe("a file of the artifact named in a drawing", () => {
  const page = 'http://localhost:4400/a/deck/index.html';
  const project = 'http://localhost:4400/a/deck/project/';

  it('is found from the drawing, the page or the root', () => {
    assert.equal(artifactFile('photo.png', 'project/ds/kit/art/logo.svg', page), `${project}ds/kit/art/photo.png`);
    assert.equal(artifactFile('../photo.png', 'project/ds/kit/art/logo.svg', page), `${project}ds/kit/photo.png`);
    assert.equal(artifactFile('project/ds/kit/photo.png', upload('a'), page), `${project}ds/kit/photo.png`);
    assert.equal(artifactFile(upload('e'), 'project/ds/kit/logo.svg', page), `http://localhost:4400${upload('e')}`);
    assert.equal(artifactFile(upload('e'), 'data:image/svg+xml,x', page), `http://localhost:4400${upload('e')}`);
  });

  it('is nothing outside its files', () => {
    for (const name of ['https://example.com/a.png', '//example.com/a.png', '/other/a.png', '../../../../deck.json', '/_blob/short', 'file:///etc/passwd', 'http://']) {
      assert.equal(artifactFile(name, 'project/ds/kit/logo.svg', page), null, name);
    }
    assert.equal(artifactFile('photo.png', upload('a'), page), null);
  });
});

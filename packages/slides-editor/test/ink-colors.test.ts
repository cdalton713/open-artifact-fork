import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Slide } from '@openartifactsai/slides-core';
import { newObjectColor, newTextColor, pageInk, withReadableWords } from '../src/lib/ink-colors.ts';

const slide = (body: string, background?: string): Slide => compileSlide(`<section id="a"${background ? ` style="background:${background}"` : ''}>${body}</section>`, { id: 'a', lints: false }).slide;
const pinned = (style: string): string => `<div style="position:absolute;left:800px;top:400px;width:400px;height:400px;${style}"></div>`;
const words = (color: string): string => `<p style="color:${color}">Words</p>`;
const rect = { x: 900, y: 480, w: 120, h: 120 };
const away = { x: 0, y: 0, w: 120, h: 120 };

describe('the color of a new object', () => {
  it('is a hue of the slide before a gray it uses more', () => {
    const page = slide(words('#1a1a1a') + words('#1a1a1a') + words('#b4232a'));
    assert.equal(newObjectColor(page, [page], { rect }), '#b4232a');
  });

  it('is the gray when the slide and the deck have no hue that shows', () => {
    const page = slide(words('#1a1a1a') + words('#ffe08a'));
    assert.equal(newObjectColor(page, [page], { rect }), '#1a1a1a');
  });

  it('comes from the rest of the deck when the slide has none', () => {
    const page = slide('');
    assert.equal(newObjectColor(page, [page, slide(words('#0b5fff'))], { rect }), '#0b5fff');
    assert.equal(newObjectColor(page, [page], { rect }), undefined);
  });

  it('shows on the page and on what lies under the object, not on what lies elsewhere', () => {
    const page = slide(words('#ffffff') + words('#bcd6ff') + pinned('background:#f4f4f4'), '#101828');
    assert.equal(newObjectColor(page, [page], { rect: away }), '#bcd6ff');
    assert.equal(newObjectColor(page, [page], { rect }), undefined);
  });

  it('shows on every color of a gradient page', () => {
    const page = slide(words('#ffffff') + words('#bcd6ff'), 'linear-gradient(90deg, #101828, #f4f4f4)');
    assert.equal(newObjectColor(page, [page], { rect }), undefined);
  });

  it('is left out over something with no one color', () => {
    const page = slide(words('#b4232a') + pinned('background:linear-gradient(90deg, #ffffff, #eeeeee)'));
    assert.equal(newObjectColor(page, [page], { rect }), undefined);
    assert.equal(newObjectColor(page, [page], { rect: away }), '#b4232a');
  });

  it('is a hue or nothing over a picture', () => {
    const picture = '<img src="a.png" alt="" style="position:absolute;left:800px;top:400px;width:400px;height:400px">';
    const gray = slide(words('#1a1a1a') + picture);
    const red = slide(words('#b4232a') + picture);
    assert.equal(newObjectColor(gray, [gray], { rect }), undefined);
    assert.equal(newObjectColor(red, [red], { rect }), '#b4232a');
  });

  it('is never one that lets the page through', () => {
    const page = slide(words('rgba(180, 35, 42, 0.8)') + words('#1a1a1a'));
    assert.equal(newObjectColor(page, [page], { rect }), '#1a1a1a');
  });

  it('asks where a box in the flow is drawn', () => {
    const page = slide('<div style="background:#b4232a;height:300px"></div>' + words('#b4232a') + words('#0b5fff'));
    const at = (box: typeof rect) => newObjectColor(page, [page], { rect, measure: (path) => (path[0] === 0 ? box : undefined) });
    assert.equal(at(away), '#b4232a');
    assert.equal(at(rect), undefined);
  });

  it('meets the contrast it is given, 1.6 when none is', () => {
    const page = slide(words('#f5b301'));
    assert.equal(newObjectColor(page, [page], { rect }), '#f5b301');
    assert.equal(newObjectColor(page, [page], { rect, contrast: 3 }), undefined);
    const pale = slide(words('#ffe08a') + words('#0b5fff'));
    assert.equal(newObjectColor(pale, [pale], { rect }), '#0b5fff');
  });
});

describe('the color of new words', () => {
  const dark = '#101828';

  it('is the one the deck writes in on this background', () => {
    const page = slide('', dark);
    const twin = slide(words('#7fb2ff') + words('#7fb2ff') + words('#ffffff'), dark);
    assert.equal(newTextColor(page, [page, twin]), '#7fb2ff');
    assert.equal(newTextColor(page, [page, slide(words('#7fb2ff'), '#111111')]), '#ffffff');
  });

  it('is that of words in the same style, then of the same kind, then of any', () => {
    const page = slide('<h2 style="font-size:64px;color:#ffd166">Title</h2><p style="font-size:32px;color:#7fb2ff">Words</p>', dark);
    assert.equal(newTextColor(page, [page]), '#7fb2ff');
    assert.equal(newTextColor(page, [page], { style: 'h2', role: 'heading' }), '#ffd166');
    assert.equal(newTextColor(page, [page], { style: 'display', role: 'heading' }), '#ffd166');
    const titled = slide('<h2 style="color:#ffd166">Title</h2>', dark);
    assert.equal(newTextColor(titled, [titled]), '#ffd166');
  });

  it('is never one that cannot be read there, nor one from a panel', () => {
    const page = slide(words('#1d2939') + pinned('background:#ffffff').replace('></div>', `>${words('#b4232a')}</div>`), dark);
    assert.equal(newTextColor(page, [page]), '#ffffff');
    const gradient = slide(words('#7fb2ff'), 'linear-gradient(90deg, #101828, #f4f4f4)');
    assert.equal(newTextColor(gradient, [gradient]), undefined);
  });

  it('is left out when the slide gives it anyway', () => {
    const page = slide(words('#000000'));
    assert.equal(newTextColor(page, [page]), undefined);
    const styled = compileSlide('<section id="a" style="background:#101828;color:#ffffff"><p>Words</p></section>', { id: 'a' }).slide;
    assert.equal(newTextColor(styled, [styled]), undefined);
  });

  it('is read against a panel over the whole page', () => {
    const page = slide('<div style="position:absolute;left:0;top:0;width:1920px;height:1080px;background:#101828"></div>' + words('#b4232a'));
    assert.equal(newTextColor(page, [page]), '#ffffff');
    assert.equal(pageInk(page), '#ffffff');
  });
});

describe('the color of plain words', () => {
  it('turns light on a dark page and dark on a light one', () => {
    assert.equal(pageInk(slide('', '#101828')), '#ffffff');
    assert.equal(pageInk(slide('')), '#000000');
  });
});

describe('the words of a slide given another background', () => {
  const paper = (background: string, color?: string): Slide => ({ ...slide(''), style: { background, ...(color ? { color } : {}) } });

  it('keep their color where it shows, and turn black or white where it does not', () => {
    const start = paper('#ffffff', '#333333');
    assert.equal(withReadableWords(paper('#eeeeee', '#333333'), start).style.color, '#333333');
    const dark = withReadableWords(paper('#111111', '#333333'), start);
    assert.equal(dark.style.color, '#ffffff');
    assert.equal(withReadableWords({ ...dark, style: { ...dark.style, background: '#ffffff' } }, start).style.color, '#333333');
  });

  it('say no color when they are black, as words are by themselves', () => {
    assert.equal(withReadableWords(paper('#ffffff', '#ffffff'), paper('#111111', '#ffffff')).style.color, undefined);
    const plain = paper('#eeeeee');
    assert.equal(withReadableWords(plain, paper('#ffffff')), plain);
    assert.equal(withReadableWords(paper('#111111'), paper('#ffffff')).style.color, '#ffffff');
  });

  it('are left alone on a picture or a gradient', () => {
    const start = paper('#ffffff', '#333333');
    for (const background of ['linear-gradient(0deg, #000000 0%, #111111 100%)', 'url("assets/a.png")']) {
      assert.equal(withReadableWords(paper(background, '#333333'), start).style.color, '#333333');
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type BoxNode, type SlideNode } from '@openartifactsai/slides-core';
import { ZipArchive } from '../src/import/zip-read.ts';
import { cardTitleUnderlined } from '../src/lib/cards.ts';
import { copyAppearance, paintedMarks } from '../src/lib/copied-style.ts';
import { unformatted } from '../src/lib/edit-words.ts';
import { runsToHtml } from '../src/lib/richtext.ts';
import { isUnderlineKey } from '../src/lib/text-keys.ts';
import { writePptx, type TextRun } from '../src/services/export/ooxml.ts';

const href = 'https://a.b';
const element = (body: string): SlideNode => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide.children[0]!;

describe('a link without its line', () => {
  it('stays one after clearing the format or painting another style over it', () => {
    assert.deepEqual(unformatted({ href, plainLink: true, b: true, color: '#c02730', look: { 'font-size': '40px' } }), { href, plainLink: true, math: undefined });
    const painted = paintedMarks(copyAppearance(element('<p style="color:#5724a4">Look</p>')), { href, plainLink: true, b: true });
    assert.deepEqual([painted.href, painted.plainLink, painted.color, painted.b], [href, true, '#5724a4', undefined]);
  });

  it('is typed into with the same markup', () => {
    assert.equal(
      runsToHtml([{ text: 'see ', marks: { href, plainLink: true } }, { text: 'this', marks: { href } }]),
      '<a href="https://a.b" style="text-decoration:none">see <u>this</u></a>',
    );
  });

  it('says it has no line in a PowerPoint file', async () => {
    const run = (text: string, more: Partial<TextRun>): TextRun => ({ text, size: 32, ...more });
    const bytes = await writePptx({
      title: 'Links', width: 1920, height: 1080, media: [],
      slides: [{
        elements: [{
          type: 'shape', name: 'Text', box: { x: 0, y: 0, w: 900, h: 100 }, geometry: { preset: 'rect' }, fill: { type: 'none' },
          text: { inset: { l: 0, t: 0, r: 0, b: 0 }, paragraphs: [{ endSize: 32, runs: [run('off', { href, underline: false }), run('on', { href, underline: true }), run('words', {})] }] },
        }],
      }],
    });
    const xml = (await new ZipArchive(bytes).readText('ppt/slides/slide1.xml'))!;
    const line = (word: string): string | undefined => /<a:rPr([^>]*)>(?:(?!<a:t>).)*$/.exec(xml.slice(0, xml.indexOf(`<a:t>${word}</a:t>`)))?.[1]?.match(/ u="(\w+)"/)?.[1];
    assert.deepEqual([line('off'), line('on'), line('words')], ['none', 'sng', undefined]);
  });
});

it('underlines the title of a linked artifact when its own line on the slide is underlined', () => {
  const card = (title: string): BoxNode => element(`<div data-group>${title}<p>art_1234</p></div>`) as BoxNode;
  assert.equal(cardTitleUnderlined(card('<p>Budget</p>')), false);
  assert.equal(cardTitleUnderlined(card('<p style="text-decoration:underline">Budget</p>')), true);
  assert.equal(cardTitleUnderlined(card('<p>The <u>budget</u></p>')), true);
  assert.equal(cardTitleUnderlined(card(`<p><a href="${href}">Budget</a></p>`)), true);
  assert.equal(cardTitleUnderlined(card(`<p><a href="${href}" style="text-decoration:none">Budget</a></p>`)), false);
});

it('reads the underline key with the platform modifier alone', () => {
  const key = (more: object) => ({ key: 'u', code: 'KeyU', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...more });
  assert.equal(isUnderlineKey(key({ metaKey: true }), true), true);
  assert.equal(isUnderlineKey(key({ ctrlKey: true }), false), true);
  assert.equal(isUnderlineKey(key({ ctrlKey: true }), true), false);
  assert.equal(isUnderlineKey(key({ metaKey: true, shiftKey: true }), true), false);
});

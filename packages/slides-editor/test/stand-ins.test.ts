import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type DeckFace, type Slide } from '@openartifactsai/slides-core';
import { AssetCache } from '../src/services/export/assets.ts';
import { deckFontCss } from '../src/services/export/fonts.ts';
import { idleStandIns } from '../src/services/export/stand-ins.ts';

const linked = (...families: string[]): Record<string, DeckFace> =>
  Object.fromEntries(families.map((family) => [family, { family, href: `https://fonts.googleapis.com/css2?family=${family.replaceAll(' ', '+')}` }]));
const slideOf = (stack: string, text: string): Slide => ({ ...compileSlide(`<section id="a"><p>${text}</p></section>`, { id: 'a' }).slide, style: { 'font-family': stack } });
const having = (...families: string[]) => ({ installed: (family: string) => families.some((one) => one.toLowerCase() === family.toLowerCase()), safari: false });

describe('fonts nothing is drawn with on this computer', () => {
  const carlito = slideOf('Calibri, Carlito, sans-serif', 'Sales');

  it('are those behind an installed font', () => {
    assert.deepEqual([...idleStandIns([carlito], linked('Carlito'), having('Calibri'))], ['carlito', 'sans-serif']);
    assert.ok(!idleStandIns([carlito], linked('Carlito'), having()).has('carlito'));
  });

  it('are none when the deck brings the first font itself, or uses the stand-in elsewhere', () => {
    assert.ok(!idleStandIns([carlito], linked('Calibri', 'Carlito'), having('Calibri')).has('carlito'));
    assert.ok(!idleStandIns([carlito, slideOf('Carlito, sans-serif', 'Costs')], linked('Carlito'), having('Calibri')).has('carlito'));
  });

  it('count for East Asian text only with the Noto font of that language', () => {
    const idle = (stack: string, text: string): boolean => idleStandIns([slideOf(stack, text)], linked('Noto Sans SC', 'Noto Sans JP'), having('Microsoft YaHei', 'Inter')).size > 0;
    assert.equal(idle('"Microsoft YaHei", "Noto Sans SC", sans-serif', '\u5b63\u5ea6\u62a5\u544a'), true);
    assert.equal(idle('"Microsoft YaHei", "Noto Sans JP", sans-serif', '\u5b63\u5ea6\u62a5\u544a'), false);
    assert.equal(idle('Inter, "Noto Sans SC", sans-serif', '\u5b63\u5ea6\u62a5\u544a'), false);
    assert.equal(idle('Inter, "Noto Sans SC", sans-serif', 'Report'), true);
    assert.equal(idle('"Microsoft YaHei", "Noto Sans SC", sans-serif', '\u041e\u0442\u0447\u0451\u0442'), false);
  });

  it('cannot be told in Safari but for the fonts it lets a page measure', () => {
    const safari = { installed: () => true, safari: true };
    assert.equal(idleStandIns([carlito], linked('Carlito'), safari).size, 0);
    assert.ok(idleStandIns([slideOf('Georgia, Lora, serif', 'Sales')], linked('Lora'), safari).has('lora'));
  });

  it('are neither fetched nor reported missing', async () => {
    const text = new Set([65]);
    const fetched: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      fetched.push(String(input));
      return new Response(null, { status: 404 });
    };
    try {
      const faces = linked('Carlito');
      const options = { text, assets: new AssetCache(), maxBytes: 1000 };
      assert.deepEqual((await deckFontCss(faces, { ...options, skip: idleStandIns([carlito], faces, having('Calibri')) })).missing, []);
      assert.equal(fetched.length, 0);
      assert.deepEqual((await deckFontCss(faces, options)).missing, ['Carlito']);
      assert.equal(fetched.length, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
});

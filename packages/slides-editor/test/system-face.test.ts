import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import { checkDeckFace, LIMITS } from '@openartifactsai/slides-core';
import { analyzeSystem } from '../src/services/theme/system.ts';
import { systemFace } from '../src/services/theme/system-face.ts';

interface Font {
  file: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
}

function faceOf(fonts: Font[], weights: number[] = [400]) {
  const tokens = normalizeTokens({
    name: 'Acme',
    color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'bg', value: '#ffffff' }] },
    type: {
      families: { body: '"Acme", sans-serif' },
      fonts: fonts.map((font) => ({ family: 'Acme', ...font })),
      groups: [{ name: 'Text', family: 'body', styles: weights.map((fontWeight, i) => ({ name: `style-${i}`, fontSize: 24, fontWeight })) }],
    },
  }).tokens;
  const look = analyzeSystem('acme', 'Acme', tokens).body!;
  return systemFace(look, 'acme');
}
const src = (file: string): string => `project/ds/acme/fonts/${file}`;
const listed = (face: ReturnType<typeof faceOf>) => face?.files?.map((file) => [file.src, file.weight, file.style]);

describe('the font files a design system lends a deck', () => {
  it('takes every weight and slant, the one its styles are mostly set in first', () => {
    const face = faceOf(
      [{ file: 'a4.woff2', weight: '400' }, { file: 'a5.woff2', weight: '500' }, { file: 'a7.woff2', weight: '700' }, { file: 'a9.woff2', weight: '900' }, { file: 'ai.woff2', weight: '400', style: 'italic' }],
      [500, 500, 700],
    );
    assert.equal(face?.src, src('a5.woff2'));
    assert.deepEqual(listed(face), [
      [src('a5.woff2'), '500', undefined],
      [src('a4.woff2'), '400', undefined],
      [src('a7.woff2'), '700', undefined],
      [src('a9.woff2'), '900', undefined],
      [src('ai.woff2'), '400', 'italic'],
    ]);
  });

  it('leaves out the parts of a font split by the letters they hold', () => {
    const face = faceOf([{ file: 'a.woff2' }, { file: 'ai.woff2', style: 'italic' }, { file: 'a-cjk.woff2', unicodeRange: 'U+4E00-9FFF' }]);
    assert.equal(face?.src, src('a.woff2'));
    assert.deepEqual(listed(face), [[src('ai.woff2'), undefined, 'italic']]);
  });

  it('lets a lone file say its weights itself', () => {
    assert.deepEqual(faceOf([{ file: 'a.woff2', weight: '700' }]), { family: 'Acme', src: src('a.woff2') });
  });

  it('prefers a variable file, and takes nothing of a family with italics alone', () => {
    assert.equal(faceOf([{ file: 'a.woff2' }, { file: 'v.woff2', weight: '100 900' }])?.src, src('v.woff2'));
    assert.equal(faceOf([{ file: 'ai.woff2', style: 'italic' }]), null);
  });

  it('writes a face the deck accepts, however many files there are', () => {
    const face = faceOf(Array.from({ length: 30 }, (_, i) => ({ file: `a${i}.woff2`, weight: String(100 + i * 25) })))!;
    assert.equal(face.files?.length, LIMITS.faceFiles);
    const problems: string[] = [];
    checkDeckFace('acme', face, face, (...found: unknown[]) => problems.push(String(found)));
    assert.deepEqual(problems, []);
  });
});

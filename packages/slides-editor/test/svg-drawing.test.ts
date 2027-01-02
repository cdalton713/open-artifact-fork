import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CssColor } from '../src/services/export/css.ts';
import { svgDrawing, type DrawnShape } from '../src/services/export/svg-drawing.ts';
import { plainSvg } from '../src/services/export/svg-vector.ts';

const NAMES: Record<string, string> = { black: '000000', '#111': '111111', '#abc': 'AABBCC' };
const ink = {
  current: { hex: '224466', alpha: 1 },
  resolve: (value: string): CssColor | null => (NAMES[value] ? { hex: NAMES[value], alpha: 1 } : null),
};

const svg = (inner: string, attributes = ''): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attributes}>${inner}</svg>`;
const draw = (inner: string, size = 24, attributes = ''): DrawnShape[] | null => svgDrawing(svg(inner, attributes), { w: size, h: size }, ink);

describe('a drawing as shapes', () => {
  it('draws a stroked icon at the size it is shown', () => {
    const icon = '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18"/><circle cx="12" cy="12" r="9"/></g>';
    const shapes = draw(icon, 96);
    assert.equal(shapes?.length, 2);
    assert.deepEqual(shapes![0], {
      box: { x: 12, y: 48, w: 72, h: 0 },
      steps: [['M', 0, 0], ['L', 72, 0]],
      filled: false,
      fill: undefined,
      line: { width: 8, color: ink.current, cap: 'rnd', round: true },
    });
    assert.ok(shapes![1]!.steps.some(([command]) => command === 'C'), 'an arc becomes curves');
  });

  it('gives a drawing of too many steps up', () => {
    const steps = (count: number): string => `<path fill="none" stroke="#111" d="M2 2${'L9 9L2 2'.repeat((count - 1) / 2)}${count % 2 ? '' : 'L9 9'}"/>`;
    assert.ok(draw(steps(799)));
    assert.ok(draw(steps(800)));
    assert.equal(draw(steps(801)), null);
  });

  it('fills one outline that does not cross itself', () => {
    assert.equal(draw('<path d="M2 2h20v20Z" fill="#abc"/>')?.[0]?.fill?.hex, 'AABBCC');
    assert.equal(draw('<path d="M2 2L20 20L20 2L2 20Z" fill="#abc"/>'), null);
    assert.equal(draw('<path d="M2 2h20v20h-20ZM6 6h4v4h-4Z" fill="#abc"/>'), null);
    const dots = Array.from({ length: 501 }, (_, i) => `${2 + i / 40},${i % 2 ? 4 : 5}`);
    assert.equal(draw(`<polygon points="${dots.join(' ')} 14,20 2,20" fill="#abc"/>`), null);
  });

  it('joins a fill and the stroke drawn over it', () => {
    const shapes = draw('<path d="M2 2h20v20Z" fill="#abc"/><path d="M2 2h20v20Z" fill="none" stroke="#111"/>');
    assert.equal(shapes?.length, 1);
    assert.equal(shapes![0]!.fill?.hex, 'AABBCC');
    assert.equal(shapes![0]!.line?.color.hex, '111111');
  });

  it('keeps thin dashes of one kind', () => {
    const dashed = (dash: string, width = 2): string => `<path d="M3 12h18" stroke="#111" stroke-width="${width}" stroke-dasharray="${dash}"/>`;
    assert.deepEqual(draw(dashed('4 2'))?.[0]?.line?.pattern, [2, 1]);
    assert.ok(draw(dashed('16 2')));
    assert.equal(draw(dashed('17 2')), null);
    assert.equal(draw(dashed('4 2', 7)), null);
    assert.equal(draw(dashed('4 0')), null);
    assert.equal(draw(dashed('4 2') + dashed('4 3')), null);
  });

  it('leaves what shapes cannot say to a picture', () => {
    const line = '<path d="M3 12h18" stroke="#111"/>';
    for (const [inner, attributes] of [
      ['<path d="M-5 12h18" stroke="#111"/>'],
      ['<path d="M3 12h18" stroke="#111" stroke-width="1001"/>'],
      ['<g transform="scale(1 2)"><path d="M6 6h9" stroke="#111"/></g>'],
      ['<rect x="2" y="2" width="9" height="9" fill="#abc" stroke="#111" opacity=".5"/>'],
      ['<text x="2" y="9">A</text>'],
      ['<path d="M3 12h18" stroke="url(#fade)"/>'],
      [line, 'preserveAspectRatio="xMidYMid slice"'],
      ['<style>path{fill:red}</style>' + line],
      [`${line}<image href="a.png"/>`],
    ] as const) assert.equal(draw(inner, 24, attributes), null, inner);
  });
});

describe('a drawing PowerPoint can show itself', () => {
  const faded = '<defs><linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f00"/><stop offset="100%" stop-color="#00f"/></linearGradient></defs><rect width="24" height="24" fill="url(#fade)"/><text x="2" y="9" font-family="Arial">A &amp; B</text>';

  it('keeps gradients, shapes and text in everyday fonts', () => {
    const plain = plainSvg(svg(faded), 480, 480);
    assert.match(plain!, /^<svg xmlns="[^"]+" width="480" height="480" viewBox="0 0 24 24"><g>/);
    assert.match(plain!, /<linearGradient id="fade" [^>]*><stop offset="0" stop-color="#f00">/);
    assert.match(plain!, /<text [^>]*>A &amp; B<\/text>/);
  });

  it('drops what does not show', () => {
    const plain = plainSvg(svg('<title>Logo</title><!-- made by hand --><path class="a" data-part="1" aria-hidden="true" d="M2 2h9"/>'), 24, 24);
    assert.equal(plain, '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g><path d="M2 2h9"></path></g></svg>');
  });

  it('turns a drawing within the drawing into a group', () => {
    assert.match(plainSvg(svg('<svg width="24" height="24" viewBox="0 0 12 12"><path d="M4 6h4"/></svg>'), 24, 24)!, /<g transform="matrix\(2 0 0 2 0 0\)"><path/);
    assert.equal(plainSvg(svg('<svg x="4" width="12" height="12" viewBox="0 0 12 12"><path d="M4 6h4"/></svg>'), 24, 24), null);
  });

  it('refuses everything else', () => {
    for (const inner of [
      '<foreignObject width="9" height="9"/>',
      '<filter id="soft"/><rect width="9" height="9" filter="url(#soft)"/>',
      '<image href="a.png" width="9" height="9"/>',
      '<style>rect{fill:red}</style><rect width="9" height="9"/>',
      '<script>1</script>',
      '<path onclick="go()" d="M2 2h9"/>',
      '<text x="2" y="9">No font</text>',
      '<text x="2" y="9" font-family="Inter">Rare font</text>',
      `<text x="2" y="9" font-family="Arial">${'a'.repeat(201)}</text>`,
      `<path d="M2 2${'h1'.repeat(3000)}"/>`,
      '<rect width="9" height="9" fill="url(#missing)"/>',
      '<rect width="9" height="9" fill="rgba(0,0,0,.5)"/>',
      '<rect width="9" height="9" style="mix-blend-mode:multiply"/>',
      '<animate attributeName="x"/>',
      '<path d="M2 2h9"',
    ]) assert.equal(plainSvg(svg(inner), 24, 24), null, inner);
    assert.equal(plainSvg(svg('<rect width="1" height="1"/>'.repeat(3000)), 24, 24), null, 'too long');
  });
});

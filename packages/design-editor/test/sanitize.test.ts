import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml } from '../src/lib/sanitize.ts';

const svg = (inner: string): string => sanitizeHtml(`<svg><a><rect width="10" height="10"/>${inner}</a></svg>`);

describe('pasted SVG animation', () => {
  it('drops an animation that writes a link address', () => {
    for (const inner of [
      '<set attributeName="href" to="javascript:alert(1)"/>',
      '<animate attributeName="xlink:href" values="javascript:alert(1)"/>',
      '<animate attributeName=" HREF " from="javascript:alert(1)"/>',
      '<animate attributeName="&#104;ref" to="javascript:alert(1)"/>',
      '<animateMotion attributeName="href" to="javascript:alert(1)"/>',
      '<set attributeName="onclick" to="alert(1)"/>',
      '<set attributeName="style" to="color: red"/>',
    ]) {
      const html = svg(inner);
      assert.doesNotMatch(html, /<set|<animate/i, inner);
      assert.match(html, /<rect/, inner);
    }
  });

  it('keeps an animation of a paint or a shape', () => {
    assert.match(svg('<animate attributeName="fill" values="red;blue" dur="2s"/>'), /<animate attributename="fill"|<animate attributeName="fill"/i);
    assert.match(svg('<animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="2s"/>'), /transform/i);
    assert.match(svg('<animateMotion path="M0 0L10 10" dur="2s"/>'), /animatemotion/i);
  });
});

describe('pasted ordered list', () => {
  it('keeps its reverse numbering and item values', () => {
    const html = sanitizeHtml('<ol reversed><li>a</li><li value="10">b</li><li>c<ol type="a"><li>d</li></ol></li></ol>');
    assert.match(html, /<ol reversed/);
    assert.match(html, /<li value="10">/);
    assert.match(html, /<ol type="a">/);
  });
});

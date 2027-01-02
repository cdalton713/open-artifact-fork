import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { followReducedMotion, PREVIEW_REDUCED_MOTION_CSS, PREVIEW_STILL_DRAWINGS } from '../src/preview/preview-motion.ts';

describe('the preview script for reduced motion', () => {
  it('can observe a preview in the interval before a replacement document element exists', () => {
    let refresh: (() => void) | undefined;
    let target: unknown;
    const doc = {
      defaultView: {
        matchMedia: () => ({ matches: true, addEventListener() {} }),
        requestAnimationFrame: (callback: () => void) => { refresh = callback; return 1; },
        MutationObserver: class {
          disconnect() {}
          observe(node: Node) { target = node; }
        },
      },
      documentElement: null, readyState: 'complete', querySelectorAll: () => [], addEventListener() {},
    };
    followReducedMotion(doc as unknown as Document);
    assert.ok(refresh);
    refresh();
    assert.equal(target, doc);
  });

  it('is plain JavaScript that stands on its own', () => {
    const body = /^<script>([\s\S]*)<\/script>$/.exec(PREVIEW_STILL_DRAWINGS)?.[1];
    assert.ok(body);
    assert.doesNotMatch(body, /<\/script/i);
    // Compiles, and asks nothing of the page it runs in until it is called with a document.
    assert.doesNotThrow(() => new Function('document', body.replace(/\(document\);$/, ';')));
  });

  it('plays CSS animations once, stepping, only while reduced motion is asked for', () => {
    const css = /^<style>([\s\S]*)<\/style>$/.exec(PREVIEW_REDUCED_MOTION_CSS)?.[1];
    assert.ok(css);
    assert.match(css, /^@layer\{@media \(prefers-reduced-motion: reduce\)\{/);
    assert.match(css, /animation-iteration-count:1!important/);
    assert.match(css, /animation-timing-function:step-start!important;animation-timing-function:linear\(0, 1 0\.01%, 1\)!important/);
    assert.equal(css.split('{').length, css.split('}').length);
  });
});

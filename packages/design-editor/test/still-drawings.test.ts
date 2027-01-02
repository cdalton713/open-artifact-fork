import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writtenHref } from '@openartifactsai/ui/svg-motion';
import { frameDocument } from '../src/lib/frame.ts';
import { sanitizeHtml } from '../src/lib/sanitize.ts';
import { writtenDrawingHrefs } from '../src/lib/still-drawings.ts';

describe('held SVG animations', () => {
  it('give back what was written, or no href at all', () => {
    const read = '<animate href="#oa-inactive-smil:#dot"></animate><animate dur="1s" href="#oa-inactive-smil"></animate><a href="#top">';
    assert.equal(writtenDrawingHrefs(read), '<animate href="#dot"></animate><animate dur="1s"></animate><a href="#top">');
  });

  it('use the placeholder the frame writes', () => {
    const read = (href: string) => writtenHref({ getAttribute: () => href });
    assert.equal(read('#oa-inactive-smil'), null);
    assert.equal(read('#oa-inactive-smil:#dot'), '#dot');
  });

  it('never come in held with pasted markup', () => {
    assert.doesNotMatch(sanitizeHtml('<svg><animate attributeName="r" href="#oa-inactive-smil:#dot"></animate></svg>'), /oa-inactive/);
  });

  it('are only held in a frame someone watches', () => {
    const urls = { runtime: 'http://x/support.js', project: 'http://x/project/' };
    assert.match(frameDocument('A.dc.html', '<head></head>', urls, { watched: true }), /data-dc-watched/);
    assert.doesNotMatch(frameDocument('A.dc.html', '<head></head>', urls), /data-dc-watched/);
  });
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { checkBoardDocuments, linkPreviewFindings } from '../src/check.ts';

const href = 'open-artifacts://artifact/art_1234567890';
const levels = (link: { href: string; preview?: unknown }): string[] => linkPreviewFindings(link).map(([level]) => level);

it('says when the preview of a card is dropped or changed', () => {
  assert.deepEqual(levels({ href }), []);
  assert.deepEqual(levels({ href, preview: { w: 560, h: 360 } }), []);
  assert.deepEqual(levels({ href: `${href}#page-a1`, preview: { w: 120, h: 8000, editable: false, page: true } }), []);
  assert.deepEqual(levels({ href: 'https://example.com/', preview: { w: 560, h: 360 } }), ['error']);
  assert.deepEqual(levels({ href: '#element=note1', preview: { w: 560, h: 360 } }), ['error']);
  assert.deepEqual(levels({ href, preview: true }), ['error']);
  assert.deepEqual(levels({ href, preview: [560, 360] }), ['error']);
  assert.deepEqual(levels({ href, preview: { w: 50, h: '360', page: 'yes' } }), ['warning', 'warning', 'warning']);
  assert.match(linkPreviewFindings({ href, preview: { w: 50, h: 360 } })[0]![1], /draws it at 120/);
  assert.match(linkPreviewFindings({ href, preview: { w: 560 } })[0]![1], /draws it at 360/);
});

it('reports it on the element of a board', () => {
  const documents = new Map<string, Record<string, unknown>>([
    ['board/meta', { v: 1, title: 'Plans', order: ['poll'] }],
    ['elements/poll', { type: 'link', x: 0, y: 0, href: 'https://example.com/', preview: { w: 560, h: 360 } }],
  ]);
  const found = checkBoardDocuments(documents).filter((finding) => finding.message.includes('"preview"'));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.level, 'error');
});

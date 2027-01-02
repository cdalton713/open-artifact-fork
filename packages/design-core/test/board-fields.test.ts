import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  boardRadiusCorners,
  boardRadiusCss,
  checkDesignProject,
  emptyCanvas,
  mergeCanvas,
  normalizeBoardRadius,
  normalizeCanvas,
  serializeCanvas,
  type Canvas,
} from '../src/index.ts';

const boardCanvas = (extra: Record<string, unknown>): Canvas => {
  const canvas = emptyCanvas('T');
  canvas.boards['A.dc.html'] = { x: 0, y: 0, w: 400, h: 300, ...extra };
  canvas.order = ['A.dc.html'];
  return canvas;
};
const artboard = (script: string): string =>
  `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>A</title><script src="./support.js"></script></head>\n<body><x-dc><div>a</div></x-dc>${script}</body></html>\n`;
const errors = (canvas: Canvas, source: string): string[] =>
  checkDesignProject(new Map([['canvas.json', JSON.stringify(canvas)], ['A.dc.html', source]]))
    .filter((d) => d.level === 'error')
    .map((d) => d.message);

describe('board radius', () => {
  it('normalizes a number or four corners', () => {
    assert.equal(normalizeBoardRadius([8, 8, 8, 8]), 8);
    assert.equal(normalizeBoardRadius([0, 0, 0, 0]), undefined);
    assert.equal(normalizeBoardRadius([1, 2, 3]), undefined);
    assert.equal(normalizeBoardRadius([1, 'a', 3, 4]), undefined);
    assert.equal(normalizeBoardRadius(99999), 4000);
    assert.deepEqual(normalizeBoardRadius([1.234, 0, 0, 0]), [1.23, 0, 0, 0]);
    assert.equal(boardRadiusCss([12, 0, 12, 0]), '12px 0px 12px 0px');
    assert.equal(boardRadiusCss(0), undefined);
    assert.deepEqual(boardRadiusCorners(8), [8, 8, 8, 8]);
  });

  it('is cleaned when the index is read, and kept when written', () => {
    const read = (radius: unknown) => normalizeCanvas(boardCanvas({ radius })).boards['A.dc.html']!;
    assert.deepEqual(read([12, 0, 12, 0]).radius, [12, 0, 12, 0]);
    assert.equal(read([4, 4, 4, 4]).radius, 4);
    assert.equal('radius' in read([1, 2, 3]), false);
    assert.ok(serializeCanvas(boardCanvas({ radius: [8, 8, 0, 0] })).includes('"radius"'));
  });

  it('checks what was written', () => {
    const script = '<script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script>';
    const radius = (value: unknown) => errors(boardCanvas({ radius: value }), artboard(script)).filter((m) => m.includes('radius'));
    assert.deepEqual(radius(8), []);
    assert.deepEqual(radius([8, 8, 0, 0]), []);
    for (const bad of [[8, 8], -1, [1, 2, 3], '8']) {
      assert.deepEqual(radius(bad), ['Board "A.dc.html" radius must be a nonnegative number of px or four such numbers, one per corner.']);
    }
  });
});

describe('handmade boards', () => {
  it('may have no logic script', () => {
    assert.deepEqual(errors(boardCanvas({ handmade: true }), artboard('')), []);
    for (const extra of [{}, { handmade: false }]) assert.ok(errors(boardCanvas(extra), artboard('')).some((m) => m.startsWith('Missing the <script')));
  });

  it('still has a script it does carry checked', () => {
    const bad = '<script type="text/x-dc" data-dc-script>const a = 1;</script>';
    assert.ok(errors(boardCanvas({ handmade: true }), artboard(bad)).some((m) => m.includes('class Component extends DCLogic')));
    const inHead = artboard('').replace('</head>', '<script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script></head>');
    assert.ok(errors(boardCanvas({ handmade: true }), inHead).some((m) => m.startsWith('Missing the <script')));
  });

  it('takes only true or false', () => {
    assert.ok(errors(boardCanvas({ handmade: 'yes' }), artboard('')).includes('Board "A.dc.html" handmade must be true or false.'));
  });
});

describe('shape keepRatio', () => {
  const shape = (keepRatio: unknown) => ({ x: 0, y: 0, w: 80, h: 80, kind: 'oval', keepRatio }) as never;
  const read = (keepRatio: unknown) => normalizeCanvas({ ...emptyCanvas('T'), notes: { n: shape(keepRatio) } }).notes.n!;

  it('keeps a boolean and drops anything else', () => {
    assert.equal(read(false).keepRatio, false);
    assert.equal(read(true).keepRatio, true);
    assert.equal('keepRatio' in read('yes'), false);
    assert.equal('keepRatio' in read(null), false);
  });

  it('merges with the rest of its note', () => {
    const base = { ...emptyCanvas('T'), notes: { n: shape(undefined), m: shape(undefined) } };
    const ours = { ...base, notes: { ...base.notes, n: shape(true) } };
    const theirs = { ...base, notes: { ...base.notes, m: shape(false) } };
    const merged = mergeCanvas(base, ours, theirs);
    assert.equal(merged.notes.n!.keepRatio, true);
    assert.equal(merged.notes.m!.keepRatio, false);
  });
});

describe('a live link card', () => {
  const link = (live: unknown, kind = 'link') => ({ x: 0, y: 0, w: 880, h: 560, kind, href: 'http://localhost/a/x', live }) as never;
  const said = (note: never) =>
    checkDesignProject(new Map([['canvas.json', JSON.stringify({ ...emptyCanvas('T'), notes: { n: note } })]]))
      .filter((finding) => finding.message.includes('live'));

  it('says what of `live` is not read', () => {
    assert.deepEqual(said(link({ editable: false })), []);
    assert.deepEqual(said(link({ cardWidth: 640 })), []);
    assert.deepEqual(said(link(true)).map((f) => [f.level, f.message]), [['warning', 'Link card "n" live must be an object; it is ignored.']]);
    assert.deepEqual(said(link([])).map((f) => f.message), ['Link card "n" live must be an object; it is ignored.']);
    assert.deepEqual(said(link({ editable: 'yes' })).map((f) => f.message), ['Link card "n" live.editable must be true or false; anything else is read as false.']);
    assert.deepEqual(said(link({ editable: true }, 'sticky')).map((f) => f.message), ['Note "n" live is only for link cards; it is ignored.']);
  });
});

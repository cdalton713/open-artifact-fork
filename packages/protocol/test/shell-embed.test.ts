/**
 * The embed channel's messages (`embed_input` from the page that embeds an artifact, `embed_size` and `embed_emit` from
 * the embedded page): what the Shell's parsers take, and what they make of the rest.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EMBED_KEY,
  EMBED_PART,
  MAX_EMBEDS,
  MAX_EMBED_EMIT_BYTES,
  MAX_EMBED_HEIGHT,
  MAX_EMBED_INPUT_BYTES,
  MAX_EMBED_RECT,
  MAX_PAGE_PATH,
  SHELL_PARAMS,
  embedEventOf,
  embedHeightOf,
  embedJsonOf,
  embedOverlayOf,
  embedRectOf,
  hostToShellOf,
  isPagePlace,
  pageEmbedOf,
  pagePathOf,
  shellToHostOf,
} from '../src/shell.ts';

/** A JSON string whose text (quotes included) is `bytes` long in UTF-8. */
const textOf = (bytes: number): string => 'x'.repeat(bytes - 2);

describe('embed messages', () => {
  it('names the parameter that opens the channel', () => {
    assert.equal(SHELL_PARAMS.embed, 'open_artifacts_embed');
  });

  it('embed_input: JSON input up to the limit, none read as null, anything else refused', () => {
    assert.deepEqual(hostToShellOf({ openArtifacts: 'embed_input', input: { region: 'EU', n: [1, 2] }, extra: 1 }), { openArtifacts: 'embed_input', input: { region: 'EU', n: [1, 2] } });
    assert.deepEqual(hostToShellOf({ openArtifacts: 'embed_input', input: null }), { openArtifacts: 'embed_input', input: null });
    assert.deepEqual(hostToShellOf({ openArtifacts: 'embed_input' }), { openArtifacts: 'embed_input', input: null }, 'no input is null');
    assert.deepEqual(hostToShellOf({ openArtifact: 'embed_input', input: 3 }), { openArtifacts: 'embed_input', input: 3 }, 'the envelope before the rename');
    assert.deepEqual(hostToShellOf({ openArtifacts: 'embed_input', input: textOf(MAX_EMBED_INPUT_BYTES) }), { openArtifacts: 'embed_input', input: textOf(MAX_EMBED_INPUT_BYTES) });
    assert.equal(hostToShellOf({ openArtifacts: 'embed_input', input: textOf(MAX_EMBED_INPUT_BYTES + 1) }), null, 'one byte too long');
    assert.equal(hostToShellOf({ openArtifacts: 'embed_input', input: () => 1 }), null);
    assert.equal(hostToShellOf({ openArtifacts: 'embed_input', input: 1n }), null);
  });

  it('embed_size: a finite height from 0 to the limit, or null', () => {
    for (const height of [0, 480.5, MAX_EMBED_HEIGHT, null]) {
      assert.deepEqual(pageEmbedOf({ openArtifacts: 'embed_size', height, extra: 1 }), { openArtifacts: 'embed_size', height });
      assert.deepEqual(shellToHostOf({ openArtifacts: 'embed_size', height }), { openArtifacts: 'embed_size', height });
    }
    for (const height of [-1, MAX_EMBED_HEIGHT + 1, Number.NaN, Infinity, '480', undefined]) {
      assert.equal(pageEmbedOf({ openArtifacts: 'embed_size', height }), null, String(height));
      assert.equal(shellToHostOf({ openArtifacts: 'embed_size', height }), null, String(height));
      assert.equal(embedHeightOf(height), undefined);
    }
  });

  it('embed_size: keeps only finite shape and space ratios for a tall part', () => {
    const base = { openArtifacts: 'embed_size', height: 540 };
    const aspect = { shape: 2, across: 0.125, room: 0.5 };
    const valid = { ...base, tall: aspect };
    assert.deepEqual(pageEmbedOf({ ...base, tall: { ...aspect, others: true } }), valid);
    assert.deepEqual(shellToHostOf(valid), valid);
    for (const tall of [null, true, {}, { ...aspect, shape: 0 }, { ...aspect, shape: -3 }, { ...aspect, shape: '1' },
      { ...aspect, room: NaN }, { ...aspect, room: null }, { ...aspect, across: Infinity }, { shape: 2, room: 0.5 }]) {
      assert.deepEqual(pageEmbedOf({ ...base, tall }), base);
      assert.deepEqual(shellToHostOf({ ...base, tall }), base);
    }
    assert.equal(pageEmbedOf({ ...valid, height: -10 }), null);
  });

  it('embed_size: `fills` for a page that takes any height, only when it is true', () => {
    for (const read of [pageEmbedOf, shellToHostOf]) {
      assert.deepEqual(read({ openArtifacts: 'embed_size', height: null, fills: true }), { openArtifacts: 'embed_size', height: null, fills: true });
      for (const fills of [false, 1, 'yes', null]) assert.deepEqual(read({ openArtifacts: 'embed_size', height: null, fills }), { openArtifacts: 'embed_size', height: null });
    }
  });

  it('embed_escape: says nothing more', () => {
    assert.deepEqual(shellToHostOf({ openArtifacts: 'embed_escape', key: 'Escape' }), { openArtifacts: 'embed_escape' });
    assert.equal(pageEmbedOf({ openArtifacts: 'embed_escape' }), null, 'no message of an embedded page to the page around it');
  });

  it('embed_part: whether the part is there, a boolean', () => {
    for (const found of [true, false]) {
      assert.deepEqual(pageEmbedOf({ openArtifacts: 'embed_part', found, extra: 1 }), { openArtifacts: 'embed_part', found });
      assert.deepEqual(shellToHostOf({ openArtifacts: 'embed_part', found }), { openArtifacts: 'embed_part', found });
    }
    for (const found of ['false', 0, null, undefined]) {
      assert.equal(pageEmbedOf({ openArtifacts: 'embed_part', found }), null, String(found));
      assert.equal(shellToHostOf({ openArtifacts: 'embed_part', found }), null, String(found));
    }
  });

  it('embed_emit: JSON data up to the limit, made plain; anything else refused', () => {
    assert.deepEqual(pageEmbedOf({ openArtifacts: 'embed_emit', data: { picked: 'row-3' } }), { openArtifacts: 'embed_emit', data: { picked: 'row-3' } });
    assert.deepEqual(shellToHostOf({ openArtifact: 'embed_emit', data: [1, 'a'] }), { openArtifacts: 'embed_emit', data: [1, 'a'] });
    assert.deepEqual(pageEmbedOf({ openArtifacts: 'embed_emit', data: textOf(MAX_EMBED_EMIT_BYTES) }), { openArtifacts: 'embed_emit', data: textOf(MAX_EMBED_EMIT_BYTES) });
    assert.equal(pageEmbedOf({ openArtifacts: 'embed_emit', data: textOf(MAX_EMBED_EMIT_BYTES + 1) }), null);
    assert.equal(pageEmbedOf({ openArtifacts: 'embed_emit' }), null, 'no data is no message');
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    assert.equal(pageEmbedOf({ openArtifacts: 'embed_emit', data: cycle }), null);
    assert.equal(pageEmbedOf({ openArtifacts: 'chrome_report', report: {} }), null, 'another message');
  });

  it('counts bytes, not characters, and makes what a structured clone carried plain', () => {
    // Three bytes each in UTF-8: a text of MAX/3 such characters is past the limit with its quotes.
    const wide = '€'.repeat(Math.floor(MAX_EMBED_EMIT_BYTES / 3));
    assert.equal(embedJsonOf(wide, MAX_EMBED_EMIT_BYTES), undefined);
    assert.equal(embedJsonOf(wide.slice(1), MAX_EMBED_EMIT_BYTES), wide.slice(1));
    assert.deepEqual(embedJsonOf({ at: new Date(0), map: new Map([[1, 2]]), gone: undefined }, 1000), { at: '1970-01-01T00:00:00.000Z', map: {} });
    assert.equal(embedJsonOf(undefined, 1000), undefined);
  });
});

describe('where a page artifact opens', () => {
  it('a path: a page in the folder, its query kept, no leading slash', () => {
    const paths: [unknown, string | null][] = [
      ['guide/setup.html', 'guide/setup.html'], ['/guide/setup.html?lang=en', 'guide/setup.html?lang=en'], ['guide/', 'guide/'],
      ['', null], [7, null], ['../up.html', null], ['a/../../up.html', null], ['//example.com/a', 'example.com/a'], ['https://example.com/', null], ['a\\b', null],
      ['x'.repeat(MAX_PAGE_PATH + 1), null],
    ];
    for (const [value, path] of paths) assert.equal(pagePathOf(value), path, String(value).slice(0, 60));
  });
  it('a fragment: a name or a route', () => {
    for (const hash of ['#totals', '#/', '#/orders/7?tab=paid']) assert.ok(isPagePlace(hash), hash);
    for (const hash of ['', '#', '#a b', '#/a#b', '#/a\\b', '#comment-1', '#settings', `#/${'x'.repeat(1024)}`]) assert.ok(!isPagePlace(hash), hash.slice(0, 40));
  });
});

describe('embed overlay messages (a site)', () => {
  const key = 'k3y_abc-DEF0';
  const rect = { x: -10.5, y: 20, width: 300, height: 524 };
  const frame = { openArtifacts: 'embed_frame', key, id: 'art_abcdefghij', type: 'data', title: 'Q3', part: '#totals', editable: false, scheme: 'dark', input: { region: 'EU' } };

  it('names the limits', () => {
    assert.equal(MAX_EMBEDS, 12);
    assert.ok(EMBED_KEY.test('abcdefgh') && !EMBED_KEY.test('abcdefg') && !EMBED_KEY.test('a b c d e f'));
    assert.ok(EMBED_PART.test('#slide-2') && !EMBED_PART.test('#a b') && !EMBED_PART.test('#a#b') && !EMBED_PART.test('#'));
  });

  it('embed_frame: a key, an artifact id, a part, editable and a scheme; input as embed_input has it', () => {
    assert.deepEqual(embedOverlayOf({ ...frame, extra: 1 }), frame);
    assert.deepEqual(embedOverlayOf({ ...frame, part: undefined, input: undefined }), { ...frame, part: '', input: null });
    assert.deepEqual(embedOverlayOf({ ...frame, openArtifacts: undefined, openArtifact: 'embed_frame' }), frame, 'the envelope before the rename');
    for (const bad of [
      { key: 'short' },
      { id: 'art_ABC' },
      { id: '../a' },
      { part: 'totals' },
      { part: '#a b' },
      { editable: 'no' },
      { scheme: 'blue' },
      { input: textOf(MAX_EMBED_INPUT_BYTES + 1) },
    ]) {
      assert.equal(embedOverlayOf({ ...frame, ...bad }), null, JSON.stringify(bad));
    }
    assert.equal((embedOverlayOf({ ...frame, title: 'x'.repeat(600) }) as { title: string }).title.length, 500);
    // The page of a page artifact, and the route in it.
    assert.deepEqual(embedOverlayOf({ ...frame, part: '#/orders/7?tab=paid', path: '/shop/index.html' }), { ...frame, part: '#/orders/7?tab=paid', path: 'shop/index.html' });
    assert.equal(embedOverlayOf({ ...frame, path: '../secret.html' }), null);
  });

  it('embed_place: a finite rect, a clip or null, inert only when true', () => {
    assert.deepEqual(embedOverlayOf({ openArtifacts: 'embed_place', key, rect, clip: null, inert: 'yes' }), { openArtifacts: 'embed_place', key, rect, clip: null, inert: false });
    assert.deepEqual(embedOverlayOf({ openArtifacts: 'embed_place', key, rect, clip: rect, inert: true }), { openArtifacts: 'embed_place', key, rect, clip: rect, inert: true });
    assert.equal(embedRectOf({ ...rect, extra: 1 })?.width, 300);
    for (const bad of [{ ...rect, width: -1 }, { ...rect, x: Number.NaN }, { ...rect, y: Infinity }, { ...rect, height: MAX_EMBED_RECT + 1 }, { x: 1, y: 2 }, null]) {
      assert.equal(embedRectOf(bad), null, JSON.stringify(bad));
      assert.equal(embedOverlayOf({ openArtifacts: 'embed_place', key, rect: bad, clip: null }), null);
      if (bad) assert.equal(embedOverlayOf({ openArtifacts: 'embed_place', key, rect, clip: bad }), null);
    }
    assert.equal(embedOverlayOf({ openArtifacts: 'embed_place', key, rect }), null, 'a clip that is missing is not null');
  });

  it('embed_drop: one key, or null for every embed', () => {
    assert.deepEqual(embedOverlayOf({ openArtifacts: 'embed_drop', key }), { openArtifacts: 'embed_drop', key });
    assert.deepEqual(embedOverlayOf({ openArtifacts: 'embed_drop', key: null }), { openArtifacts: 'embed_drop', key: null });
    assert.equal(embedOverlayOf({ openArtifacts: 'embed_drop' }), null);
    assert.equal(embedOverlayOf({ openArtifacts: 'embed_size', height: 1 }), null, 'another message');
  });

  it('embed_event: hello, size, emit, refused and scroll, each checked', () => {
    assert.deepEqual(embedEventOf({ openArtifacts: 'embed_event', key, event: 'hello', extra: 1 }), { openArtifacts: 'embed_event', key, event: 'hello' });
    assert.deepEqual(embedEventOf({ openArtifacts: 'embed_event', key, event: 'size', height: null }), { openArtifacts: 'embed_event', key, event: 'size', height: null });
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key, event: 'size', height: -1 }), null);
    assert.deepEqual(embedEventOf({ openArtifact: 'embed_event', key, event: 'emit', data: [1] }), { openArtifacts: 'embed_event', key, event: 'emit', data: [1] });
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key, event: 'emit', data: textOf(MAX_EMBED_EMIT_BYTES + 1) }), null);
    assert.deepEqual(embedEventOf({ openArtifacts: 'embed_event', key, event: 'refused', reason: 'too_many' }), { openArtifacts: 'embed_event', key, event: 'refused', reason: 'too_many' });
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key, event: 'refused', reason: '' }), null);
    assert.deepEqual(embedEventOf({ openArtifacts: 'embed_event', key, event: 'scroll', dx: 0, dy: -120 }), { openArtifacts: 'embed_event', key, event: 'scroll', dx: 0, dy: -120 });
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key, event: 'scroll', dx: 0 }), null);
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key: 'x', event: 'hello' }), null);
    assert.equal(embedEventOf({ openArtifacts: 'embed_event', key, event: 'other' }), null);
  });
});

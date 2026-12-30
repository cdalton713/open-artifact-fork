import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { OFFICIAL_KEYS, SIGNED_LIST_LIMITS, listDigestText, parseSignedList, parseSignedPayload, withdrawnReason } from '../src/index.ts';

const hex = 'a'.repeat(64);
const withdrawn = { uid: 'u-1', slug: 'brief', version: '1.0.0', digest: hex, at: '2027-01-02T00:00:00Z', reason: 'It sent agents\n to a page.', reasons: { 'zh-CN': '有问题。', 'not a language': 'x' }, url: 'https://open-artifacts.ai/x' };
const payload = { schema: 1, marketplace: 'open-artifacts', repo: 'openartifactsai/open-artifacts-templates', sequence: 3, signedAt: '2027-01-02T00:00:00Z', commit: 'b'.repeat(40), index: hex, lock: hex, withdrawn: [withdrawn] };
const text = (change: Record<string, unknown> = {}): string => JSON.stringify({ ...payload, ...change });

describe('the signed official list', () => {
  test('each key known has its own name and a public key', () => {
    assert.equal(new Set(OFFICIAL_KEYS.map((k) => k.id)).size, OFFICIAL_KEYS.length);
    for (const key of OFFICIAL_KEYS) assert.match(key.publicKey, /^M[A-Za-z0-9+/]+=*$/, key.id);
  });

  test('is a text and its signatures', () => {
    const signed = { schema: 1, payload: text(), signatures: [{ key: 'chip', sig: 'AAAA' }] };
    assert.deepEqual(parseSignedList({ ...signed, more: 1 }), signed);
    const sig = { key: 'chip', sig: 'AAAA' };
    for (const bad of [null, [], { ...signed, schema: 2 }, { ...signed, payload }, { ...signed, signatures: [{ key: 'Chip', sig: 'AAAA' }] }, { ...signed, signatures: [{ key: 'chip', sig: '<b>' }] }, { ...signed, signatures: Array.from({ length: SIGNED_LIST_LIMITS.signatures + 1 }, () => sig) }]) {
      assert.equal(parseSignedList(bad), null);
    }
  });

  test('its payload is read whole or not at all', () => {
    const read = parseSignedPayload(text());
    assert.equal(read.sequence, 3);
    assert.deepEqual(read.withdrawn, [{ ...withdrawn, reason: 'It sent agents to a page.', reasons: { 'zh-CN': '有问题。' } }]);
    for (const [change, why] of [
      [{ schema: 2 }, /not one this version reads/],
      [{ repo: 'someone/else' }, /it is the list of open-artifacts \(someone\/else\)/],
      [{ marketplace: 'team' }, /it is the list of team/],
      [{ sequence: 0 }, /"sequence"/],
      [{ sequence: 1.5 }, /"sequence"/],
      [{ signedAt: 'soon' }, /"signedAt"/],
      [{ commit: 'main' }, /"commit"/],
      [{ lock: 'x' }, /digests/],
      [{ withdrawn: undefined }, /"withdrawn"/],
      [{ withdrawn: [withdrawn, { ...withdrawn, digest: 'x' }] }, /one of its withdrawn versions cannot be read/],
      [{ withdrawn: [{ ...withdrawn, reason: ' ' }] }, /one of its withdrawn versions cannot be read/],
    ] as const) {
      assert.throws(() => parseSignedPayload(text(change)), why);
    }
    assert.throws(() => parseSignedPayload('{'), /not JSON/);
    assert.equal('url' in parseSignedPayload(text({ withdrawn: [{ ...withdrawn, url: 'http://x.dev' }] })).withdrawn[0]!, false, 'only an https page');
  });

  test('a list is the same however its file is spaced', () => {
    assert.equal(listDigestText(JSON.parse('{ "a": 1,\n "b": [2] }')), listDigestText(JSON.parse('{"a":1,"b":[2]}')));
    assert.notEqual(listDigestText({ a: 1 }), listDigestText({ a: 2 }));
  });

  test('its reasons are read in the language asked for', () => {
    const w = { reason: 'Bad.', reasons: { 'zh-CN': '坏了。', 'pt-BR': 'Ruim.' } };
    assert.deepEqual(['zh-CN', 'zh', 'pt', 'ko', null].map((lang) => withdrawnReason(w, lang)), ['坏了。', '坏了。', 'Ruim.', 'Bad.', 'Bad.']);
    assert.equal(withdrawnReason({ reason: 'Bad.' }, 'zh-CN'), 'Bad.');
  });
});

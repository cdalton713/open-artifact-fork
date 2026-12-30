/**
 * The requests of the send providers (`send/providers/http.ts`): what is sent twice and what never is, answers that are
 * too long, too late or make no sense, those that say all by their status, an address opened as a reader does, and what
 * of a service's own words may be shown.
 */

import './helpers.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { SendFailure } from '../src/send/provider.ts';
import { ask, look, originOf, said } from '../src/send/providers/http.ts';
import { startFakeWechat } from '../../../e2e/lib/fake-send-services.mjs';
import { failureOf } from './send-provider-rig.ts';

// Any of the fakes will do: only the connection matters here.
const fake = await startFakeWechat();
after(() => fake.close());
const label = 'Service';
const signal = new AbortController().signal;
const at = (path: string): string => `${fake.origin}/cgi-bin/${path}`;

test('a request that makes something goes out once, and is uncertain only when it went out', async () => {
  fake.drop('make');
  assert.equal((await failureOf(ask(at('make'), { label, signal, json: {}, creates: true }))).code, 'uncertain');
  assert.equal(fake.asked('make').length, 1);
  fake.drop('read');
  await ask(at('read'), { label, signal });
  assert.equal(fake.asked('read').length, 2);
  fake.drop('gone', { times: 5 });
  assert.equal((await failureOf(ask(at('gone'), { label, signal }))).code, 'upstream_error');
  assert.equal(fake.asked('gone').length, 2);

  const closed = await startFakeWechat();
  await closed.close();
  const never = await failureOf(ask(`${closed.origin}/make?access_token=abc`, { label, signal, json: {}, creates: true }));
  assert.equal(never.code, 'upstream_error');
  assert.ok(!JSON.stringify([never.toError(), never.log]).includes('abc'));
});

test('an answer that is too long or too late', async () => {
  for (const creates of [false, true]) {
    fake.fail('long', { text: 'x'.repeat(5000) });
    assert.equal((await failureOf(ask(at('long'), { label, signal, json: {}, maxBytes: 1000, creates }))).code, creates ? 'uncertain' : 'upstream_error');
    const held = fake.hold('late');
    assert.equal((await failureOf(ask(at('late'), { label, signal, json: {}, timeoutMs: 50, creates }))).code, creates ? 'uncertain' : 'timeout');
    held.release();
  }
});

test('a service’s words are shown in one line, without a secret or the query of an address', () => {
  assert.equal(said('no\n token  abc/d+e or abc%2Fd%2Be', ['abc/d+e']), 'no token … or …');
  assert.equal(said('see https://example.com/a?project=1&key=2 and access_token=xyz&b=1.'), 'see https://example.com/a and access_token=…&b=1.');
  assert.equal(said('x'.repeat(1000))!.length, 300);
  assert.equal(said(undefined), undefined);
  assert.equal(said(' \n'), undefined);
  assert.equal(said('a\u202e\u0085b'), 'a b');
});

test('an answer that says all by its status: an empty one is one, and a redirect is told to whoever asks', async () => {
  fake.fail('empty', undefined, { status: 201, headers: { location: '/posts/1' } });
  const made = await ask(at('empty'), { label, signal, json: {}, creates: true, byStatus: true });
  assert.deepEqual([made.ok, made.status, made.json, made.headers.get('location')], [true, 201, false, '/posts/1']);
  // For the others an answer that cannot be read leaves open what was made.
  fake.fail('empty', undefined, { status: 201 });
  assert.equal((await failureOf(ask(at('empty'), { label, signal, json: {}, creates: true }))).code, 'uncertain');

  fake.fail('moved', {}, { status: 302, headers: { location: 'https://example.com/new?token=abc#d' } });
  const told: (string | undefined)[] = [];
  const failure = await failureOf(ask(at('moved'), { label, signal, json: {}, redirected: (to) => (told.push(to), new SendFailure('upstream_error', 'Moved.')) }));
  assert.deepEqual([failure.message, told], ['Moved.', ['https://example.com/new']]);
});

test('an address a site gave is opened without a token, without following it further, and only so far', async () => {
  fake.fail('long', { text: 'x'.repeat(5000) }, { headers: { 'content-type': 'text/html' } });
  const seen = await look(at('long'), { label, signal, maxBytes: 100 });
  assert.deepEqual([seen.status, seen.type, seen.bytes.length <= 100], [200, 'text/html', true]);
  assert.equal(fake.asked('long').at(-1)!.headers.authorization, undefined);
  fake.fail('away', {}, { status: 302, headers: { location: `${fake.origin}/never` } });
  assert.equal((await look(at('away'), { label, signal })).status, 302);
  assert.equal(fake.asked('never').length, 0);
});

test('only an address of this computer stands in for a service', () => {
  const variable = 'OPEN_ARTIFACTS_SEND_TEST_URL';
  const real = 'https://api.example.com';
  for (const [value, origin] of [['http://127.0.0.1:81/x', 'http://127.0.0.1:81'], ['http://localhost:81', 'http://localhost:81'], ['https://example.com', real], ['http://10.0.0.1', real], ['file:///tmp', real], ['', real]] as const) {
    process.env[variable] = value;
    assert.equal(originOf(real, variable), origin, value);
  }
  delete process.env[variable];
  assert.equal(originOf(real, variable), real);
});

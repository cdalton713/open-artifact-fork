/** The pieces on their own: the key taken out of text, words from character times, segments, a WAV around PCM. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wavSeconds } from '@openartifactsai/protocol';
import { assignWords, failureFromStatus, failureFromTask, isLoopbackUrl, KEY_MASK, pcmToWav, scrubDeep, scrubKey, segmentsFromTokens, wordsFromCharacters } from '../src/index.ts';

const KEY = 'sk-test-ABCDEFGHIJKLMNOP1234';

test('scrubKey takes out the key and any piece of 6+ characters from its start or end', () => {
  assert.equal(scrubKey(`bad key ${KEY}.`, KEY), `bad key ${KEY_MASK}.`);
  assert.equal(scrubKey('Incorrect API key provided: sk-test-AB****1234', KEY), `Incorrect API key provided: ${KEY_MASK}****1234`);
  assert.equal(scrubKey('ends in OP1234 here', KEY), `ends in ${KEY_MASK} here`);
  assert.equal(scrubKey('sk-te and 1234 are too short to mean it', KEY), 'sk-te and 1234 are too short to mean it');
  assert.equal(scrubKey('nothing', undefined), 'nothing');
  assert.deepEqual(scrubDeep({ error: { message: `x ${KEY}` }, list: [KEY, 3] }, KEY), { error: { message: `x ${KEY_MASK}` }, list: [KEY_MASK, 3] });
});

test('a refused key is said in fixed words, whatever the vendor wrote', () => {
  for (const status of [401, 403]) {
    const failure = failureFromStatus(status, JSON.stringify({ error: { message: `key ${KEY} is wrong` } }), 'Vendor');
    assert.equal(failure.code, 'session_expired');
    assert.ok(!failure.message.includes('ABCDEF'));
  }
  assert.equal(failureFromStatus(400, JSON.stringify({ error: { message: 'Your request was rejected by the safety system.', code: 'moderation_blocked' } }), 'V').code, 'refused');
  assert.equal(failureFromStatus(422, JSON.stringify({ detail: [{ msg: 'field required' }] }), 'V').message, 'V: field required');
});

test('content a vendor declines is refused in its own words; a request it cannot read stays invalid_request', () => {
  // Gemini's generation blocked codes, as its errors carry them (`error.code`), and the same in capitals.
  for (const code of ['prohibited_content', 'recitation', 'blocklist', 'content_blocked', 'safety', 'PROHIBITED_CONTENT', 'RECITATION', 'BLOCKLIST']) {
    const message = `The request was blocked (${code}).`;
    const failure = failureFromStatus(400, JSON.stringify({ error: { code, message } }), 'Gemini');
    assert.equal(failure.code, 'refused', code);
    assert.equal(failure.message, `Gemini: ${message}`, code);
    assert.equal(failure.status, 400);
  }
  // ElevenLabs' music: a prompt with copyrighted material (`detail.status`), with whatever status it comes as.
  for (const status of [400, 422]) {
    const failure = failureFromStatus(status, JSON.stringify({ detail: { status: 'bad_prompt', message: 'The prompt names a copyrighted work.', data: { prompt_suggestion: 'An upbeat pop song' } } }), 'ElevenLabs');
    assert.deepEqual([failure.code, failure.message], ['refused', 'ElevenLabs: The prompt names a copyrighted work.']);
  }
  // Not a refusal: a parameter the vendor does not take, a bad value.
  for (const [code, message] of [['invalid_request', 'Unknown parameter: tempo.'], ['INVALID_ARGUMENT', 'duration must be at most 30.'], ['parameter_unknown', 'No such field: loop.']]) {
    assert.equal(failureFromStatus(400, JSON.stringify({ error: { code, message } }), 'Gemini').code, 'invalid_request', code);
  }
});

test('a task that ended on content its vendor declines is refused; another failure is upstream_error', () => {
  for (const code of ['prohibited_content', 'recitation', 'blocklist', 'content_blocked', 'safety', 'OutputVideoSensitiveContentDetected']) {
    const failure = failureFromTask(code, 'The clip was not made.', 'Vendor', 'no clip.');
    assert.deepEqual([failure.code, failure.message], ['refused', `Vendor: The clip was not made. (${code})`], code);
  }
  assert.equal(failureFromTask('quota_exceeded', 'Too many.', 'Vendor', 'no clip.').code, 'rate_limited');
  assert.equal(failureFromTask('internal', 'Something broke.', 'Vendor', 'no clip.').code, 'upstream_error');
});

test('loopback addresses', () => {
  for (const url of ['http://localhost:1', 'http://127.0.0.1', 'http://127.9.9.9:80/v1', 'http://[::1]:3000', 'http://app.localhost']) assert.equal(isLoopbackUrl(url), true, url);
  for (const url of ['https://api.openai.com/v1', 'http://10.0.0.1', 'http://localhost.example.com', 'not a url', undefined]) assert.equal(isLoopbackUrl(url), false, String(url));
});

test('words from character times: spaces split them, punctuation stays with its word, CJK characters stand alone', () => {
  const chars = [...'Go, now!'];
  const words = wordsFromCharacters(
    chars,
    chars.map((_, i) => i * 0.1),
    chars.map((_, i) => i * 0.1 + 0.1),
  );
  assert.deepEqual(words, [
    { text: 'Go,', start: 0, end: 0.3 },
    { text: 'now!', start: 0.4, end: 0.8 },
  ]);
  const cjk = [...'我们 OK。'];
  assert.deepEqual(
    wordsFromCharacters(
      cjk,
      cjk.map((_, i) => i),
      cjk.map((_, i) => i + 1),
    ).map((w) => w.text),
    ['我', '们', 'OK。'],
  );
});

test('segments: a sentence end or a gap over a second starts a new one; words only when asked', () => {
  const tokens = [
    { text: 'One.', start: 0, end: 0.5 },
    { text: 'Two', start: 0.6, end: 0.9 },
    { text: 'three', start: 2.5, end: 3 },
  ];
  assert.deepEqual(segmentsFromTokens(tokens, false), [
    { start: 0, end: 0.5, text: 'One.' },
    { start: 0.6, end: 0.9, text: 'Two' },
    { start: 2.5, end: 3, text: 'three' },
  ]);
  assert.equal(segmentsFromTokens(tokens, true)[0]!.words!.length, 1);
  const assigned = assignWords(
    [
      { start: 0, end: 1, text: 'a b' },
      { start: 1, end: 2, text: 'c' },
    ],
    [
      { text: 'a', start: 0, end: 0.4 },
      { text: 'b', start: 0.5, end: 0.9 },
      { text: 'c', start: 1.0, end: 1.5 },
    ],
  );
  assert.deepEqual(
    assigned.map((s) => s.words!.map((w) => w.text)),
    [['a', 'b'], ['c']],
  );
});

test('a WAV around PCM measures as the protocol measures it', () => {
  const wav = pcmToWav(new Uint8Array(48000), 24000);
  assert.equal(wavSeconds(wav), 1);
});

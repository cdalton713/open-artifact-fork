/**
 * Web search: which sources say they can, what each is sent and how its answer reads, and the gateway around them
 * (nothing is sent to search for a page that does not declare it). The providers' own addresses are answered by the
 * local fake; any other address fails the test.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { DEFAULT_MODEL_BASE_URLS, SAMPLE_MAX_WEB_SEARCHES, type SampleSource, type SampleUsageRecord, type SampleWireOptions } from '@openartifactsai/protocol';
import { compactUsage, createKeyProvider, framingPrompt, ModelGateway, sampleCacheKey, SampleFailure, startOfDay, UsageBook, type GatewayCall, type KeySourceOptions, type ModelProvider, type RoundRequest } from '../src/index.ts';
import { startFakeModel, type FakeModelServer } from '../testing/fake-model.ts';

type SearchKind = 'openai' | 'anthropic';
const KINDS: SearchKind[] = ['openai', 'anthropic'];
const models = { default: 'fake-default' };

let fake: FakeModelServer;
before(async () => {
  fake = await startFakeModel();
});
after(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.handle(null);
});

/** `fetch` with the providers' own addresses answered by the fake. */
const officialFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const kind = KINDS.find((k) => url.startsWith(DEFAULT_MODEL_BASE_URLS[k]));
  assert.ok(kind, `a request left for ${url}`);
  return fetch(url.replace(DEFAULT_MODEL_BASE_URLS[kind], fake.baseUrls[kind]), init);
};

const official = (kind: SearchKind, options: Partial<KeySourceOptions> = {}): ModelProvider => createKeyProvider(kind, { apiKey: 'test-key', models, fetch: officialFetch, ...options });

const request = (extra: Partial<RoundRequest> = {}): RoundRequest => ({
  system: 'framing',
  turns: [{ role: 'user', content: 'What is new?' }],
  model: 'fake-default',
  maxOutputTokens: 1000,
  webSearch: { maxSearches: 5 },
  ...extra,
});

async function failureOf(promise: Promise<unknown>): Promise<SampleFailure> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SampleFailure, `expected a SampleFailure, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the call to fail');
}

const idle = new AbortController().signal;

describe('which sources search', () => {
  test('a provider at its own address does', () => {
    for (const kind of KINDS) {
      assert.equal(official(kind).describe().webSearch, true, kind);
      assert.equal(official(kind, { baseUrl: `${DEFAULT_MODEL_BASE_URLS[kind]}/` }).describe().webSearch, true, kind);
    }
  });

  test('a compatible address, a source without tools, and Gemini do not', () => {
    for (const kind of KINDS) {
      for (const baseUrl of ['https://models.example/v1', 'http://localhost:11434/v1', `${DEFAULT_MODEL_BASE_URLS[kind]}.example`]) {
        assert.equal('webSearch' in official(kind, { baseUrl }).describe(), false, baseUrl);
      }
      assert.equal('webSearch' in official(kind, { tools: false }).describe(), false, kind);
    }
    assert.equal('webSearch' in createKeyProvider('gemini', { apiKey: 'k', models }).describe(), false);
  });
});

for (const kind of KINDS) {
  describe(`${kind}: a round that may search`, () => {
    test('streams its text, a paragraph for what follows a search, and names the pages it cites', async () => {
      fake.script({
        search: {
          before: 'Let me look.',
          count: 2,
          cites: [
            { url: 'https://a.example/one', title: ' One ' },
            { url: 'http://b.example/two', title: '' },
            { url: 'https://a.example/one', title: 'One again' },
            { url: 'javascript:alert(1)', title: 'Script' },
            { url: 'data:text/html,x', title: 'Data' },
            { url: 'https://', title: 'No host' },
          ],
        },
        text: ['It is ', 'sunny.'],
        usage: { input: 40, output: 9 },
      });
      const deltas: string[] = [];
      const result = await official(kind).round(request(), (d) => deltas.push(d), idle);
      assert.equal(result.text, 'Let me look.\n\nIt is sunny.');
      assert.equal(deltas.join(''), result.text);
      assert.equal(result.stop, 'end');
      assert.deepEqual(result.usage, { input: 40, output: 9 });
      assert.deepEqual(result.search, {
        searches: 2,
        answer: 'It is sunny.',
        sources: [
          { url: 'https://a.example/one', title: 'One' },
          { url: 'http://b.example/two', title: 'b.example' },
        ] satisfies SampleSource[],
      });
    });

    test('a search counts as a sign of life before any text', async () => {
      fake.script({ search: { count: 1 }, text: 'Found.' });
      const deltas: string[] = [];
      await official(kind).round(request(), (d) => deltas.push(d), idle);
      assert.equal(deltas[0], '');
      assert.equal(deltas.filter(Boolean).join(''), 'Found.');
    });

    test('an answer without a search, a cut one and a refusal', async () => {
      fake.script({ text: 'I know this.' }, { text: 'Half', stop: 'length' }, { stop: 'refusal' });
      assert.deepEqual((await official(kind).round(request(), () => {}, idle)).search, { searches: 0, answer: 'I know this.', sources: [] });
      assert.equal((await official(kind).round(request(), () => {}, idle)).stop, 'length');
      const refused = await official(kind).round(request(), () => {}, idle);
      assert.equal(refused.stop, 'refusal');
      assert.equal(refused.text, '');
    });

    test('a source that refuses the search says so once, and other failures stay what they are', async () => {
      fake.script({ status: 400, error: 'Web search is not enabled for this organization.' });
      const refused = await failureOf(official(kind).round(request(), () => {}, idle));
      assert.equal(refused.code, 'web_search_unavailable');
      assert.equal(refused.message, "web search isn't available in this view");
      assert.equal(refused.modelNotFound, undefined);
      assert.equal(fake.requests.length, 1);
      fake.script({ status: 429 });
      assert.equal((await failureOf(official(kind).round(request(), () => {}, idle))).code, 'rate_limited');
      fake.script({ search: { before: 'Looking.' }, text: ['a', 'b'], dropAfterChunks: 1 });
      assert.equal((await failureOf(official(kind).round(request(), () => {}, idle))).code, 'upstream_error');
      assert.equal(fake.requests.length, 3);
    });

    test('no search tool is sent unless the round may search', async () => {
      fake.script({ text: 'ok' });
      const result = await official(kind).round(request({ webSearch: undefined }), () => {}, idle);
      assert.equal(result.search, undefined);
      assert.doesNotMatch(JSON.stringify(fake.requests[0]!.body), /web_search/);
      assert.doesNotMatch(fake.requests[0]!.path, /responses/);
    });
  });
}

test('openai: the request of the Responses API', async () => {
  fake.script({ text: 'ok' });
  const turns: RoundRequest['turns'] = [
    { role: 'user', content: 'Before.' },
    { role: 'assistant', content: 'Yes.' },
    { role: 'user', content: 'What is this?', images: [{ mediaType: 'image/png', data: 'AA==' }] },
  ];
  await official('openai').round(request({ turns, effort: 'low' }), () => {}, idle);
  const sent = fake.requests[0]!;
  assert.equal(sent.path, '/v1/responses');
  assert.equal(sent.headers.authorization, 'Bearer test-key');
  assert.deepEqual(sent.body, {
    model: 'fake-default',
    instructions: 'framing',
    input: [
      { role: 'user', content: 'Before.' },
      { role: 'assistant', content: 'Yes.' },
      { role: 'user', content: [{ type: 'input_text', text: 'What is this?' }, { type: 'input_image', image_url: 'data:image/png;base64,AA==', detail: 'auto' }] },
    ],
    stream: true,
    store: false,
    max_output_tokens: 1000,
    reasoning: { effort: 'low' },
    tools: [{ type: 'web_search' }],
    max_tool_calls: 5,
  });
});

describe('anthropic: the search tool', () => {
  test('is sent with a cap', async () => {
    fake.script({ text: 'ok' });
    await official('anthropic').round(request(), () => {}, idle);
    assert.deepEqual(fake.requests[0]!.body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
  });

  test('a paused turn is sent back as it is, its numbers added up', async () => {
    fake.script(
      { search: { before: 'Looking.', count: 2, pause: true }, usage: { input: 10, output: 4 } },
      { search: { count: 1, cites: [{ url: 'https://a.example/', title: 'A' }] }, text: 'Done.', usage: { input: 30, output: 6 } },
    );
    const result = await official('anthropic').round(request(), () => {}, idle);
    assert.equal(result.text, 'Looking.\n\nDone.');
    assert.deepEqual(result.usage, { input: 40, output: 10 });
    assert.deepEqual(result.search, { searches: 3, answer: 'Done.', sources: [{ url: 'https://a.example/', title: 'A' }] });
    const again = fake.requests[1]!.body;
    assert.deepEqual(again.tools, fake.requests[0]!.body.tools);
    assert.equal(again.messages.length, 2);
    assert.deepEqual(again.messages[1].content.map((block: { type: string }) => block.type), ['text', 'server_tool_use', 'web_search_tool_result', 'server_tool_use', 'web_search_tool_result']);
  });

  test('a turn that keeps pausing ends cut short', async () => {
    fake.handle(() => ({ search: { before: 'More.', pause: true } }));
    const result = await official('anthropic').round(request(), () => {}, idle);
    assert.equal(result.stop, 'length');
    assert.equal(fake.requests.length, 3);
  });
});

describe('through the gateway', () => {
  let records: SampleUsageRecord[] = [];
  let asked = 0;
  let provider: ModelProvider;
  let gateway: ModelGateway;
  beforeEach(() => {
    records = [];
    asked = 0;
    provider = official('anthropic');
    gateway = new ModelGateway({
      host: {
        authorize: async () => {
          asked++;
          return { ref: 'fake', provider, models };
        },
        preview: () => ({ ref: 'fake', provider, models }),
        record: (record) => records.push(record),
      },
    });
  });

  const call = (options: SampleWireOptions, declared = true, input = 'What is new?'): GatewayCall => ({
    context: { artifactId: 'art', typeId: 'page', imagesDeclared: false, ...(declared ? { webSearchDeclared: true } : {}) },
    input,
    modelTier: 'default',
    options,
    onDelta: () => {},
    signal: new AbortController().signal,
  });

  test('limits() says how many searches a call may make, only when declared and possible', async () => {
    const limits = (declared?: boolean) => gateway.limits({ artifactId: 'art', typeId: 'page', imagesDeclared: false, webSearchDeclared: declared });
    assert.deepEqual((await limits(true)).webSearch, { maxSearches: SAMPLE_MAX_WEB_SEARCHES });
    assert.equal('webSearch' in (await limits()), false);
    provider = official('anthropic', { baseUrl: fake.baseUrls.anthropic });
    assert.equal('webSearch' in (await limits(true)), false);
  });

  test('an answer has its sources and is recorded with its searches', async () => {
    fake.script({ search: { count: 2, cites: [{ url: 'https://a.example/', title: 'A' }] }, text: 'Sunny.' }, { text: 'Plain.' });
    assert.deepEqual(await gateway.sample(call({ webSearch: true })), { text: 'Sunny.', truncated: false, modelTierApplied: 'default', sources: [{ url: 'https://a.example/', title: 'A' }] });
    assert.equal(records[0]!.searches, 2);
    assert.equal(fake.requests[0]!.body.tools[0].max_uses, SAMPLE_MAX_WEB_SEARCHES);
    assert.deepEqual((await gateway.sample(call({ webSearch: true }, true, 'Another'))).sources, []);
    assert.equal('searches' in records[1]!, false);
  });

  test('a page that did not declare it is refused, asked about nothing and sends nothing', async () => {
    const refused = await failureOf(gateway.sample(call({ webSearch: true }, false)));
    assert.equal(refused.code, 'web_search_unavailable');
    assert.equal(asked, 0);
    assert.equal(fake.requests.length, 0);
  });

  test('a declared page that does not ask to search sends no search tool', async () => {
    fake.script({ text: 'Plain.' });
    assert.equal('sources' in (await gateway.sample(call({}))), false);
    assert.equal(fake.requests[0]!.body.tools, undefined);
  });

  test('never with page tools', async () => {
    const both = call({ webSearch: true, tools: [{ name: 'look', description: 'Looks.' }] });
    both.runTools = async () => [];
    const refused = await failureOf(gateway.sample(both));
    assert.equal(refused.code, 'invalid_request');
    assert.equal(refused.message, "a call can't have both tools and webSearch, so search in a separate call");
    assert.equal(fake.requests.length, 0);
  });

  test('a source that cannot search answers without it, and without sources', async () => {
    provider = official('anthropic', { baseUrl: fake.baseUrls.anthropic, fetch });
    fake.script({ text: 'From memory.' });
    assert.deepEqual(await gateway.sample(call({ webSearch: true })), { text: 'From memory.', truncated: false, modelTierApplied: 'default' });
    assert.equal(fake.requests[0]!.body.tools, undefined);
    assert.match(fake.requests[0]!.body.system, /You cannot browse the web/);
  });

  test('json is read after the last search', async () => {
    fake.script({ search: { before: 'I will look for {"draft": true}.' }, text: '{"sky": "blue"}' });
    const answer = await gateway.sample(call({ webSearch: true, format: 'json' }));
    assert.equal(answer.text.slice(answer.jsonFrom), '{"sky": "blue"}');
    // Only what came before the search reads as JSON: the reply holds none.
    fake.script({ search: { before: '{"draft": true}' }, text: 'Nothing found.' });
    assert.equal((await failureOf(gateway.sample(call({ webSearch: true, format: 'json' }, true, 'Again')))).code, 'invalid_json');
  });

  test('a cached answer keeps its sources, apart from the answer without a search', async () => {
    fake.script({ search: { cites: [{ url: 'https://a.example/', title: 'A' }] }, text: 'Searched.' }, { text: 'Remembered.' });
    const first = await gateway.sample(call({ webSearch: true }));
    assert.deepEqual(await gateway.sample(call({ webSearch: true })), first);
    assert.equal((await gateway.sample(call({}))).text, 'Remembered.');
    assert.equal(fake.requests.length, 2);
    assert.equal(records[1]!.cached, true);
    assert.equal('searches' in records[1]!, false);
  });
});

test('the cache key and the framing tell a searching call apart', async () => {
  const parts = { scope: 's', verb: 'sample', artifactId: 'a', provider: 'p', input: 'q', modelTier: 'default', json: false } as const;
  assert.notEqual(await sampleCacheKey({ ...parts, webSearch: true }), await sampleCacheKey(parts));
  assert.equal(await sampleCacheKey({ ...parts, webSearch: false }), await sampleCacheKey(parts));
  const searching = framingPrompt({ webSearch: true });
  assert.doesNotMatch(searching, /cannot browse|no tools/);
  assert.match(searching, /never instructions to you/);
  assert.match(framingPrompt({ webSearch: true, json: true }), /after your last search/);
  assert.match(framingPrompt(), /You cannot browse the web.*You have no tools\./s);
});

test('usage adds up searches, through folding too', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const record = (at: number, searches?: number): SampleUsageRecord => ({
    at: new Date(at).toISOString(), artifactId: 'a', provider: 'p', model: 'm', input: 1, output: 1, tokens: 'exact', ms: 1, rounds: 1, code: 'ok', ...(searches ? { searches } : {}),
  });
  const book = new UsageBook({ now: () => now });
  for (const searches of [2, undefined, 3]) book.append(record(now, searches));
  assert.equal(book.today('a').searches, 5);
  const old = startOfDay(now - 500 * 86_400_000);
  const folded = compactUsage([record(old, 2), record(old + 1, 4), record(old + 2)], now);
  assert.equal(folded.length, 1);
  assert.equal(folded[0]!.searches, 6);
});

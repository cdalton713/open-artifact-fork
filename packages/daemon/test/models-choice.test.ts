/**
 * The model and effort the person chooses for an agent app's command line, without a daemon: the profile's `efforts`,
 * `listModels` and `knownModels` (and the shipped ones); a listed effort reaching the command line; the lists of models
 * as each app prints them, read once a day from a fake command line; the choice merged into the source's tiers, its
 * effort, Settings → Models' view of it, and `models.set`'s check.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RoundRequest } from '@openartifactsai/model-gateway';
import type { HarnessGenerate, HarnessModelChoice, HarnessProfile } from '@openartifactsai/protocol';
import { generateOf, validGenerate } from '../src/harness-profiles.ts';
import { ModelCatalog, parseModelList } from '../src/models/cli/catalog.ts';
import { chosenModels, cliSources, createCliProvider, effortsOf } from '../src/models/cli/index.ts';
import { HarnessSources } from '../src/models/harness-sources.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-cli.mjs');
const request = (extra: Partial<RoundRequest> = {}): RoundRequest => ({ system: 'Be brief.', turns: [{ role: 'user', content: 'Hi' }], model: '', maxOutputTokens: 100, ...extra });

/** A `generate` that runs the fake command line, writing its argv to a report file. */
function fake(env: Record<string, string>, extra: Partial<HarnessGenerate> = {}): { generate: HarnessGenerate; report: () => { argv: string[]; cwd: string } } {
  const file = join(tempDir('open-artifacts-choice-report-'), 'report.json');
  return {
    generate: {
      command: [[process.execPath, FAKE]],
      args: [['--model', '${model}'], ['--effort', '${effort}']],
      input: 'stdin',
      output: 'text',
      isolation: 'no-tools',
      env: { FAKE_REPORT: file, ...env },
      ...extra,
    },
    report: () => JSON.parse(readFileSync(file, 'utf8')),
  };
}

const BASE = { command: ['x'], args: [['--model', '${model}'], ['--effort', '${effort}']], input: 'stdin', output: 'text', isolation: 'no-tools' };

test('validGenerate: efforts only with an ${effort} group and known levels; listModels and knownModels only with ${model}', () => {
  assert.deepEqual(validGenerate({ ...BASE, efforts: ['max', 'low', 'xhigh'] })?.efforts, ['low', 'xhigh', 'max'], 'least first');
  assert.equal(validGenerate({ ...BASE, efforts: ['low', 'low'] }), null);
  assert.equal(validGenerate({ ...BASE, efforts: ['ultra'] }), null);
  assert.equal(validGenerate({ ...BASE, efforts: [] }), null);
  assert.equal(validGenerate({ ...BASE, args: [['--model', '${model}']], efforts: ['low'] }), null);
  assert.deepEqual(validGenerate({ ...BASE, listModels: { args: ['models', '--all'], output: 'lines' } })?.listModels, { args: ['models', '--all'], output: 'lines' });
  assert.equal(validGenerate({ ...BASE, listModels: { args: ['${prompt}'], output: 'lines' } }), null, 'no placeholders');
  assert.equal(validGenerate({ ...BASE, listModels: { args: [], output: 'xml' } }), null);
  assert.equal(validGenerate({ ...BASE, args: [['--effort', '${effort}']], listModels: { args: [], output: 'lines' } }), null);
  assert.deepEqual(validGenerate({ ...BASE, knownModels: ['sonnet', 'opus', 'sonnet'] })?.knownModels, ['sonnet', 'opus']);
  assert.equal(validGenerate({ ...BASE, knownModels: ['--bad'] }), null);
});

test('the shipped profiles: which efforts each takes, and how each lists its models', () => {
  const claude = generateOf('claude-code')!;
  assert.deepEqual(effortsOf(claude), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(claude.knownModels, ['haiku', 'sonnet', 'opus', 'fable']);
  assert.equal(claude.listModels, undefined);
  assert.deepEqual(generateOf('copilot')!.listModels, { args: ['help', 'config'], output: 'copilot-help-config' });
  assert.deepEqual(effortsOf(generateOf('copilot')!), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(generateOf('cursor')!.listModels, { args: ['--list-models'], output: 'cursor-models' });
  assert.deepEqual(effortsOf(generateOf('cursor')!), [], 'Cursor names the effort in the model');
  assert.deepEqual(generateOf('codex')!.listModels, { args: ['debug', 'models'], output: 'codex-models' });
  assert.deepEqual(effortsOf({ args: [['--effort', '${effort}']] }), ['low', 'medium', 'high'], 'a profile that lists none: the page levels');
});

test('a level the profile lists reaches the command line; one it does not list never does', async () => {
  for (const [effort, expected] of [['xhigh', ['--effort', 'xhigh']], ['max', []], ['high', ['--effort', 'high']]] as const) {
    const { generate, report } = fake({ FAKE_LINES: JSON.stringify(['ok']) }, { efforts: ['low', 'medium', 'high', 'xhigh'] });
    await createCliProvider('fake', generate, { label: 'Fake' }).round(request({ effort }), () => undefined, new AbortController().signal);
    assert.deepEqual(report().argv, expected, effort);
  }
});

test('the lists as each app prints them', () => {
  const cursor = 'Available models\n\nauto - Auto (current, default)\ngpt-5.3-codex - Codex 5.3\nclaude-opus-5-5-high - Opus 5.5 High\n\nTip: use --model <id> to switch.\nnot - a model\n';
  assert.deepEqual(parseModelList('cursor-models', cursor), [
    { id: 'auto', label: 'Auto' },
    { id: 'gpt-5.3-codex', label: 'Codex 5.3' },
    { id: 'claude-opus-5-5-high', label: 'Opus 5.5 High' },
  ]);
  const copilot = '  `logLevel`: how much\n    - "debug"\n\n  `model`: AI model to use for Copilot CLI.\n    - "claude-sonnet-5.5"\n    - "gpt-6.2-sol"\n    - "claude-sonnet-5.5"\n\n  `contextTier`: tier\n    - "default"\n';
  assert.deepEqual(parseModelList('copilot-help-config', copilot), [{ id: 'claude-sonnet-5.5' }, { id: 'gpt-6.2-sol' }], 'only the model section, each once');
  const codex = JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' }, { slug: 'gpt-reserve', display_name: 'Reserve', visibility: 'hide' }, { slug: '-x' }] });
  assert.deepEqual(parseModelList('codex-models', `warning: something\n${codex}`), [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }], 'hidden and unsafe ones left out');
  assert.deepEqual(parseModelList('codex-models', 'not json'), []);
  assert.deepEqual(parseModelList('lines', '# models\nalpha\nbeta - Beta One\n\x1b[1mgamma\x1b[0m\n'), [{ id: 'alpha' }, { id: 'beta', label: 'Beta One' }, { id: 'gamma' }]);
});

test('a list is read once from the command line in an empty folder, kept, read again on refresh; one it cannot read says why', async () => {
  const tmpRoot = tempDir('open-artifacts-catalog-');
  const { generate, report } = fake({ FAKE_LINES: JSON.stringify(['alpha - Alpha', 'beta']), FAKE_STDIN: 'ignore' }, { listModels: { args: ['list', 'models'], output: 'lines' } });
  let now = Date.parse('2026-11-29T10:00:00Z');
  const catalog = new ModelCatalog({ tmpRoot, now: () => now });
  const first = await catalog.get('fake', generate);
  assert.deepEqual(first.models, [{ id: 'alpha', label: 'Alpha' }, { id: 'beta' }]);
  assert.equal(first.at, '2026-11-29T10:00:00.000Z');
  assert.deepEqual(report().argv, ['list', 'models'], 'the list arguments only: no prompt, no model');
  assert.ok(!existsSync(report().cwd), 'its folder is removed');
  assert.deepEqual(readdirSync(tmpRoot), []);
  now += 60_000;
  assert.equal((await catalog.get('fake', generate)).at, first.at, 'kept');
  assert.notEqual((await catalog.get('fake', generate, true)).at, first.at, 'refresh reads it again');
  now += 25 * 3_600_000;
  assert.equal((await catalog.get('fake', generate)).at, new Date(now).toISOString(), 'a day later it is read again');

  const empty = fake({ FAKE_LINES: '[]', FAKE_STDERR: 'not signed in', FAKE_EXIT: '1', FAKE_STDIN: 'ignore' }, { listModels: { args: [], output: 'lines' } });
  const failed = await catalog.get('empty', empty.generate);
  assert.deepEqual(failed.models, []);
  assert.match(failed.error!, /not signed in/);
  const none = await catalog.get('none', { ...empty.generate, listModels: undefined } as HarnessGenerate);
  assert.match(none.error!, /cannot list/);
  const missing = await catalog.get('missing', { ...empty.generate, command: [[join(tmpRoot, 'no-such-program')]] });
  assert.match(missing.error!, /not found/);
});

test('chosenModels: a chosen tier wins, another keeps the profile’s, an empty default is the app’s own', () => {
  assert.deepEqual(chosenModels({ default: 'sonnet', quick: 'haiku', complex: 'opus' }, { models: { default: 'claude-sonnet-5-5' } }), { default: 'claude-sonnet-5-5', quick: 'haiku', complex: 'opus' });
  assert.deepEqual(chosenModels({ default: '' }, { models: { quick: 'q' } }), { default: '', quick: 'q' });
  assert.deepEqual(chosenModels({ default: '' }), { default: '' });
});

test('the choice reaches the source: its tiers, models, effort and the view; models.set is checked against the profile', async () => {
  const { generate, report } = fake({ FAKE_LINES: JSON.stringify(['ok']) }, { efforts: ['low', 'medium', 'high', 'xhigh'], knownModels: ['sonnet'], listModels: { args: [], output: 'lines' } });
  const profiles = [{ name: 'fakeapp', title: 'Fake App', agentName: 'A', level: 'L1', entry: 'mcp', wake: ['inbox'], generate } as HarnessProfile];
  const cli = await cliSources(profiles);
  const choices: Record<string, HarnessModelChoice> = {};
  const sources = new HarnessSources({ adapters: () => [], cli: async () => cli, choiceOf: (h) => choices[h] });
  await sources.refresh(true);

  let [view] = sources.views();
  assert.deepEqual(view!.cli, { model: true, efforts: ['low', 'medium', 'high', 'xhigh'], lists: true, known: ['sonnet'], defaults: {}, choice: {}, applies: true });
  assert.deepEqual(sources.resolve('fakeapp', { artifactId: 'a', title: 'A' })?.models, { default: '' });
  assert.equal(sources.resolve('fakeapp', { artifactId: 'a', title: 'A' })?.effort, undefined);

  choices.fakeapp = { models: { default: 'big-model', quick: 'small-model' }, effort: 'xhigh' };
  [view] = sources.views();
  assert.deepEqual(view!.tiers, ['quick', 'default']);
  assert.deepEqual(view!.cli?.choice, choices.fakeapp);
  const resolved = sources.resolve('fakeapp', { artifactId: 'a', title: 'A' })!;
  assert.deepEqual(resolved.models, { default: 'big-model', quick: 'small-model' });
  assert.equal(resolved.effort, 'xhigh');
  assert.deepEqual(resolved.provider.describe().tiers, ['quick', 'default']);
  await resolved.provider.round(request({ model: 'small-model', effort: 'xhigh' }), () => undefined, new AbortController().signal);
  assert.deepEqual(report().argv, ['--model', 'small-model', '--effort', 'xhigh']);

  choices.fakeapp = { effort: 'max' };
  assert.equal(sources.resolve('fakeapp', { artifactId: 'a', title: 'A' })?.effort, undefined, 'a level the profile does not list is not sent');

  assert.equal(sources.checkChoice('fakeapp', { effort: 'xhigh', models: { default: 'm' } }), null);
  assert.match(sources.checkChoice('fakeapp', { effort: 'max' })!, /takes low, medium, high, xhigh/);
  assert.match(sources.checkChoice('no-such-app', { effort: 'low' })!, /no command line/);
  const noModel = await cliSources([{ ...profiles[0]!, name: 'nomodel', generate: { ...generate, args: [['--effort', '${effort}']], listModels: undefined, knownModels: undefined } } as HarnessProfile]);
  const other = new HarnessSources({ adapters: () => [], cli: async () => noModel, choiceOf: () => undefined });
  await other.refresh(true);
  assert.match(other.checkChoice('nomodel', { models: { default: 'm' } })!, /takes no model/);
  assert.deepEqual(other.views()[0]!.cli, { model: false, efforts: ['low', 'medium', 'high', 'xhigh'], lists: false, known: [], defaults: {}, choice: {}, applies: true });
});

test('while the app answers through its adapter, the view says the choice does not apply and the choice is not sent there', async () => {
  const { generate } = fake({}, {});
  const cli = await cliSources([{ name: 'both', title: 'Both', agentName: 'A', level: 'L1', entry: 'mcp', wake: ['inbox'], generate } as HarnessProfile]);
  const calls: unknown[] = [];
  const sources = new HarnessSources({
    adapters: () => [{ harness: 'both', caps: { stream: true }, round: async (params) => (calls.push(params), { text: 'a', stop: 'end' }) }],
    cli: async () => cli,
    choiceOf: () => ({ models: { default: 'm' }, effort: 'high' }),
  });
  await sources.refresh(true);
  const [view] = sources.views();
  assert.equal(view!.way, 'adapter');
  assert.equal(view!.cli?.applies, false);
  const resolved = sources.resolve('both', { artifactId: 'a', title: 'A' })!;
  assert.equal(resolved.effort, undefined);
  assert.equal(resolved.models.default, 'default');
});

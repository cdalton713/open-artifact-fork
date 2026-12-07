/**
 * The Shell's halves of what a page may not do quietly: a read-only command line is offered for one page only and
 * never preselected, with its warning in the Shell's words; a site offers wider tiers only for an artifact the
 * account owns; a connector confirmation shows the whole arguments with control and format characters escaped, and
 * their size; a saved key stays only while the kind and the endpoint's origin do.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GrantAskEvent, GrantChoice } from '@openartifactsai/protocol';
import { translate, type MessageKey } from '../src/lib/i18n.ts';
import { allowScopes, choiceRows, choicesOfModels, initialChoice, noteText } from '../src/shell/grant.ts';
import { argumentsSummary, argumentsText } from '../src/shell/mcp-connectors.ts';
import { keyStays } from '../src/lib/model-sources.ts';
import { BrowserModels } from '../src/lib/browser-models.ts';

const say = (key: MessageKey, vars?: Record<string, string | number>): string => translate('en', key, vars);
const zh = (key: MessageKey, vars?: Record<string, string | number>): string => translate('zh-CN', key, vars);

const readOnly: GrantChoice = { provider: 'harness:codex', kind: 'harness', label: 'Codex', available: true, note: 'English note', noteCode: 'cli-read-only', artifactOnly: true, way: 'cli' };
const key: GrantChoice = { provider: 'mine', kind: 'openai', label: 'OpenAI', host: 'api.openai.com', available: true };
const ask = (choices: GrantChoice[], extra: Partial<GrantAskEvent> = {}): GrantAskEvent =>
  ({ type: 'grant/ask', ask: 'ask_1', artifactId: 'art_1', typeId: 'page', title: 'T', images: false, choices, ...extra }) as GrantAskEvent;

describe('a read-only command line in the dialog', () => {
  it('is never preselected while another source can answer, and is picked only when it is the one there is', () => {
    const rows = choiceRows(ask([readOnly, key]), [], say);
    assert.equal(initialChoice(rows, 'harness:codex'), 'mine');
    assert.equal(initialChoice(choiceRows(ask([readOnly]), [], say), undefined), 'harness:codex');
    assert.equal(choicesOfModels({ default: null, harnesses: [{ provider: 'harness:codex', title: 'Codex', available: true, artifactOnly: true, noteCode: 'cli-read-only' } as never], providers: [{ name: 'mine', kind: 'openai', label: 'OpenAI', host: 'api.openai.com' } as never] }).preselect, 'mine');
  });

  it('offers this page only; another source the tiers the ask has', () => {
    const rows = choiceRows(ask([readOnly, key]), [], say);
    assert.deepEqual(allowScopes(ask([readOnly, key]), rows[0]), ['artifact']);
    assert.deepEqual(allowScopes(ask([readOnly, key]), rows[1]), ['artifact', 'type', 'all']);
    assert.deepEqual(allowScopes(ask([key], { scopes: ['artifact'] }), rows[1]), ['artifact'], 'a site, an artifact the account does not own');
  });

  it('warns in the Shell’s language, from its code; the daemon’s English stays for a code it does not know', () => {
    const rows = choiceRows(ask([readOnly]), [], zh);
    assert.equal(rows[0]!.warning, true);
    assert.ok(rows[0]!.detail.includes(zh('grantNoteCliReadOnly', { app: 'Codex' })), rows[0]!.detail);
    assert.notEqual(zh('grantNoteCliReadOnly', { app: 'Codex' }), say('grantNoteCliReadOnly', { app: 'Codex' }));
    assert.equal(noteText({ label: 'X', note: 'Kept as said.', noteCode: 'new-code' as never }, say), 'Kept as said.');
  });
});

describe('a site’s dialog and permissions by ownership', () => {
  const make = () => new BrowserModels({ account: 'usr_ada', config: { mode: 'viewer-key' }, origin: 'http://localhost:4900', storage: null, events: null });

  it('an artifact the account does not own: only "this page" is offered, and a wider grant is refused', async () => {
    const models = make();
    models.noteArtifact({ id: 'art_mine', typeId: 'page', title: 'Mine', owned: true });
    models.noteArtifact({ id: 'art_theirs', typeId: 'page', title: 'Theirs', owned: false });
    models.modelsSet({ name: 'fake', provider: { kind: 'openai', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-test-viewer-0000', models: { default: 'm' } } as never, makeDefault: true });
    await models.grantsRevoke({ scope: 'all', provider: 'fake', artifactId: 'art_mine' } as never);
    assert.equal((await models.transport({ id: 'art_mine', typeId: 'page', title: 'Mine', owned: true }).readState()), 'granted');
    assert.equal((await models.transport({ id: 'art_theirs', typeId: 'page', title: 'Theirs', owned: false }).readState()), 'none', 'the account’s "every page" does not cover a page it does not own');
    await assert.rejects(Promise.resolve().then(() => models.grantsRevoke({ scope: 'type', provider: 'fake', artifactId: 'art_theirs' } as never)), (e: Error & { code?: string }) => e.code === 'invalid_argument');
  });
});

describe('a connector confirmation', () => {
  it('shows the whole arguments, escaping control and format characters but keeping new lines', () => {
    const input = { note: 'a\u0007b‮c​d', lines: 'one\ntwo', big: 'x'.repeat(5000) };
    const text = argumentsText(input);
    assert.ok(text.includes('\\u0007') && text.includes('\\u202e') && text.includes('\\u200b'), text.slice(0, 200));
    assert.ok(!/[\u0007‮​]/.test(text));
    assert.ok(text.includes('x'.repeat(5000)), 'not cut short');
    assert.equal(text.split('\n').length, 5, 'pretty JSON, its own new lines');
  });

  it('says its size and how many top-level keys it has, in the Shell’s language', () => {
    assert.match(argumentsSummary({ a: 1, b: 2 }, 'en'), /^\d+ B · 2 top-level keys$/);
    assert.match(argumentsSummary({ a: 'x'.repeat(4000) }, 'en'), /^3\.9 KB · 1 top-level key$/);
    assert.match(argumentsSummary({ a: 1, b: 2 }, 'zh-CN'), /顶层 2 个键/);
  });
});

describe('the source form keeps a saved key', () => {
  const initial = { kind: 'openai' as const, baseUrl: 'https://api.example.com/v1' };
  it('only while the kind and the endpoint’s origin stay', () => {
    assert.equal(keyStays({ kind: 'openai', baseUrl: 'https://api.example.com/v2' }, initial), true, 'another path of the same origin');
    assert.equal(keyStays({ kind: 'openai', baseUrl: 'https://evil.example.net/v1' }, initial), false);
    assert.equal(keyStays({ kind: 'gemini', baseUrl: 'https://api.example.com/v1' }, initial), false);
    assert.equal(keyStays({ kind: 'openai', baseUrl: 'http://api.example.com/v1' }, initial), false, 'another scheme is another origin');
  });
});

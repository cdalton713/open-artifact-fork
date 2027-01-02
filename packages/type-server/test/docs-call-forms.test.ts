/**
 * The JSON a doc command takes is what the action of the same name takes: an update of a tab's body as
 * `{tab?, ops}`, and a batch as the list of its members, beside the whole forms.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runDocAction } from '../src/docs/actions.ts';

type Json = Record<string, unknown>;

const owner = { id: 'owner', name: 'Ada' };
const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-forms-'));
after(() => rmSync(root, { recursive: true, force: true }));

const act = async (name: 'create' | 'read' | 'update' | 'batch', call: unknown): Promise<{ status: number; body: Json }> => runDocAction(name, { call } as Json, { root, owner });
const end = (markdown: string): Json => ({ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown } });
const textOf = async (tab: string): Promise<string> => String((await act('read', { ref: { object: 'node', id: tab }, payload: { kind: 'markdown' } })).body.markdown);

test('an update takes {tab?, ops} as the command does, and a batch the list of its members', async () => {
  assert.equal((await act('create', { name: 'Book', doc: { markdown: '# One\n\nFirst.' } })).status, 200);

  // Without a tab: the first one.
  const first = await act('update', { ops: [end('Second.')] });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.match(await textOf('Tab 1'), /Second\./);

  // A batch as a list: a second tab with its text.
  const added = await act('batch', [
    { $lid: 't', verb: 'create', object: 'file', payload: { name: 'Two' } },
    { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:t' }, markdown: '## Two\n\nOpening.' } },
  ]);
  assert.equal(added.status, 200, JSON.stringify(added.body));

  // By the tab's name, with a guard, and as {tab, payload}.
  const rev = Number(((await act('read', {})).body.files as { name: string; rev: number }[]).find((file) => file.name === 'Two')!.rev);
  const named = await act('update', { tab: 'Two', ifRev: rev, ops: [end('More of two.')] });
  assert.equal(named.status, 200, JSON.stringify(named.body));
  assert.equal((await act('update', { tab: 'Two', payload: { ops: [end('And more.')] } })).status, 200);
  const two = await textOf('Two');
  assert.match(two, /More of two\.[\s\S]*And more\./);
  assert.doesNotMatch(await textOf('Tab 1'), /More of two/);

  // The whole form still works, a tab that is not there is named, and a call without ops or a ref is refused as before.
  assert.equal((await act('update', { ref: { object: 'node', id: 'Two' }, payload: { ops: [end('Whole.')] } })).status, 200);
  const absent = await act('update', { tab: 'Three', ops: [end('Lost.')] });
  assert.deepEqual([absent.status, absent.body.code], [404, 'absent']);
  const empty = await act('update', { tab: 'Two' });
  assert.deepEqual([empty.status, empty.body.code], [400, 'bad_call']);
  assert.equal((await act('batch', 'no')).body.code, 'bad_call');
});

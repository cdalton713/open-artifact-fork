/**
 * The inner shell's side of a site's media (`frame/client/media-shell.ts`): what the page asks goes to the outer Shell
 * (`media_call`), its answers back to the page. A new document's `load` ends the calls of the documents before it,
 * and not its own: a page reads its limits as it starts, before its `load`, and that answer still reaches it.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { MediaShellHost, MediaShellModule } from '../src/frame/client/media-shell.ts';

type Factory = (host: MediaShellHost) => MediaShellModule;
let factory: Factory;

before(async () => {
  (globalThis as { window?: unknown }).window = { __openArtifactsMediaShell: (f: Factory) => (factory = f) };
  await import('../src/frame/client/media-shell.ts');
  delete (globalThis as { window?: unknown }).window;
});

function shell(edits = true) {
  let doc = 1;
  const outer: Array<{ id: string; method: string; args: unknown[] }> = [];
  const page: unknown[] = [];
  const module = factory({
    api: (name) => `http://art.content.test/page/t/api/frame/${name}`,
    toPage: (message) => page.push(message),
    toOuter: (message) => (outer.push(message as never), true),
    edits,
    doc: () => doc,
  });
  return { module, outer, page, next: () => ++doc };
}

describe('media-shell', () => {
  it('a document’s own limits, asked before its load, are answered after it', () => {
    const t = shell();
    const replies: unknown[] = [];
    t.module.answer({ method: 'limits', id: 'c1' }, {}, (body) => replies.push(body));
    assert.equal(t.outer.at(-1)?.method, 'limits');
    t.module.dropBefore(1);
    t.module.event(t.outer.at(-1)!.id, { t: 'result', value: { image: null } });
    assert.deepEqual(replies, [{ result: { image: null } }]);
  });

  it('the documents before a new one lose their calls: cancelled with the outer Shell, unanswered', async () => {
    const t = shell();
    const replies: unknown[] = [];
    t.module.answer({ method: 'limits', id: 'c1' }, {}, (body) => replies.push(body));
    const askKey = t.outer.at(-1)!.id;
    t.module.answer({ method: 'call', id: 'c2' }, { request: { kind: 'image', prompt: 'x' } }, (body) => replies.push(body));
    await new Promise((done) => setTimeout(done, 0));
    const callKey = t.outer.at(-1)!.id;
    assert.equal(t.outer.at(-1)?.method, 'call');
    t.next();
    t.module.dropBefore(2);
    assert.deepEqual(t.outer.at(-1), { openArtifacts: 'media_call', id: t.outer.at(-1)!.id, method: 'cancel', args: [callKey] });
    t.module.event(askKey, { t: 'result', value: {} });
    t.module.event(callKey, { t: 'error', code: 'cancelled', message: 'x' });
    assert.deepEqual(replies, [], 'nothing reaches the new document');
  });

  it('one who cannot edit is refused before anything is sent', async () => {
    const t = shell(false);
    const replies: unknown[] = [];
    t.module.answer({ method: 'call', id: 'c1' }, { request: { kind: 'image', prompt: 'x' } }, (body) => replies.push(body));
    await new Promise((done) => setTimeout(done, 0));
    assert.deepEqual(replies, [{ error: { code: 'not_granted', message: 'Only people who can edit this artifact can make media for it here.' } }]);
    assert.equal(t.outer.length, 0);
  });
});

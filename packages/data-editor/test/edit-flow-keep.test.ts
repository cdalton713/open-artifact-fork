/**
 * Hand edits that go into the shared draft while the service on this computer is away for a moment (it starts again):
 * they are written once it is back, without the person changing something else for it.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, beforeEach, it } from 'node:test';
import { EMPTY_DASHBOARD_CONTENT, SHARED_DRAFT_ID, draftDocumentPath } from '@openartifactsai/data-core';
import type { DbWrite, JsonRecord } from '@openartifactsai/runtime';

const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

const LIVE = '<main>Live</main>';
const PAGE = draftDocumentPath(SHARED_DRAFT_ID, 'files/index.html');

let edit: typeof import('../src/drafts/edit-flow.ts');
let drafts: typeof import('../src/state/drafts.ts').useDrafts;
let toasts: { title?: string }[];
let stop = (): void => undefined;

/** The draft's store: `down` refuses every call, `lost` takes the next write and loses its answer. */
const docs = new Map<string, JsonRecord>();
let down = false;
let lost = false;
let refused = 0;
const away = (): Error => {
  refused += 1;
  return Object.assign(new Error('The page is being opened again.'), { name: 'ArtifactError', code: 'unavailable' });
};
const db = {
  async get(path: string) {
    if (down) throw away();
    return docs.get(path) ?? null;
  },
  async list() {
    return [];
  },
  async write(writes: DbWrite[]) {
    if (down) throw away();
    for (const write of writes) {
      if (write.op === 'set') docs.set(write.path, write.data);
      else if (write.op === 'delete') docs.delete(write.path);
    }
    if (lost) {
      lost = false;
      throw away();
    }
  },
  onChange: () => () => undefined,
};

/** The page editor's side: its text, changed by `type`. */
let text = LIVE;
let changed = (): void => undefined;
const type = (html: string): void => {
  text = html;
  changed();
};

before(async () => {
  edit = await import('../src/drafts/edit-flow.ts');
  ({ toasts } = await import('./toast-stub.ts'));
  const { provideSession } = await import('../src/services/session.ts');
  const { useDocument } = await import('../src/state/document.ts');
  ({ useDrafts: drafts } = await import('../src/state/drafts.ts'));
  const { startSharedDraft } = await import('../src/drafts/shared-flow.ts');
  provideSession({ db, viewer: { id: 'me', name: 'Me', role: 'editor' }, peerId: 'me', canEdit: true, canRestore: true, canComment: true, canSaveToHost: true } as unknown as Parameters<typeof provideSession>[0]);
  drafts.setState({ heads: [], loaded: true });
  useDocument.setState({ status: 'ready', content: { ...EMPTY_DASHBOARD_CONTENT, files: [{ name: 'index.html', text: LIVE }] }, canWrite: true, documents: new Map([['files/index.html', { text: LIVE }]]) });
  stop = startSharedDraft();
});
after(() => {
  edit.registerPageEditSession(null);
  stop();
});

beforeEach(() => {
  docs.clear();
  drafts.setState({ shared: new Map() });
  toasts.length = 0;
  down = lost = false;
  refused = 0;
  text = LIVE;
  edit.registerPageEditSession({ text: () => text, count: () => (text === LIVE ? 0 : 1), revert: () => undefined, subscribe: (listener) => ((changed = listener), () => undefined) });
  edit.startPageEdit({ editable: () => true });
  assert.equal(edit.useEditFlow.getState().joint, true, 'the edits go into the shared draft');
});

const kept = (): unknown => (docs.get(PAGE) as { text?: unknown } | undefined)?.text;
async function until(check: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('an edit the draft did not take is written again by itself, and said once', async () => {
  down = true;
  type('<main>Mine</main>');
  await until(() => refused >= 2, 'a second try');
  assert.equal(edit.useEditFlow.getState().pending, true, 'it still counts as not saved');
  assert.equal(toasts.length, 1, 'the person is told once');
  down = false;
  await until(() => !edit.useEditFlow.getState().pending, 'the edit to be kept');
  assert.equal(kept(), '<main>Mine</main>');
  assert.equal(toasts.length, 1);
});

it('a write that arrived while its answer was lost is no change of somebody else', async () => {
  lost = true;
  type('<main>Arrived</main>');
  await until(() => !edit.useEditFlow.getState().pending, 'the edit to count as kept');
  assert.equal(kept(), '<main>Arrived</main>');
  type('<main>Further</main>');
  await until(() => kept() === '<main>Further</main>', 'the next edit');
  assert.equal(toasts.length, 1, 'only the failed write was told of');
});

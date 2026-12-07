import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, beforeEach, describe, it } from 'node:test';
import type { AgentRequest, AgentSendResult } from '@openartifactsai/runtime';

// The toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

type Imports = typeof import('../src/app/import-files.ts');
type EmptyPage = typeof import('../src/state/empty-page.ts');
let imports: Imports;
let page: EmptyPage;
let toasts: { title?: string }[];
let provideSession: typeof import('../src/services/session.ts').provideSession;
let useAgentActivity: typeof import('../src/platform/agent-activity.ts').useAgentActivity;

before(async () => {
  imports = await import('../src/app/import-files.ts');
  page = await import('../src/state/empty-page.ts');
  ({ toasts } = await import('./toast-stub.ts'));
  ({ provideSession } = await import('../src/services/session.ts'));
  ({ useAgentActivity } = await import('../src/platform/agent-activity.ts'));
});

interface Host {
  sent: { request: AgentRequest; deliver: string | undefined }[];
  /** Uploads not yet answered, by name: `answer(true)` stores it, `answer(false)` refuses it. */
  pending: Map<string, (ok: boolean) => void>;
}

/** A session whose uploads wait for the test to answer them and whose agent answers `status`. */
function useHost(status: AgentSendResult['status'] = 'queued'): Host {
  const host: Host = { sent: [], pending: new Map() };
  let blobs = 0;
  provideSession({
    db: {},
    viewer: { id: 'me', name: 'Me', role: 'editor' },
    peerId: 'me',
    canEdit: true,
    canAsk: true,
    assets: {
      upload: (_data: Blob, options: { name?: string }) =>
        new Promise((resolve, reject) => {
          host.pending.set(options.name ?? '', (ok) => {
            const id = String(++blobs).padStart(32, '0');
            if (ok) resolve({ id, url: `/_blob/${id}` });
            else reject(new Error('refused'));
          });
        }),
    },
    agent: {
      send: async (request: AgentRequest, options?: { deliver?: string }) => {
        host.sent.push({ request, deliver: options?.deliver });
        return { status };
      },
    },
    mcp: null,
    comments: null,
    room: null,
    downloads: null,
    history: null,
    shell: null,
  } as unknown as Parameters<typeof provideSession>[0]);
  return host;
}

const csv = (name: string) => new File(['month,sales\n2026-01,120\n'], name, { type: 'text/csv' });
const names = () => page.useEmptyPage.getState().files.map((file) => `${file.name}:${file.state}`);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  page.useEmptyPage.setState({ ...page.EMPTY_PAGE_START });
  useAgentActivity.setState({ name: 'Agent', wakesIdle: true });
  toasts.length = 0;
});

describe('the empty page: pick a format, import files, Build', () => {
  it('lists each picked file by name while it is stored, then as stored or not', async () => {
    const host = useHost();
    const done = imports.addFiles([csv('sales.csv'), new File([new Uint8Array([80, 75, 3, 4])], 'Budget.xlsx')]);
    assert.deepEqual(names(), ['sales.csv:storing', 'Budget.xlsx:storing']);
    assert.equal(page.storingFiles(page.useEmptyPage.getState()), true);
    // Build waits for the files: nothing goes out while one is being stored.
    assert.equal(await imports.buildDashboard(), false);
    assert.equal(host.sent.length, 0);
    await settle();
    host.pending.get('sales.csv')!(true);
    host.pending.get('Budget.xlsx')!(false);
    await done;
    assert.deepEqual(names(), ['sales.csv:stored', 'Budget.xlsx:failed']);
    assert.equal(page.useEmptyPage.getState().files[0]!.url, `/_blob/${'1'.padStart(32, '0')}`);
    assert.deepEqual(toasts.map((toast) => toast.title), ['Couldn’t import Budget.xlsx.']);
  });

  it('a file picked again under the same name takes the place of the first; a removed one is not sent', async () => {
    const host = useHost();
    const first = imports.addFiles([csv('a.csv'), csv('b.csv')]);
    await settle();
    for (const answer of host.pending.values()) answer(true);
    await first;
    const again = imports.addFiles([csv('a.csv')]);
    await settle();
    host.pending.get('a.csv')!(true);
    await again;
    assert.deepEqual(names(), ['b.csv:stored', 'a.csv:stored']);
    imports.removeFile(page.useEmptyPage.getState().files[0]!.key);
    assert.deepEqual(names(), ['a.csv:stored']);
  });

  it('refuses a file it cannot read, saying so, and lists nothing', async () => {
    useHost();
    await imports.addFiles([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    assert.deepEqual(names(), []);
    assert.deepEqual(toasts.map((toast) => toast.title), ['notes.txt isn’t CSV, Excel, or JSON.']);
  });

  it('Build sends one request with the format and the stored files, and the page says it waits for an agent', async () => {
    const host = useHost('queued');
    page.pickForm('scroll-story');
    const added = imports.addFiles([csv('sales.csv')]);
    await settle();
    host.pending.get('sales.csv')!(true);
    await added;
    assert.equal(await imports.buildDashboard(), true);
    assert.equal(host.sent.length, 1);
    const { request, deliver } = host.sent[0]!;
    assert.equal(deliver, 'send');
    assert.equal(request.title, 'Import sales.csv');
    assert.match(request.text, /^Build this dashboard as a Scrollyteller from the file I imported: "sales\.csv" at \/_blob\//);
    assert.deepEqual(page.useEmptyPage.getState().sent, { status: 'queued', summary: 'Scrollyteller · sales.csv', agent: 'Agent', wakesIdle: true });
    // The page says it; no toast that goes away.
    assert.deepEqual(toasts, []);
  });

  it('Build with no file sends the format alone; one that reached the agent says so', async () => {
    const host = useHost('delivered');
    useAgentActivity.setState({ name: 'Claude Code' });
    page.pickForm('visual-short');
    assert.equal(await imports.buildDashboard(), true);
    assert.equal(host.sent[0]!.request.title, 'Build a Visual short');
    assert.match(host.sent[0]!.request.text, /ask me where the numbers come from/);
    assert.deepEqual(page.useEmptyPage.getState().sent, { status: 'delivered', summary: 'Visual short', agent: 'Claude Code', wakesIdle: true });
  });

  it('a Build no agent takes says why and keeps the choices', async () => {
    useHost('failed');
    page.pickForm('dashboard');
    assert.equal(await imports.buildDashboard(), false);
    assert.equal(page.useEmptyPage.getState().sent, null);
    assert.equal(page.useEmptyPage.getState().sending, false);
    assert.deepEqual(toasts.map((toast) => toast.title), ['Could not reach the agent']);
  });

  it('sums up the format and the files Build sends', () => {
    assert.equal(imports.buildSummary('scroll-story', []), 'Scrollyteller');
    assert.equal(
      imports.buildSummary('poster', [
        { name: 'a.csv', url: '/_blob/1', kind: 'csv' },
        { name: 'b.xlsx', url: '/_blob/2', kind: 'workbook' },
      ]),
      'Dashboard · a.csv, b.xlsx',
    );
  });
});

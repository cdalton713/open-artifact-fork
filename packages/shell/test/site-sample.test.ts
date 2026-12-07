/**
 * A page's `sample` on a site, handed by its inner shell to this Shell (`sample_call` → `sample_ev`,
 * `shell/site-sample.ts`), and an editor's through the cloud broker (`cloud-provider.ts`): with no site it answers
 * `capability_disabled`; on one, the call runs in this browser with the viewer's key against a fake model, the
 * consent ask going out as on a computer, its events and end coming back by the caller's id.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startFakeModel, type FakeModelServer } from '@openartifactsai/model-gateway/testing';
import type { ShellToPage } from '@openartifactsai/protocol';
import type { CapabilityProvider } from '@openartifactsai/runtime';
import { models, onSiteModelEvent, setSiteModels, siteModelsLoaded } from '../src/lib/models-backend.ts';
import { cloudProvider } from '../src/shell/cloud-provider.ts';
import { editorSample, onSampleCall } from '../src/shell/site-sample.ts';
import { useShell } from '../src/shell/store.ts';

type Ev = { openArtifacts: 'sample_ev'; id: string; ev: { t: string; [k: string]: unknown } };

/** Collects what a call posts back until its end (`done`, `error` or `result`). */
function collect(): { post: (message: ShellToPage) => void; end: Promise<Ev[]> } {
  const seen: Ev[] = [];
  let done!: (events: Ev[]) => void;
  const end = new Promise<Ev[]>((resolve) => (done = resolve));
  return {
    post: (message) => {
      const ev = message as unknown as Ev;
      seen.push(ev);
      if (['done', 'error', 'result'].includes(ev.ev.t)) done(seen);
    },
    end,
  };
}

describe('sample handed to the Shell on a site', () => {
  let fake: FakeModelServer;
  before(async () => {
    fake = await startFakeModel();
    useShell.setState({ boot: { id: 'art_handoff0001', type: 'page', title: 'Ask' } as never });
  });
  after(async () => {
    setSiteModels(null);
    useShell.setState(useShell.getInitialState(), true);
    await fake.close();
  });

  it('answers capability_disabled where no site answers sample', async () => {
    setSiteModels(null);
    const { post, end } = collect();
    onSampleCall({ id: 'c0', method: 'sample', args: ['hi', 'default', {}] }, post);
    const [last] = await end;
    assert.equal(last!.id, 'c0');
    assert.equal(last!.ev.t, 'error');
    assert.equal(last!.ev.code, 'capability_disabled');
    assert.equal(editorSample(), null);
  });

  it('runs a call in this browser: state, the ask, the streamed answer, by the caller\'s id', async () => {
    setSiteModels({ account: 'usr_ada', config: { mode: 'viewer-key' }, origin: 'http://localhost:4900' });
    assert.equal(siteModelsLoaded(), false, 'nothing loaded before a model is asked for');
    await models.modelsSet({ name: 'fake', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: 'sk-test-viewer', models: { default: 'fake-1' } }, makeDefault: true });
    assert.equal(siteModelsLoaded(), true);

    const state = collect();
    onSampleCall({ id: 's1', method: 'state', args: [] }, state.post);
    assert.deepEqual((await state.end).at(-1)!.ev, { t: 'result', value: 'none' });

    const stop = onSiteModelEvent((event) => {
      if (event.type === 'grant/ask') setTimeout(() => void models.grantsAnswer({ ask: event.ask, allow: true, provider: 'fake', scope: 'artifact' }), 5);
    });
    fake.script({ text: ['Hi ', 'from the fake'] });
    const call = collect();
    onSampleCall({ id: 'c1', method: 'sample', args: ['Say hi', 'default', {}] }, call.post);
    const events = await call.end;
    stop();
    assert.ok(events.every((e) => e.openArtifacts === 'sample_ev' && e.id === 'c1'));
    assert.ok(events.some((e) => e.ev.t === 'delta'));
    assert.equal(events.at(-1)!.ev.t, 'done', JSON.stringify(events.at(-1)));
    assert.equal(events.at(-1)!.ev.text, 'Hi from the fake');
    assert.equal(fake.requests.at(-1)!.headers.authorization, 'Bearer sk-test-viewer');

    const limits = collect();
    onSampleCall({ id: 'l1', method: 'limits', args: [] }, limits.post);
    assert.equal((await limits.end).at(-1)!.ev.t, 'result');

    const unknown = collect();
    onSampleCall({ id: 'u1', method: 'nope', args: [] }, unknown.post);
    assert.equal((await unknown.end).at(-1)!.ev.code, 'capability_removed');
  });

  it("gives an editor the same sample through the cloud broker", async () => {
    const sample = editorSample();
    assert.ok(sample, 'an editor gets sample on a site');
    const inner: CapabilityProvider = { get: () => null };
    const provider = cloudProvider(inner, { mayExport: () => true, sample: editorSample });
    assert.ok(await provider.get('sample'));
    fake.script({ text: 'From the editor' });
    const answer = await sample!('Suggest a tool');
    assert.equal(answer.text, 'From the editor');
    // Without a site, the cloud broker gives none.
    assert.equal(await cloudProvider(inner, { mayExport: () => true, sample: () => null }).get('sample'), null);
  });
});

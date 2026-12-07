/**
 * A Shell with no daemon behind it (a type server's own Shell: `boot.typeServer`, the CLI and LAN visits): it asks
 * none of the models, grants, usage or connector routes and opens no event stream for them, and its menus offer
 * none of their panels. The same predicate answers for the daemon's Shell and for a site.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { daemonServed, modelsServed } from '../src/lib/models-backend.ts';
import { connectorsServed } from '../src/shell/mcp-connectors.ts';
import { loadUsage, loadUsageModels, loadUsagePanel } from '../src/shell/usage-actions.ts';
import { onSamplePermission } from '../src/shell/sample-permission.ts';
import { useShell } from '../src/shell/store.ts';

const requested: string[] = [];
const original: Record<string, unknown> = {};

before(() => {
  const g = globalThis as Record<string, unknown>;
  for (const name of ['fetch', 'EventSource']) original[name] = g[name];
  g.fetch = async (url: string) => {
    requested.push(String(url));
    return new Response('{"error":{"code":"not_found","message":"no"}}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  g.EventSource = class {
    constructor(url: string) {
      requested.push(`events ${url}`);
    }
    addEventListener() {}
    close() {}
  };
});

after(() => {
  const g = globalThis as Record<string, unknown>;
  for (const name of ['fetch', 'EventSource']) g[name] = original[name];
});

describe('a Shell with no daemon behind it', () => {
  const standalone = { id: 'art_1', title: 'Deck', type: 'slides', typeTitle: 'Slides', typeServer: { role: 'owner' } } as ShellBoot;

  it('serves no models and no connectors; the daemon’s Shell serves both, a site its own models only', () => {
    assert.equal(modelsServed(standalone, null), false);
    assert.equal(daemonServed(standalone, null), false);
    assert.equal(connectorsServed(standalone, null), false);
    assert.equal(connectorsServed({ typeServer: { role: 'editor' } }, null), false, 'a LAN guest');
    assert.equal(modelsServed({}, null), true);
    assert.equal(connectorsServed({}, null), true);
    assert.equal(modelsServed({ cloud: {} }, null), false, 'a site with sample off');
    assert.equal(modelsServed({ cloud: {} }, { account: 'a' }), true, 'a site whose viewer key answers');
    assert.equal(connectorsServed({ cloud: {} }, { account: 'a' }), false);
    assert.equal(modelsServed(null, null), false);
  });

  it('requests nothing for the AI mark, its panel or a page’s sample_permission', async () => {
    requested.length = 0;
    useShell.getState().setBoot(standalone);
    await loadUsage();
    await loadUsageModels();
    assert.equal(await loadUsagePanel(), '');
    const replies: unknown[] = [];
    await onSamplePermission('request', 'req_1', (state) => replies.push(state));
    assert.deepEqual(replies, [null], 'the page hears no answer to give: no model service here');
    assert.deepEqual(requested, []);
  });

  it('the daemon’s own Shell does ask (the same calls reach its routes)', async () => {
    requested.length = 0;
    useShell.getState().setBoot({ ...standalone, typeServer: undefined } as ShellBoot);
    await loadUsage();
    assert.ok(requested.some((url) => url.includes('open-artifacts.usage.summary')), requested.join(', '));
  });
});

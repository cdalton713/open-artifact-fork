/**
 * A page's `sample` calls on a site, which its inner shell hands this Shell (`sample_call`) because only this window
 * holds the viewer's key: run by this browser's gateway (`lib/browser-models.ts`), answered event by event
 * (`sample_ev`). The page sees what it sees on a computer: the same consent dialog, events, limits and errors. An
 * editor's `sample` (Sheets suggesting a tool) runs on the same gateway through the broker ({@link editorSample}).
 */

import type { SampleStreamEvent, ShellToPage } from '@openartifactsai/protocol';
import { createSampleFunction, withTransport, type SampleCapability, type SampleTransport } from '@openartifactsai/runtime';
import { ownsOnSite } from '../lib/cloud.ts';
import { siteModels, siteTransport } from '../lib/models-backend.ts';
import { useShell } from './store.ts';

type SampleCallMessage = { id: unknown; method: unknown; args?: unknown; images?: unknown };
type Post = (message: ShellToPage) => void;

/** One transport per artifact and whether its page declared images. */
const transports = new Map<string, SampleTransport>();
/** The calls running, by the inner shell's id: where their events go. */
const running = new Map<string, Post>();

function transportFor(artifact: { id: string; type: string; title: string }, images: boolean): SampleTransport {
  const key = `${artifact.id}\n${images ? 1 : 0}`;
  let transport = transports.get(key);
  if (!transport) {
    const owned = ownsOnSite(useShell.getState().boot);
    transport = siteTransport({ id: artifact.id, typeId: artifact.type, title: artifact.title, imagesDeclared: images, owned });
    transport.onEvent(({ call, event }) => running.get(call)?.({ openArtifacts: 'sample_ev', id: call, ev: event }));
    transports.set(key, transport);
  }
  return transport;
}

/** One `sample_call` from the page's inner shell. */
export function onSampleCall(message: SampleCallMessage, post: Post): void {
  const id = typeof message.id === 'string' && message.id.length <= 200 ? message.id : '';
  if (!id) return;
  const boot = useShell.getState().boot;
  const args = Array.isArray(message.args) ? message.args : [];
  const end = (ev: SampleStreamEvent | { t: 'result'; value: unknown }): void => post({ openArtifacts: 'sample_ev', id, ev });
  if (!boot || !siteModels()) {
    if (message.method === 'cancel') return;
    return end({ t: 'error', code: 'capability_disabled', message: 'sample is not available on this site.' });
  }
  const transport = transportFor({ id: boot.id, type: boot.type, title: boot.title }, message.images === true);
  switch (message.method) {
    case 'sample': {
      if (running.has(id)) return;
      running.set(id, post);
      const [input, modelTier, options] = args;
      void transport
        .start(id, input as never, (typeof modelTier === 'string' ? modelTier : 'default') as never, (options && typeof options === 'object' ? options : {}) as never)
        .then((last) => {
          running.delete(id);
          end(last);
        });
      return;
    }
    case 'toolResults':
      void transport.toolResults(String(args[0] ?? ''), Array.isArray(args[1]) ? args[1] : []).then((value) => end({ t: 'result', value }));
      return;
    case 'cancel':
      void transport.cancel(String(args[0] ?? ''));
      return;
    case 'state':
      void transport.readState().then((value) => end({ t: 'result', value }));
      return;
    case 'limits':
      void transport.readLimits().then((value) => {
        if (value && typeof value === 'object' && 'error' in value) end({ t: 'error', ...value.error });
        else end({ t: 'result', value });
      });
      return;
    default:
      end({ t: 'error', code: 'capability_removed', message: `sample.${String(message.method)} is not served here.` });
  }
}

/** An editor's `sample` with the viewer's key: the broker calls its transport methods (`cloud-provider.ts`). */
export function editorSample(): SampleCapability | null {
  const boot = useShell.getState().boot;
  if (!boot || !siteModels()) return null;
  const transport = transportFor({ id: boot.id, type: boot.type, title: boot.title }, false);
  return withTransport(createSampleFunction(transport), transport);
}

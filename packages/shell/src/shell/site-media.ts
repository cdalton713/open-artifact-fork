/**
 * `media` on a site (`cloud.media`), made in this window by the browser's gateway (`lib/browser-media.ts`): with the
 * viewer's own key, which only this window holds, or by the site's own source. The files come back here as bytes and
 * are stored as the artifact's uploads by the server that holds it, for a viewer who may edit it:
 *
 * - a page's calls come from its inner shell (`media_call`): this window answers `made` with the files, the inner
 *   shell stores them through its frame and answers the page, then says how it went (`stored`), which ends the call
 *   here (its usage recorded);
 * - an editor's calls come through the broker ({@link editorMedia}): this window stores the files on the type server
 *   (`_api/assets`), keeps their provenance (`_api/media/keep`) and answers the editor.
 *
 * Either way the page or editor sees what it sees on a computer: the same consent dialog, limits, answers and errors.
 */

import {
  API,
  createMediaCapability,
  mediaError,
  withMediaTransport,
  type MediaCapability,
  type MediaEndEvent,
  type MediaProgress,
  type MediaTransport,
} from '@openartifactsai/runtime';
import type { MediaRequest, MediaResult, ShellToPage, SiteMediaEvent, SiteMediaInput } from '@openartifactsai/protocol';
import { MEDIA_BLOB_REF, siteMediaResult } from '@openartifactsai/protocol';
import { mayEdit, roleOf } from '../lib/cloud.ts';
import { browserMedia, siteMedia } from '../lib/media-backend.ts';
import type { BrowserMediaFailure, MediaArtifact } from '../lib/browser-media.ts';
import { useShell } from './store.ts';

type MediaCallMessage = { id: unknown; method: unknown; args?: unknown };
type Post = (message: ShellToPage) => void;

/** The artifact this Shell shows, as a media call is about it. */
function artifactHere(): MediaArtifact | null {
  const boot = useShell.getState().boot;
  if (!boot) return null;
  return { id: boot.id, title: boot.title, edits: mayEdit(roleOf(boot)) };
}

const failureOf = (error: unknown): { code: string; message: string; fix?: string } => {
  const e = error as Partial<BrowserMediaFailure> | null;
  return {
    code: typeof e?.code === 'string' ? e.code : 'upstream_error',
    message: error instanceof Error ? error.message : String(error),
    ...(typeof e?.fix === 'string' && e.fix ? { fix: e.fix } : {}),
  };
};

/** A page's calls running here, by the inner shell's id. */
const pageCalls = new Map<string, { abort: AbortController; stored?: (answer: { result?: unknown; error?: unknown }) => void }>();

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The uploads the inner shell read for the call, as they came (`SiteMediaInput`s). */
function inputsOf(value: unknown): SiteMediaInput[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((each): each is SiteMediaInput => isRecord(each) && typeof each.name === 'string' && typeof each.mime === 'string' && each.bytes instanceof Uint8Array)
    .slice(0, 20)
    .map((each) => ({ name: each.name.slice(0, 40), mime: each.mime.slice(0, 120), bytes: each.bytes }));
}

/** One `media_call` from a page's inner shell. */
export function onMediaCall(message: MediaCallMessage, post: Post): void {
  const id = typeof message.id === 'string' && message.id.length <= 200 ? message.id : '';
  if (!id) return;
  const args = Array.isArray(message.args) ? message.args : [];
  const send = (ev: SiteMediaEvent): void => post({ openArtifacts: 'media_ev', id, ev });
  const artifact = artifactHere();
  if (message.method === 'stored') {
    // `id` is the call's: the inner shell stored what it made and answered the page.
    const answer = isRecord(args[0]) ? args[0] : {};
    pageCalls.get(id)?.stored?.(answer);
    return;
  }
  if (message.method === 'cancel') {
    pageCalls.get(String(args[0] ?? ''))?.abort.abort();
    return;
  }
  if (!artifact || !siteMedia()) return send({ t: 'error', code: 'capability_disabled', message: 'media is not available on this site.' });
  if (message.method === 'limits') {
    void browserMedia()
      .then((media) => media.offers(artifact))
      .then(
        (value) => send({ t: 'result', value }),
        (error) => send({ t: 'error', ...failureOf(error) }),
      );
    return;
  }
  if (message.method !== 'call') return send({ t: 'error', code: 'capability_removed', message: `media.${String(message.method)} is not served here.` });
  if (pageCalls.has(id)) return;
  const abort = new AbortController();
  const entry: { abort: AbortController; stored?: (answer: { result?: unknown; error?: unknown }) => void } = { abort };
  pageCalls.set(id, entry);
  const request = args[0] as MediaRequest;
  const inputs = inputsOf(args[1]);
  void browserMedia()
    .then((media) =>
      media.run(
        {
          artifact,
          request,
          inputs: async () => inputs,
          signal: abort.signal,
          onEvent: (event) => send(event.t === 'wait' ? { t: 'wait', for: 'consent' } as SiteMediaEvent : event),
        },
        // The inner shell stores the files and answers the page; the call ends here when it says so.
        (made, by) =>
          new Promise<MediaResult>((resolve, reject) => {
            const stop = (): void => reject(Object.assign(new Error('The call was cancelled.'), { code: 'cancelled' }));
            abort.signal.addEventListener('abort', stop, { once: true });
            entry.stored = (answer) => {
              abort.signal.removeEventListener('abort', stop);
              if (isRecord(answer.error)) reject(Object.assign(new Error(String(answer.error.message ?? 'The files could not be stored.')), { code: String(answer.error.code ?? 'upstream_error') }));
              else resolve(answer.result as MediaResult);
            };
            send({ t: 'made', made, by });
          }),
      ),
    )
    .then(
      () => undefined,
      // The inner shell already answered the page when storing failed: one more error line changes nothing there.
      (error) => send({ t: 'error', ...failureOf(error) }),
    )
    .finally(() => pageCalls.delete(id));
}

/** Answers of the type server's routes: `{error}` or the value. */
async function typeServerJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw mediaError('upstream_error', `The artifact's server could not be reached (${error instanceof Error ? error.message : String(error)}).`);
  }
  const body = (await response.json().catch(() => null)) as (Record<string, unknown> & { code?: unknown; message?: unknown; error?: { code?: unknown; message?: unknown } }) | null;
  if (!response.ok || body?.error) {
    const code = typeof body?.code === 'string' ? body.code : typeof body?.error?.code === 'string' ? body.error.code : response.status === 403 ? 'not_granted' : 'upstream_error';
    const message = typeof body?.message === 'string' ? body.message : typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${response.status}`;
    throw mediaError(code === 'not_writer' ? 'not_granted' : code, message);
  }
  return body as T;
}

/**
 * The editor's `media` on a site, for the artifact at `base` (its type server): made here, stored there. Null where
 * the site makes no media.
 */
export function editorMedia(base: string): MediaCapability | null {
  if (!siteMedia()) return null;
  const at = (path: string, query?: Record<string, string>): string => {
    const target = new URL(path, new URL(base, location.href));
    for (const [key, value] of Object.entries(query ?? {})) target.searchParams.set(key, value);
    return target.href;
  };
  const listeners = new Set<(message: { call: string; progress: MediaProgress }) => void>();
  const calls = new Map<string, AbortController>();
  const transport: MediaTransport = {
    async start(call, request): Promise<MediaEndEvent> {
      const artifact = artifactHere();
      if (!artifact) return { t: 'error', code: 'capability_disabled', message: 'media is not available here.' };
      const abort = new AbortController();
      calls.set(call, abort);
      try {
        const media = await browserMedia();
        const result = await media.run(
          {
            artifact,
            request,
            signal: abort.signal,
            inputs: () =>
              media.readInputs(request, async (ref) => {
                const id = MEDIA_BLOB_REF.exec(ref)?.[1];
                if (!id) throw new Error('not an upload of this artifact');
                const response = await fetch(at(API.mediaInput, { ref }));
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return { bytes: new Uint8Array(await response.arrayBuffer()), mime: (response.headers.get('content-type') ?? '').split(';')[0]!.trim() };
              }),
            onEvent: (event) => {
              if (event.t !== 'progress') return;
              const { t: _t, ...progress } = event;
              for (const listener of [...listeners]) listener({ call, progress });
            },
          },
          async (made, by, inputs) => {
            const audio = inputs.find((input) => input.name === 'audio');
            const answer = await siteMediaResult({
              request,
              made,
              by,
              caller: 'editor',
              at: new Date().toISOString(),
              ...(audio ? { audio } : {}),
              store: async (file) => {
                const stored = await typeServerJson<{ url?: unknown }>(at(API.assets, { name: file.name }), {
                  method: 'POST',
                  headers: { 'content-type': file.mime },
                  body: file.bytes as BodyInit,
                });
                if (typeof stored.url !== 'string') throw mediaError('upstream_error', 'The artifact did not keep the file.');
                return stored.url;
              },
            });
            if (answer.provenance.length) {
              await typeServerJson(at(API.mediaKeep), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ records: answer.provenance }) });
            }
            return answer.result;
          },
        );
        return { t: 'done', result };
      } catch (error) {
        return { t: 'error', ...failureOf(error) };
      } finally {
        calls.delete(call);
      }
    },
    async cancel(call) {
      calls.get(call)?.abort();
    },
    async readLimits() {
      const artifact = artifactHere();
      if (!artifact) return { error: { code: 'capability_disabled', message: 'media is not available here.' } };
      try {
        return await (await browserMedia()).offers(artifact);
      } catch (error) {
        const { code, message } = failureOf(error);
        return { error: { code, message } };
      }
    },
    async readProvenance(ref) {
      try {
        return await typeServerJson(at(API.mediaProvenance, { ref }));
      } catch (error) {
        const { code, message } = failureOf(error);
        return { error: { code, message } };
      }
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return withMediaTransport(createMediaCapability(transport), transport);
}

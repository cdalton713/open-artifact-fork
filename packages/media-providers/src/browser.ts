/**
 * The providers in a web page: what a site's Shell runs to make media with the viewer's own key, from the viewer's
 * browser. The same code as the command (`run.ts`), its files kept in memory (`browser/memfs.ts`); built on its own
 * for the browser by `browser-build.mjs`, with no Node module in it. The key goes to the vendor's address and nowhere
 * else, and is taken out of everything this answers.
 *
 * What a page cannot do is said, not worked around: a provider that needs a program on a computer, or a connection a
 * page cannot open with a key, answers {@link browserProblem}, and the Shell shows that kind as unavailable on sites.
 * Video is never made here (`SITE_MEDIA_VIDEO_REASON`): a clip takes minutes, and a tab closed meanwhile loses it.
 */

import {
  MEDIA_COMMAND,
  MEDIA_KEY_ENV,
  SITE_MEDIA_VIDEO_REASON,
  mediaTypeOf,
  type MediaKind,
  type MediaMade,
  type MediaMadeFile,
  type MediaRequest,
  type MediaSourceDescription,
  type MediaSourceSettings,
  type SiteMediaInput,
} from '@openartifactsai/protocol';
import { dropFiles, putFile, takeFiles } from './browser/memfs.ts';
import { MediaFailure } from './failure.ts';
import { providerNamed } from './providers/index.ts';
import { describeSource, runRequest } from './run.ts';

export { MEDIA_PROVIDERS, providerCatalog } from './providers/index.ts';
export { MediaFailure, scrubKey } from './failure.ts';

/** Why a source with these settings cannot make `kind` from a web page, or null when it can. */
export function browserProblem(config: MediaSourceSettings, kind: MediaKind): string | null {
  if (kind === 'video') return SITE_MEDIA_VIDEO_REASON;
  const provider = providerNamed(config?.provider);
  if (!provider) return `${typeof config?.provider === 'string' ? config.provider : 'This source'} is not a provider a web page can call.`;
  const caps = provider.caps(config);
  if (!caps.kinds.includes(kind) || typeof (provider as unknown as Record<string, unknown>)[kind] !== 'function') return `${caps.label} does not make ${kind}.`;
  return provider.browser?.(config, kind) ?? null;
}

/** What a source can do, as the command's `describe` says (asking the vendor only for what it alone knows). */
export async function describeInBrowser(config: MediaSourceSettings, key?: string): Promise<MediaSourceDescription> {
  return describeSource(config, key ? { [MEDIA_KEY_ENV]: key } : {});
}

/** One call made in the page. */
export interface BrowserMediaCall {
  /** The source's settings (`provider`, `baseUrl`, each kind's own), without the key. */
  config: MediaSourceSettings;
  key?: string;
  /** The request, its uploads named as {@link inputs} name them (`namedMediaRequest`). */
  request: MediaRequest;
  /** The request's group for this source. */
  options?: Record<string, unknown>;
  inputs?: SiteMediaInput[];
  onProgress?(progress: { done: number; total?: number; note?: string }): void;
  /** Stops waiting for it: rejects `cancelled` (what the vendor was already asked, it still answers). */
  signal?: AbortSignal;
}

let calls = 0;

/**
 * Makes what `call` asks for, from this page: rejects with a {@link MediaFailure} (`code`, `message`, the key taken
 * out). What it made comes back as bytes, each with its type.
 */
export async function makeInBrowser(call: BrowserMediaCall): Promise<MediaMade> {
  const problem = browserProblem(call.config, call.request.kind);
  if (problem) throw new MediaFailure('unsupported', problem);
  const id = `${Date.now().toString(36)}-${++calls}`;
  const inDir = `/in/${id}`;
  const outDir = `/out/${id}`;
  const inputs = (call.inputs ?? []).map((input) => {
    const path = `${inDir}/${input.name}`;
    putFile(path, input.bytes);
    return { name: input.name, path, mime: input.mime };
  });
  // Stopping the call stops the provider too: a clip not yet asked for is not asked for.
  const stop = new AbortController();
  call.signal?.addEventListener('abort', () => stop.abort(), { once: true });
  if (call.signal?.aborted) stop.abort();
  const run = runRequest(
    { v: MEDIA_COMMAND.version, kind: call.request.kind, request: call.request, options: call.options ?? {}, inputs, outDir, config: call.config },
    call.key ? { [MEDIA_KEY_ENV]: call.key } : {},
    (line) => {
      if ('progress' in line) call.onProgress?.(line.progress);
    },
    undefined,
    stop.signal,
  );
  const stopped = new Promise<never>((_, reject) => {
    const stop = (): void => reject(new MediaFailure('cancelled', 'The call was cancelled.'));
    if (call.signal?.aborted) stop();
    call.signal?.addEventListener('abort', stop, { once: true });
  });
  try {
    const line = await Promise.race([run, stopped]);
    if ('error' in line) throw new MediaFailure(line.error.code as MediaFailure['code'], line.error.message);
    if (!('result' in line)) throw new MediaFailure('upstream_error', 'The media source answered nothing.');
    const written = takeFiles(outDir);
    const { files: listed, ...rest } = line.result;
    const files: MediaMadeFile[] = [];
    for (const file of listed ?? []) {
      const path = file.path.startsWith('/') ? file.path : `${outDir}/${file.path}`;
      const bytes = written.get(path);
      if (!bytes) throw new MediaFailure('upstream_error', 'The media source answered a file it did not write.');
      const { path: _path, ...about } = file;
      files.push({ ...about, mime: file.mime || mediaTypeOf(path), bytes });
    }
    return { ...rest, files };
  } finally {
    dropFiles(inDir);
    // A call stopped while it ran still writes when it ends.
    void run.finally(() => dropFiles(outDir));
  }
}

import { sharedCopy } from '../footage/files.ts';
import { uiText } from '../i18n/labels.ts';
import { mutedMedia, type Film } from '@openartifactsai/motion-core';
import { BYTES_PER_MEBIBYTE, STANDALONE_MAX_BYTES, SourceExportError, pictureOnly } from '@openartifactsai/motion-export';
import { assetUrl } from '../host/assets.ts';

const mediaBudget = Math.floor((STANDALONE_MAX_BYTES * 3) / 4);
const over = (): never => {
  const mb = Math.floor(mediaBudget / BYTES_PER_MEBIBYTE);
  throw new SourceExportError(uiText('The video\u2019s pictures and clips are too big to download with its code: {0} MB at most.', mb), 'too_large');
};

/** Stop a streaming read at the limit, even if its response had no content length. */
async function boundedBytes(url: string, limit: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (url.startsWith('data:') && url.length > (limit * 4) / 3 + 4096) over();
  const response = await fetch(url, { credentials: 'same-origin', signal: signal ?? null });
  if (!response.ok || !response.body) throw new Error(uiText('Missing file'));
  const reader = response.body.getReader();
  try {
    const size = Number(response.headers.get('Content-Length'));
    if (size > limit) over();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let length = 0;
    while (true) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) over();
      parts.push(part.value.slice());
    }
    if (!length) throw new Error(uiText('Empty file'));
    return await new Blob(parts).arrayBuffer();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Use one sanitized copy for both the standalone player and the separate source files. */
export async function portableAssets(film: Film, signal?: AbortSignal): Promise<Map<string, ArrayBuffer>> {
  signal?.throwIfAborted();
  const read = new AbortController();
  const cancel = (): void => read.abort(signal?.reason);
  const timer = setTimeout(() => read.abort(), 120_000);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await collectAssets(film, read.signal, signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function collectAssets(film: Film, control: AbortSignal, signal?: AbortSignal): Promise<Map<string, ArrayBuffer>> {
  const silent = mutedMedia(film);
  const bytes = new Map<string, ArrayBuffer>();
  let available = mediaBudget;
  for (const asset of film.assets) {
    const { name, mime, ref } = asset;
    const copy = sharedCopy(asset);
    if (ref.startsWith('local:') && !copy)
      throw new SourceExportError(
        uiText('\u201c{0}\u201d is on this device only. Make a video copy for sharing or export an MP4 instead.', name),
        'unreadable',
      );
    const url = assetUrl(copy?.ref ?? ref);
    let stripping = false;
    try {
      if (!url) throw new Error(uiText('Missing file'));
      const data = await boundedBytes(url, available, control);
      stripping = mime.startsWith('video/') && silent.has(name);
      const ready = stripping ? await pictureOnly(new Blob([data], { type: mime }), control) : data;
      available -= ready.byteLength;
      if (available < 0) over();
      bytes.set(copy?.ref ?? ref, ready);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SourceExportError) throw error;
      if (control.aborted) throw new SourceExportError(uiText('The video\u2019s clips took too long to read. Try again in a moment.'), 'unreadable');
      throw new SourceExportError(
        stripping
          ? uiText('The clip {0} is muted, and its sound couldn\u2019t be taken out, so the video\u2019s code couldn\u2019t be put together.', name)
          : uiText('The clip {0} couldn\u2019t be read, so the video\u2019s code couldn\u2019t be put together.', name),
        'unreadable',
      );
    }
  }
  return bytes;
}

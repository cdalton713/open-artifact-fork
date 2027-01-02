/**
 * What every music and sound-effect provider shares: one request a clip (`music-<n>.mp3`, `sfx-<n>.mp3`), a clip that
 * fails set aside while the rest go on, a refused key ending the run, a progress line after each clip and every
 * heartbeat while one is made.
 */

import type { MediaCommandFile, MediaCommandResult } from '@openartifactsai/protocol';
import { cancelledFailure, MediaFailure, toMediaFailure } from './failure.ts';
import { extensionOf, writeOut } from './files.ts';
import { stopped } from './http.ts';
import type { RunContext } from './providers/types.ts';
import { secondsSince, withHeartbeat } from './wait.ts';

/** One clip as a provider made it. */
export interface MadeClip {
  bytes: Uint8Array;
  mime: string;
}

/**
 * Makes `count` clips of `kind` with `make`, one after another. Resolves with the result (the clips that failed in
 * `failed`); rejects with the first clip's failure when none was made, and with `cancelled` as soon as the run is
 * stopped.
 */
export async function runClips(kind: 'music' | 'sfx', count: number, model: string, make: (n: number) => Promise<MadeClip>, ctx: RunContext): Promise<MediaCommandResult> {
  const files: MediaCommandFile[] = [];
  const failed: NonNullable<MediaCommandResult['failed']> = [];
  const start = Date.now();
  let first: MediaFailure | null = null;
  for (let n = 1; n <= count; n++) {
    try {
      if (ctx.signal.aborted) throw cancelledFailure(ctx.label);
      const note = (): string => `${kind === 'music' ? 'music' : 'sound'} ${n} of ${count}: waiting for ${ctx.label} (${secondsSince(start)} s)`;
      const clip = await withHeartbeat(ctx, () => ({ done: n - 1, total: count, note: note() }), () => make(n));
      if (!clip.bytes.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no audio.`);
      const path = await writeOut(ctx.outDir, `${kind}-${n}.${extensionOf(clip.mime, 'mp3')}`, clip.bytes);
      files.push({ path, mime: clip.mime, n });
    } catch (error) {
      if (stopped(ctx.signal)) throw cancelledFailure(ctx.label);
      const failure = toMediaFailure(error, ctx.label);
      if (failure.code === 'cancelled') throw failure;
      first ??= failure;
      failed.push({ n, code: failure.code, message: failure.message });
      ctx.log(`${kind} ${n}: ${failure.code}: ${failure.message}`);
      if (failure.stopsAll) {
        for (let rest = n + 1; rest <= count; rest++) failed.push({ n: rest, code: failure.code, message: `not tried: ${kind} ${n} failed with ${failure.code}.` });
        ctx.progress({ done: n, total: count });
        break;
      }
    }
    ctx.progress({ done: n, total: count });
  }
  if (!files.length && first) throw first;
  return { files, model, ...(failed.length ? { failed } : {}) };
}

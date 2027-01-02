/**
 * What every speech provider shares: one file a line (`line-<n>.wav`), a line that fails set aside while the rest go
 * on, a refused key ending the run (the same key fails every line), a progress line after each.
 */

import type { MediaCommandFile, MediaCommandResult, SpeechRequest } from '@openartifactsai/protocol';
import { MediaFailure, toMediaFailure } from './failure.ts';
import { writeOut } from './files.ts';
import type { RunContext, SpeechPlan } from './providers/types.ts';

const MIME = { wav: 'audio/wav', mp3: 'audio/mpeg' } as const;

/**
 * Says every line of `request` with `plan`. Resolves with the result (the lines that failed in `failed`); rejects with
 * the first line's failure when no line was recorded at all.
 */
export async function runSpeech(request: SpeechRequest, plan: SpeechPlan, ctx: RunContext): Promise<MediaCommandResult> {
  const total = request.lines.length;
  const wantWords = request.timestamps === 'require' || request.timestamps === 'prefer';
  const files: MediaCommandFile[] = [];
  const failed: NonNullable<MediaCommandResult['failed']> = [];
  let first: MediaFailure | null = null;
  try {
    for (const [i, line] of request.lines.entries()) {
      const n = i + 1;
      try {
        const spoken = await plan.say(line.say ?? line.text, n);
        const path = await writeOut(ctx.outDir, `line-${n}.${spoken.format}`, spoken.bytes);
        files.push({ path, mime: MIME[spoken.format], n, ...(wantWords && spoken.words?.length ? { words: spoken.words } : {}) });
      } catch (error) {
        const failure = toMediaFailure(error, ctx.label);
        first ??= failure;
        failed.push({ n, code: failure.code, message: failure.message });
        ctx.log(`line ${n}: ${failure.code}: ${failure.message}`);
        if (failure.stopsAll) {
          for (let rest = n + 1; rest <= total; rest++) failed.push({ n: rest, code: failure.code, message: `not tried: line ${n} failed with ${failure.code}.` });
          ctx.progress({ done: n, total });
          break;
        }
      }
      ctx.progress({ done: n, total });
    }
  } finally {
    plan.close?.();
  }
  if (!files.length && first) throw first;
  return { files, model: plan.model, voice: plan.voice, ...(failed.length ? { failed } : {}) };
}

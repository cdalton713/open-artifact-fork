/** The video worker: reads or converts the file it is sent, then answers once. */

import { convertVideoPart, readVideoFile } from './part.ts';
import type { VideoJob, VideoJobAnswer } from './jobs.ts';
import { recordingWave } from './voice-media.ts';
import { VideoPartError } from './problem.ts';
import { seekableMovie } from './fragment-reader.ts';

/** The two parts of a dedicated worker's scope this file uses (the page's types see `self` as a window). */
interface VideoWorkerScope {
  onmessage: ((event: MessageEvent<VideoJob>) => void) | null;
  postMessage(message: VideoJobAnswer, options?: { transfer?: Transferable[] }): void;
}

const scope: VideoWorkerScope = self;

const answer = (message: VideoJobAnswer, transfer: Transferable[] = []): void => scope.postMessage(message, { transfer });

async function run(job: VideoJob): Promise<void> {
  try {
    const started = performance.now();
    let next = started;
    const preparing = (): void => {
      const now = performance.now();
      if (now >= next && now - started < 60_000) {
        answer({ kind: 'progress', value: 0 });
        next = now + 1000;
      }
    };
    const file = await seekableMovie(job.file, preparing);
    if (job.job === 'read') {
      answer({ kind: 'read', facts: await readVideoFile(file, job.longest === true) });
      return;
    }
    if (job.job === 'voice') {
      const wave = await recordingWave(file, job.start, job.end, (value) => answer({ kind: 'progress', value }));
      answer({ kind: 'voice', wave });
      return;
    }
    const voiceEnd = job.recording?.voiceEnd;
    const replacement = job.replacement
      ? await seekableMovie(job.replacement, preparing)
      : voiceEnd && job.facts.hasSound
        ? await recordingWave(file, job.start, voiceEnd, preparing)
        : null;
    if (voiceEnd && job.facts.hasSound && !replacement) throw new VideoPartError('failed');
    const part = await convertVideoPart(file, {
      start: job.start,
      end: job.end,
      facts: replacement ? { ...job.facts, hasSound: false } : job.facts,
      ...(job.recording && { recording: job.recording }),
      ...(job.forText && { forText: true }),
      ...(job.avcOnly && { avcOnly: true }),
      ...(replacement && { replacement }),
      onProgress: (value) => answer({ kind: 'progress', value }),
    });
    answer({ kind: 'converted', ...part }, [part.bytes.buffer]);
  } catch (error) {
    answer({ kind: 'failed', problem: error instanceof VideoPartError ? error.problem : 'failed' });
  }
}

scope.onmessage = (event) => void run(event.data);

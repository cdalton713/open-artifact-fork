/**
 * Reading and converting a picked video on the page's behalf: each job gets a worker of its own, which is stopped once
 * it answers, when the job is cancelled, or when it goes quiet for too long.
 */

import { looksLikeVideoFile, type RecordingEncoding } from '@openartifactsai/motion-core';
import type { VideoJob, VideoJobAnswer } from './jobs.ts';
import { VIDEO_PART_PROBLEMS, VideoPartError, VideoWorkerError, type VideoFileFacts, type VideoPart } from './problem.ts';

/** Allow the bundled worker time to load from disk or a remote host. */
export const READ_QUIET_MS = 8_000;
export const CONVERT_QUIET_MS = 90_000;

const HEAD_BYTES = 16;

/** What a job needs of a worker (tests give their own). */
export interface VideoWorkerPort {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: VideoJob): void;
  terminate(): void;
  releaseScript?(): void;
}

export interface StartVideoWorker {
  (): VideoWorkerPort;
  external?: boolean;
}

const startBundledWorker: StartVideoWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'open-artifacts-video' });

export const isWorkerAsset = (script: string): boolean => script.startsWith('artifact-type/');

/** Hosts with an embedded editor may supply a relative asset or a complete script instead of the bundled worker. */
export function workerFactory(script: string): StartVideoWorker {
  if (isWorkerAsset(script)) return Object.assign(() => new Worker(script), { external: true });
  return () => {
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    let held = true;
    const releaseScript = (): void => {
      if (held) URL.revokeObjectURL(url);
      held = false;
    };
    try {
      return Object.assign(new Worker(url), { releaseScript });
    } catch (error) {
      releaseScript();
      throw error;
    }
  };
}

/** Whether this browser can run the video worker at all: workers and a video encoder. */
export function videoWorkerAvailable(): boolean {
  return typeof Worker === 'function' && typeof VideoEncoder !== 'undefined';
}

interface JobOptions {
  quietMs: number;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
  start?: StartVideoWorker;
}

const isAnswer = (data: unknown): data is VideoJobAnswer => typeof data === 'object' && data !== null && 'kind' in data && typeof data.kind === 'string';

/** Sends one job to a new worker and settles with its outcome; `unable` is the problem when no worker can do it. */
export function runVideoJob(job: VideoJob, unable: VideoPartError['problem'], options: JobOptions): Promise<Exclude<VideoJobAnswer, { kind: 'progress' | 'failed' }>> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    let worker: VideoWorkerPort;
    try {
      worker = (options.start ?? startBundledWorker)();
    } catch (error) {
      reject(new VideoWorkerError('startup', unable, error));
      return;
    }
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(quiet);
      options.signal?.removeEventListener('abort', cancel);
      worker.onerror = worker.onmessage = worker.onmessageerror = null;
      worker.releaseScript?.();
      worker.terminate();
    };
    const fail = (error: unknown): void => {
      finish();
      reject(error);
    };
    const cancel = (): void => fail(options.signal?.reason);
    const awake = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(() => fail(new VideoWorkerError('stalled', 'failed', new Error('the video worker stopped answering'))), options.quietMs);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(new VideoWorkerError('startup', unable, new Error(event.message)));
    };
    worker.onmessageerror = () => fail(new VideoPartError('failed'));
    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (done) return;
      worker.releaseScript?.();
      const answer = event.data;
      if (!isAnswer(answer)) return fail(new VideoPartError('failed'));
      if (answer.kind === 'progress') {
        awake();
        options.onProgress?.(answer.value);
        return;
      }
      if (answer.kind === 'failed') return fail(new VideoPartError(VIDEO_PART_PROBLEMS.includes(answer.problem) ? answer.problem : 'failed'));
      finish();
      resolve(answer);
    };
    if (options.signal?.aborted) return cancel();
    options.signal?.addEventListener('abort', cancel, { once: true });
    awake();
    try {
      worker.postMessage(job);
    } catch (error) {
      fail(new VideoWorkerError('startup', unable, error));
    }
  });
}

export interface ReadVideoOptions {
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
  /** Report the size the clip shows longest rather than its header's. */
  longest?: boolean;
  /** Starts the worker (tests give their own). */
  start?: StartVideoWorker;
}

/** Reads a file's length and frame in a worker; throws a {@link VideoPartError} for one that is not a video this browser reads. */
export async function readVideoFile(file: Blob, options: ReadVideoOptions = {}): Promise<VideoFileFacts> {
  const { start } = options;
  options.signal?.throwIfAborted();
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (!looksLikeVideoFile(head)) throw new VideoPartError('not-video');
  if (start === undefined && !videoWorkerAvailable()) throw new VideoPartError('unreadable');
  const answer = await runVideoJob({ job: 'read', file, ...(options.longest ? { longest: true } : {}) }, 'unreadable', {
    quietMs: !start || start.external ? CONVERT_QUIET_MS : READ_QUIET_MS, signal: options.signal, onProgress: options.onProgress, start,
  });
  if (answer.kind !== 'read') throw new VideoPartError('failed');
  return answer.facts;
}

export interface VideoPartOptions {
  /** Keep text legible before reducing the picture size. */
  forText?: boolean;
  /** Shared previews need to play on devices without a VP9 decoder. */
  avcOnly?: boolean;
  recording?: RecordingEncoding;
  /** Only for a new microphone recording. Imported video keeps its own soundtrack. */
  voiceCleanup?: boolean;
  /** Suppress repeated clicks and even out the talker's level during voice cleanup. */
  voicePolish?: boolean;
  /** The part, in the file's seconds. */
  start: number;
  end: number;
  facts: VideoFileFacts;
  /** 0–1 through the conversion; a smaller try starts again from 0. */
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  /** Starts the worker (tests give their own). */
  startWorker?: StartVideoWorker;
}

type Report = (fraction: number) => void;

async function encode(file: Blob, options: VideoPartOptions, progress?: Report, replacement?: Blob): Promise<VideoPart> {
  const job: VideoJob = { job: 'convert', file, start: options.start, end: options.end, facts: options.facts };
  if (replacement) job.replacement = replacement;
  if (options.recording) job.recording = options.recording;
  if (options.forText) job.forText = true;
  if (options.avcOnly) job.avcOnly = true;
  const answer = await runVideoJob(job, 'no-encoder', {
    quietMs: CONVERT_QUIET_MS,
    signal: options.signal,
    onProgress: progress,
    start: options.startWorker,
  });
  if (answer.kind !== 'converted') throw new VideoPartError('failed');
  return { bytes: answer.bytes, width: answer.width, height: answer.height, sound: answer.sound };
}

export async function readRecordingWave(
  file: Blob,
  options: Pick<VideoPartOptions, 'start' | 'end' | 'startWorker' | 'signal'>,
  progress?: Report,
): Promise<Blob | null> {
  const { start, end, startWorker, signal } = options;
  const reply = await runVideoJob({ job: 'voice', file, start, end }, 'unreadable', {
    quietMs: CONVERT_QUIET_MS, signal, onProgress: progress, start: startWorker,
  });
  if (reply.kind !== 'voice') throw new VideoPartError('failed');
  return reply.wave;
}

/**
 * A cleaned take is optional. A failed extraction, unsupported encoder or
 * silent remux gets the same trim with the original microphone sound.
 * An explicit cancellation never starts a retry.
 */
export async function convertVideoPart(file: Blob, options: VideoPartOptions): Promise<VideoPart> {
  if (!options.startWorker && !videoWorkerAvailable()) throw new VideoPartError('no-encoder');
  if (!options.voiceCleanup || !options.facts.hasSound) return encode(file, options, options.onProgress);
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  let reached = 0;
  const stage = (from: number, to: number): Report => (progress) => {
    reached = Math.max(reached, from + (to - from) * progress);
    onProgress?.(reached);
  };
  try {
    const { canFilterVoice, cleanRecording } = await import('./voice-cleanup.ts');
    const end = options.recording?.voiceEnd ?? options.end;
    const duration = end - options.start;
    if (canFilterVoice(duration)) {
      const wave = await readRecordingWave(file, { ...options, end }, stage(0, 0.1));
      if (wave) {
        const audio = await cleanRecording(wave, duration, stage(0.1, 0.85), signal, options.voicePolish);
        if (audio) {
          const part = await encode(file, options, stage(0.85, 0.98), audio);
          if (part.sound) {
            onProgress?.(1);
            return part;
          }
        }
      }
    }
  } catch {
    // A failed enhancement must not cost the speaker the take.
  }
  signal?.throwIfAborted();
  return encode(file, options, stage(reached, 1));
}

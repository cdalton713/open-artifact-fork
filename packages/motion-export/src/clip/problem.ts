/** What reading and converting a picked video can end in, shared by the page and the worker that does the work. */

/** Why a video part could not be had: not a video, one this browser cannot read or write, or too large even when made smaller. */
export type VideoPartProblem = 'not-video' | 'unreadable' | 'no-encoder' | 'too-large' | 'failed';

export const VIDEO_PART_PROBLEMS: readonly VideoPartProblem[] = ['not-video', 'unreadable', 'no-encoder', 'too-large', 'failed'];

export class VideoPartError extends Error {
  readonly problem: VideoPartProblem;
  constructor(problem: VideoPartProblem, cause?: unknown) {
    super(`video part: ${problem}`, cause === undefined ? undefined : { cause });
    this.name = 'VideoPartError';
    this.problem = problem;
  }
}

/** Keep the job's user-facing problem and distinguish worker availability from a bad file. */
export class VideoWorkerError extends VideoPartError {
  readonly phase: 'startup' | 'stalled';
  constructor(phase: VideoWorkerError['phase'], problem: VideoPartProblem, cause?: unknown) {
    super(problem, cause);
    this.name = 'VideoWorkerError';
    this.phase = phase;
  }
}

/** What reading a video file found. */
export interface VideoFileFacts {
  duration: number;
  width: number;
  height: number;
  /** Frames a second, when the file says. */
  fps: number | null;
  uneven?: boolean;
  /** The browser's first working encoder and, when constrained, its largest supported short side. */
  encoder?: 'avc' | 'vp9' | null;
  encodeShort?: number;
  soundTrack?: boolean;
  hasSound: boolean;
  avc?: boolean;
}

/** The converted part. */
export interface VideoPart {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  /** The part keeps the file's sound (false when the file has none, or this browser could not write it). */
  sound: boolean;
}

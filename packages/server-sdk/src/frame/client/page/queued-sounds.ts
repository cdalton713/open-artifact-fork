/**
 * Web Audio sounds the page starts while its context stands still (page/playback.ts): the clock of the context stands
 * too, so every beat of a minute's loop would sound at once when it goes on.
 */

interface QueuedSound {
  source: AudioScheduledSourceNode;
  startedAt: number;
  /** How long after the start it was to sound, ms. */
  delay: number;
  /** How long it lasts, s; Infinity for a loop or an oscillator nothing stops. */
  length: number;
  /** When its `stop()` was asked for, on the clock of its context. */
  stopsAt: number;
}
const queued = new Map<AudioScheduledSourceNode, QueuedSound>();
/** Sounds started within this time are one moment's (a chord). */
const ONE_MOMENT_MS = 100;

/** Notes the sounds a window's scripts start while `standsStill` and the context does not run. */
export function noteQueuedSounds(win: Window & typeof globalThis, standsStill: () => boolean): void {
  const any = win.AudioScheduledSourceNode?.prototype;
  const buffered = win.AudioBufferSourceNode?.prototype;
  if (!any || !buffered) return;
  const add = (source: AudioScheduledSourceNode, when: number, length: number): void => {
    if (!standsStill() || !(source.context instanceof win.AudioContext) || source.context.state === 'running') return;
    const delay = Math.round(Math.max(when - source.context.currentTime, 0) * 1000);
    queued.set(source, { source, startedAt: performance.now(), delay, length, stopsAt: Infinity });
  };
  const start = any.start;
  any.start = function (when = 0) {
    start.call(this, when);
    add(this, when, Infinity);
  };
  const startBuffer = buffered.start;
  buffered.start = function (when = 0, offset = 0, duration) {
    if (duration === undefined) startBuffer.call(this, when, offset);
    else startBuffer.call(this, when, offset, duration);
    const seconds = duration ?? (this.loop ? Infinity : (this.buffer?.duration ?? 0) - offset);
    add(this, when, seconds / (this.playbackRate.value || 1));
  };
  const stop = any.stop;
  any.stop = function (when = 0) {
    stop.call(this, when);
    const sound = queued.get(this);
    if (sound) sound.stopsAt = when;
  };
}

/** How far into its context's time from now a sound goes on, s. */
function lasts(sound: QueuedSound): number {
  return Math.min(sound.delay / 1000 + sound.length, Math.max(sound.stopsAt - sound.source.context.currentTime, 0));
}

/**
 * Before the contexts go on: stops the sounds that are over by now and that a later one followed, of those due equally
 * long after their start. The last of a series stays: it is what the reader comes back to. Only in contexts that
 * `goesOn`; one that was playing (`wasPlaying`) is a series of its own, the others are one together.
 */
export function dropLateSounds(goesOn: (context: AudioContext) => boolean, wasPlaying: (context: AudioContext) => boolean): void {
  const now = performance.now();
  const newest = new Map<AudioContext | null, Map<number, number>>();
  for (const sound of [...queued.values()].reverse()) {
    const context = sound.source.context as AudioContext;
    if (!goesOn(context)) continue;
    const series = wasPlaying(context) ? context : null;
    const last = newest.get(series) ?? new Map<number, number>();
    newest.set(series, last);
    const followedBy = last.get(sound.delay);
    if (followedBy === undefined) last.set(sound.delay, sound.startedAt);
    else if (followedBy - sound.startedAt > ONE_MOMENT_MS && lasts(sound) < (now - sound.startedAt) / 1000) sound.source.stop();
  }
}

export function forgetQueuedSounds(): void {
  queued.clear();
}

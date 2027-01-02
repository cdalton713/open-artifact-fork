import { MAX_SCENE_DURATION_SCALE } from '@openartifactsai/motion-core';
import { spokenLength, type SpeechPart } from '../voiceover/speech-clock.ts';

/** Whether the voiceover still fits the scenes after a change of length: a line may run this far past its scene's end. */
export const VOICE_FIT_SLACK = 0.05;

export interface PlayedLine {
  at: number;
  dur: number;
}

interface PlayedPart {
  playStart: number;
  playDur: number;
}

/** How many lines run past the end of the film, or past the end of the scene they start in. */
export function voiceLinesPastScenes(lines: readonly PlayedLine[], parts: readonly PlayedPart[]): number {
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first === undefined || last === undefined) return 0;
  const ends = (line: PlayedLine, part: PlayedPart): boolean => line.at + line.dur > part.playStart + part.playDur + VOICE_FIT_SLACK;
  const pastFilm = lines.filter((line) => ends(line, last)).length;
  const pastScene = lines.filter((line) => {
    const part = parts.findLast((each) => each.playStart <= line.at + VOICE_FIT_SLACK) ?? first;
    return ends(line, part);
  }).length;
  return pastFilm + pastScene;
}

const EPSILON = 0.001;
const roundScale = (scale: number): number => Math.round(scale * 1e6) / 1e6;

/** The line's original position in the cut, ignoring gaps in the source and following the current scene order. */
function inCut(parts: readonly SpeechPart[], at: number): number {
  let cursor = 0;
  for (const part of parts) {
    if (at <= part.playStart) return cursor;
    if (at < part.playStart + part.playDur) return cursor + (at - part.playStart) * part.filmDur / part.playDur;
    cursor += part.filmDur;
  }
  return cursor;
}

/** Keep an extension only if the untimed cut would lose speech before the next line or the end. */
export function voiceFloor(lines: readonly PlayedLine[], parts: readonly SpeechPart[], index: number): number {
  const scene = parts[index];
  if (!scene || scene.playDur <= scene.filmDur || !lines.length) return 0;
  const first = inCut(parts, scene.playStart);
  const last = first + scene.filmDur;
  let limit = parts.reduce((sum, part) => sum + part.filmDur, 0);
  let scale = 0;
  for (const line of [...lines].sort((a, b) => b.at - a.at)) {
    const start = inCut(parts, line.at);
    const shared = Math.min(last, limit) - Math.max(first, start);
    if (shared > EPSILON) {
      const short = spokenLength(parts, line) - (limit - start) - VOICE_FIT_SLACK;
      if (short > EPSILON) scale = Math.max(scale, 1 + short / shared);
    }
    limit = start;
  }
  return scene.filmDur * Math.min(MAX_SCENE_DURATION_SCALE, roundScale(scale));
}

export function timingLines(
  written: readonly PlayedLine[],
  decoded: readonly PlayedLine[],
  muted: 'all' | readonly (readonly [number, number])[] | null = null,
): PlayedLine[] {
  if (muted === 'all') return [];
  const voices = new Map<number, number>();
  for (const { at, dur } of written) {
    if (muted?.some(([from, to]) => at < to && at + dur > from)) continue;
    voices.set(at, Math.max(dur, voices.get(at) ?? 0));
  }
  for (const { at, dur } of decoded) {
    const declared = voices.get(at);
    if (declared !== undefined && dur > declared) voices.set(at, dur);
  }
  return Array.from(voices, ([at, dur]) => ({ at, dur }));
}

/** A duration control changes the authored clock. A line before the cut keeps its start
 * while the next scene and all lines in it move with the cut. */
export function controlVoiceFloor(scene: PlayedPart, lines: readonly PlayedLine[], end: number): number {
  const edge = scene.playStart + scene.playDur - EPSILON;
  let deadline = end;
  for (const line of lines) if (line.at >= edge) deadline = Math.min(deadline, line.at);
  let minimum = 0;
  for (const { at, dur } of lines) {
    if (at >= edge || dur <= 0) continue;
    const room = deadline - at + VOICE_FIT_SLACK;
    minimum = Math.max(minimum, scene.playDur + dur - room);
    if (at >= scene.playStart - EPSILON) minimum = Math.max(minimum, at - scene.playStart + 1 / 24);
  }
  return roundScale(minimum);
}

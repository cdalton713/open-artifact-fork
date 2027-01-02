import { MAX_SCENE_DURATION_SCALE, MIN_SCENE_DURATION_SCALE, isFiniteNumber, readRecordInput } from '@openartifactsai/motion-core';
import { VIDEO_FLAGS_STORAGE_KEY } from './flags.ts';

export interface RecordingSettings {
  sceneSpan?: readonly [number, number];
  page: boolean;
}

function percent(value: unknown, end: number): number {
  if (!isFiniteNumber(value)) return end;
  return Math.min(Math.max(1, end), Math.max(Math.min(1, end), Math.round(value) / 100));
}

/** Optional per-page controls, alongside the editor's switches. */
export function recordingOptions(input: unknown): RecordingSettings {
  const config = readRecordInput(input);
  const scene = readRecordInput(config?.scenes);
  const min = percent(scene?.shortestPct, MIN_SCENE_DURATION_SCALE);
  const max = percent(scene?.longestPct, MAX_SCENE_DURATION_SCALE);
  const page = readRecordInput(config?.voice)?.record === 'page';
  return min === MIN_SCENE_DURATION_SCALE && max === MAX_SCENE_DURATION_SCALE ? { page } : { page, sceneSpan: [min, max] };
}

export function recordingSettings(): RecordingSettings {
  try {
    return recordingOptions(localStorage.getItem(VIDEO_FLAGS_STORAGE_KEY));
  } catch {
    return { page: false };
  }
}

import { controlSetting, partSceneId, setControl, type ClockPart, type ControlBoard, type SliderField, type Tuning } from '@openartifactsai/motion-core';
import { controlVoiceFloor, type PlayedLine } from '../recut/voice-fit.ts';

export function minimumForControl(parts: readonly ClockPart[], lines: readonly PlayedLine[], scene: string, duration: number): number {
  const owners = parts.filter((part) => partSceneId(part) === scene);
  if (owners.length !== 1) return 0;
  const end = parts.reduce((last, part) => Math.max(last, part.playStart + part.playDur), duration);
  return controlVoiceFloor(owners[0]!, lines, end);
}

/** Length fields add a number of seconds to the original scene. Round the combined
 * duration only once, and allow returning to either the saved or the authored cut. */
export function limitControlLength(
  board: ControlBoard,
  rows: Tuning[],
  scene: string,
  original: number,
  fps: number,
  minimum: number,
): { rows: Tuning[]; seconds: number } | null {
  if (minimum <= 0) return null;
  const fields = board.fields.get(scene)?.filter((f): f is SliderField => f.kind === 'range' && f.lengthens === true);
  if (!fields?.length) return null;
  const value = (field: SliderField, data: Tuning[]): number => Number(controlSetting(data, scene, field).value);
  const changed = fields.findLast((field) => value(field, board.tuning) !== value(field, rows));
  if (!changed) return null;
  const length = (data: Tuning[]): number => {
    const shift = fields.reduce((sum, field) => sum + (value(field, data) - field.value), 0);
    return shift ? Math.round((original + shift) * fps) / fps : original;
  };
  const least = Math.min(original, length(board.tuning), minimum);
  const requested = length(rows);
  if (requested >= least - 1e-6) return null;
  const frame = Math.ceil(fps * (value(changed, rows) + (least - requested)) - 1e-6);
  let result: Tuning[] = rows;
  for (let extra = 0; extra <= 2; extra++) {
    const seconds = Math.min(changed.max, (frame + extra) / fps);
    result = setControl(rows, scene, changed, { value: seconds, keys: [] });
    if (length(result) >= least - 1e-6 || seconds === changed.max) break;
  }
  return { rows: result, seconds: length(result) };
}

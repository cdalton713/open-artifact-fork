import type { FilmView } from '@openartifactsai/motion-core';
import { EDIT_LIFETIME, textToResume, type FocusedText } from '../text/restart-model.ts';

export interface ResumePlace extends FilmView {
  at: number;
  time: number;
  playing: boolean;
  muted: boolean;
  zoom: number;
  offset: number;
  grid: boolean;
  panel: string | null;
  focus: string | null;
  edit?: FocusedText;
}

const stringOrNull = (value: unknown): value is string | null => value === null || (typeof value === 'string' && value.length <= 160);
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function resumePlace(raw: string | null, now: number): ResumePlace | null {
  if (!raw) return null;
  try {
    const place: unknown = JSON.parse(raw);
    if (!place || typeof place !== 'object') return null;
    const { at, time, playing, muted, zoom, offset, version, ratio, grid, panel, focus } = place as Record<string, unknown>;
    if (!valid(at) || at > now || now - at > 30000 || !valid(time) || !valid(zoom) || !valid(offset) || zoom < 1) return null;
    if (typeof playing !== 'boolean' || typeof muted !== 'boolean' || typeof grid !== 'boolean') return null;
    if (!stringOrNull(version) || !stringOrNull(ratio) || !stringOrNull(panel) || !stringOrNull(focus)) return null;
    const view = { at, time, playing, muted, zoom, offset, version, ratio, grid, panel, focus };
    if (focus === null && !grid && !playing && now - at <= EDIT_LIFETIME && 'edit' in place) {
      const edit = textToResume(place.edit);
      if (edit && (edit.picture || panel)) return { ...view, edit };
    }
    return view;
  } catch {
    return null;
  }
}

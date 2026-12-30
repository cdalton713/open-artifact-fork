import { cleanHandTitleText, isPlainObject, normalizeRetypedText } from '@openartifactsai/motion-core';

export const EDIT_LIFETIME = 10_000;
const short = (value: unknown): value is string => typeof value === 'string' && value.length <= 2000;
const offset = (value: unknown): value is number => typeof value === 'number' && value >= 0 && Number.isSafeInteger(value);

export interface TextSelection {
  value: string;
  start: number;
  end: number;
  backward: boolean;
}

export interface FocusedText extends TextSelection {
  kind: 'word' | 'title';
  id: string;
  original: string;
  picture: boolean;
  inactive: boolean;
}

/** Only the editor's own line and title controls are eligible. No arbitrary selectors or inputs. */
export function textToResume(data: unknown): FocusedText | undefined {
  if (!isPlainObject(data)) return;
  const { kind, id, original, picture, inactive, value, start, end, backward } = data;
  if (kind !== 'word' && kind !== 'title') return;
  if (!short(id) || !id || !short(original) || !short(value)) return;
  if (typeof picture !== 'boolean' || typeof inactive !== 'boolean' || typeof backward !== 'boolean') return;
  if (inactive && (picture || original === value)) return;
  if (!offset(start) || !offset(end) || end < start || end > value.length) return;
  return { kind, id, original, picture, inactive, value, start, end, backward };
}

/** A write may already have landed, with spaces or punctuation normalized. Respect any other change. */
export function matchingSelection(edit: FocusedText, current: string): TextSelection | null {
  const clean = edit.kind === 'title' ? cleanHandTitleText(edit.value) : normalizeRetypedText(edit.value);
  if (current !== edit.original && current !== edit.value && current !== clean) return null;
  const value = edit.value === edit.original || clean === '' ? current : edit.value;
  const at = (offset: number) => Math.min(value.length, offset);
  return { value, start: at(edit.start), end: at(edit.end), backward: edit.backward };
}

import { useLayoutEffect, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useKeepOnLeave } from '../clips/keep-on-leave.ts';
import { automaticEdit } from '../engine/field-edits.ts';
import { matchingSelection, textToResume, type FocusedText } from './restart-model.ts';
import { useTyping } from './typing.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;
type PropertiesEdit = Pick<FocusedText, 'kind' | 'id' | 'original'> & {
  draft(value: string): void;
  save(value: string): boolean | void;
};

const visible = new Map<Field, PropertiesEdit>();

/** Keep the identity of the field even as words move between sections. */
function useTextReturn(ref: RefObject<Field | null>, edit: PropertiesEdit): void {
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    visible.set(field, edit);
    return () => { visible.delete(field); };
  });
}

interface PropertiesOptions extends Omit<PropertiesEdit, 'draft'> {
  disabled: boolean;
  preview?(value: string | null): void;
}

/** A background save retains the raw input and the native selection until the person leaves the field. */
export function useTextDraft(field: RefObject<Field | null>, options: PropertiesOptions) {
  const [edit, setEdit] = useState<{ original: string; value: string; written: boolean } | null>(null);
  const { save, preview, disabled, kind, id } = options;
  const changed = edit !== null && !edit.written;
  const original = changed ? edit.original : options.original;
  const change = (value: string): void => {
    const next = value === original ? null : { original, value, written: false };
    setEdit(next);
    preview?.(next?.value ?? null);
  };
  const { handled, blur } = useKeepOnLeave(() => {
    if (edit === null) return;
    const kept = !changed || save(edit.value) !== false;
    if (kept && automaticEdit()) {
      setEdit({ ...edit, written: true });
    } else {
      handled();
      setEdit(null);
    }
  }, disabled, changed);
  const discard = (): void => {
    handled();
    setEdit(null);
    preview?.(null);
  };
  const leave = (): boolean => {
    // Switching tabs blurs the field while leaving it active in its own document.
    if (!document.hasFocus() && document.activeElement === field.current) return false;
    blur();
    return true;
  };
  useTextReturn(field, { kind, id, original, draft: change, save });
  return { value: edit?.value ?? options.original, changed, change, discard, leave };
}

export function focusedText(): FocusedText | undefined {
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) || field.disabled || field.readOnly) return;
  const typing = useTyping.getState().session;
  const picture = typing !== null && field.closest('[data-type-on-picture]') !== null;
  const target = picture
    ? { kind: typing.title !== undefined ? 'title' : 'word', id: typing.title ?? typing.word, original: typing.text }
    : visible.get(field);
  if (!target) return;
  const { kind, id, original } = target;
  return textToResume({
    kind, id, original, picture, inactive: !document.hasFocus(), value: field.value,
    start: field.selectionStart, end: field.selectionEnd, backward: field.selectionDirection === 'backward',
  });
}

/** Returns false only while the panel is still mounting. An inactive draft can settle without taking focus. */
export function restoreProperties(edit: FocusedText): boolean {
  for (const [field, target] of visible) {
    if (target.kind !== edit.kind || target.id !== edit.id || field.disabled || field.readOnly || !field.offsetWidth) continue;
    const selection = matchingSelection(edit, target.original);
    if (!selection || field.value !== target.original) return true;
    if (edit.inactive) {
      if (field !== document.activeElement && selection.value !== target.original) target.save(selection.value);
      return true;
    }
    field.focus({ preventScroll: true });
    if (document.activeElement !== field) return false;
    if (selection.value !== target.original) flushSync(() => target.draft(selection.value));
    field.setSelectionRange(selection.start, selection.end, selection.backward ? 'backward' : 'forward');
    field.scrollIntoView({ block: 'nearest' });
    return true;
  }
  return false;
}

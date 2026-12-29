/**
 * When Paste to replace is on offer and what it can act on: whether the last copy was made here, what is
 * selected, why the menu row is off, and the wait for the next system paste.
 */

import { attributeValue, elementChildren, parseTemplate } from '@openartifactsai/dc';
import { imageKey } from './clipboard-images.ts';
import type { CanvasNote } from '@openartifactsai/design-core';
import { uiFormat, uiText } from '../i18n/locale.ts';
import type { ClipboardPayload } from './clipboard-data.ts';
import { LOCKED_REASON } from './locks.ts';
import type { Selection } from './selection.ts';

export const NEEDS_TARGET = uiText('Select one image, or elements in one artboard, to replace.');
export const CANNOT_REPLACE = uiText('What you copied can\u2019t go here. Paste it as a new object instead.');
export const UPLOAD_FAILED = uiText('Image upload failed.');
export const MENU_PASTE_ONLY = uiText('This menu can only paste right after you copy or cut here.');

export const replacePrompt = (shortcut: string): string => uiFormat`Press ${shortcut} to replace what\u2019s selected.`;
export const unusablePicture = (reason: string): string => uiFormat`Couldn\u2019t use the pasted image: ${reason.replace(/\.$/, '')}.`;

/** What the context menu's Paste says when it can't read the clipboard. */
export function menuPasteWords(touch: boolean, shortcut: string): string {
  return touch ? MENU_PASTE_ONLY : uiFormat`Press ${shortcut} to paste. This menu can only paste right after you copy or cut here.`;
}

/** A device worked by finger, where no key can send a paste. */
export function isTouchDevice(env: { matchMedia?: (query: string) => { matches: boolean }; maxTouchPoints?: number }): boolean {
  return (env.maxTouchPoints ?? 0) > 0 && Boolean(env.matchMedia?.('(pointer: coarse)').matches);
}

/* ------------------------------- own copies ------------------------------- */

export interface FocusWatch {
  /** The editor's page is showing and has the focus. */
  inFront(): boolean;
  /** Calls `check` when that may have changed, `drop` when something else is copied; returns how to stop. */
  watch(check: () => void, drop: () => void): () => void;
}

/**
 * Whether what was copied here is still the newest thing on the clipboard. Leaving the page, or any other copy,
 * ends it: the browser gives no way to ask.
 */
export function createFreshness(focus: FocusWatch) {
  let fresh = false;
  let stop: (() => void) | null = null;
  const other = (): void => {
    fresh = false;
    stop?.();
    stop = null;
  };
  return {
    other,
    copied(): void {
      if (!focus.inFront()) return other();
      fresh = true;
      stop ??= focus.watch(() => {
        if (!focus.inFront()) other();
      }, other);
    },
    fresh: (): boolean => fresh && focus.inFront(),
  };
}

/** The one still picture a copy of canvas objects holds, or `null` when it holds anything else. */
export function lonePicture(payload: ClipboardPayload): (CanvasNote & { src: string }) | null {
  if (payload.kind !== 'objects' || payload.boards.length || payload.notes.length !== 1) return null;
  const note = payload.notes[0]!;
  return note.kind === 'image' && !note.video && note.src && !/[{}<]/.test(note.src) ? (note as CanvasNote & { src: string }) : null;
}

/**
 * Whether the menu shows Paste to replace. `own` is what was copied here while it is still the newest thing on the
 * clipboard: then it has to be something that can stand in for a selection.
 */
export function replaceOffered(own: ClipboardPayload | null, pictureOnly = false): boolean {
  if (!own) return true;
  if (own.kind !== 'elements') return lonePicture(own) !== null;
  if (!pictureOnly) return true;
  const elements = elementChildren(parseTemplate(own.html.join('')).nodes);
  if (elements.length !== 1 || elements[0]!.tag !== 'img') return false;
  const src = attributeValue(elements[0]!, 'src') ?? '';
  return imageKey(src, own.board) !== null || src.startsWith('data:image/');
}

export function replaceDisabledReason(state: { readOnly: boolean; viewOnly: string; locked: boolean; touch: boolean; own: boolean }): string | null {
  if (state.readOnly) return state.viewOnly;
  if (state.locked) return LOCKED_REASON;
  return state.touch && !state.own ? MENU_PASTE_ONLY : null;
}

/* --------------------------------- target --------------------------------- */

export type ReplaceTarget = { kind: 'elements'; board: string; tids: number[] } | { kind: 'picture'; note: string };

/**
 * What a selection lets a paste replace: elements of one artboard, or a single still picture on the canvas.
 * `elementsOnly` leaves canvas pictures out.
 */
export function replaceTarget(selection: Selection, notes: Record<string, CanvasNote | undefined>, elementsOnly = false): ReplaceTarget | null {
  if (selection.kind === 'none' || (selection.kind !== 'elements' && selection.boards.length)) return null;
  const groups = selection.kind === 'elements' ? [selection] : selection.kind === 'mixed' ? selection.elements : [];
  const picked = selection.kind === 'elements' ? [] : selection.notes;
  if (groups.length + picked.length !== 1) return null;
  const group = groups[0];
  if (group) return group.items.length ? { kind: 'elements', board: group.board, tids: group.items.map((item) => item.tid) } : null;
  const note = notes[picked[0]!];
  return !elementsOnly && note?.kind === 'image' && !note.video ? { kind: 'picture', note: picked[0]! } : null;
}

/* ------------------------------ waiting paste ----------------------------- */

/** The wait for the next system paste: `show` puts up the note and returns how to take it down. */
export function createPasteWait(show: () => () => void) {
  let close: (() => void) | null = null;
  const cancel = (): boolean => {
    const waiting = close !== null;
    close?.();
    close = null;
    return waiting;
  };
  return {
    start(): void {
      cancel();
      close = show();
    },
    cancel,
    /** Ends the wait; true when there was one, so this paste is the replacement. */
    take: cancel,
    waiting: (): boolean => close !== null,
  };
}

/** Speaker notes as they look: bold, italic and lists, written in place, with a format strip over the selected words. */

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@openartifactsai/ui';
import type { NotesState } from '@openartifactsai/slides-core';
import { useCoarsePointer } from '../services/pointer.ts';
import { NotesSession, type NotesHost } from '../services/notes-session.ts';
import { NotesStrip } from './NotesStrip.tsx';

/** How notes look, in the field and where they are only shown. */
export const NOTES_TEXT =
  'whitespace-pre-wrap break-words [&_:is(ul,ol)]:ps-[1.5em] [&_ol]:list-decimal [&_ul]:list-disc [&_:is(ul,ol)_ul]:list-[circle] [&_:is(ul,ol)_:is(ul,ol)_ul]:list-[square] [&_:is(b,strong)]:font-bold';

/** The hint is drawn over the empty first line: it takes no room, so the caret stands at its start. */
const HINT = 'data-[blank]:before:pointer-events-none data-[blank]:before:float-start data-[blank]:before:h-0 data-[blank]:before:content-[attr(aria-placeholder)]';

/** Props of {@link NotesField}. */
export interface NotesFieldProps {
  slideId: string;
  notes: string;
  readOnly: boolean;
  /** The field's name. */
  label: string;
  /** What an empty field says. */
  hint: string;
  onNotes: (notes: string) => void;
  /** Words were left out, for the notes are full. */
  onFull: () => void;
  /** The focus came into the field, or left both the field and its format strip. */
  onVisit?: (visiting: boolean) => void;
  /** What is selected, each time it changes while the focus is in the field or its strip. */
  onPicked?: (picked: NotesState) => void;
  /** Escape was pressed (default: the field gives up the focus). */
  onEscape?: () => void;
  /** Where the caret is, each time it moves by typing or by key. */
  onCaret?: (caret: DOMRect) => void;
  autoFocus?: boolean;
  /** Opens the field to write, with the caret at this offset of the drawn text. */
  openAt?: number;
  className?: string;
  style?: CSSProperties;
}

export function NotesField({ slideId, notes, readOnly, label, hint, onNotes, onFull, onVisit, onPicked, onEscape, onCaret, autoFocus = false, openAt, className, style }: NotesFieldProps): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<NotesSession | null>(null);
  const [picked, setPicked] = useState<NotesState | null>(null);
  // A finger on a field that cannot be written in would only bring the keyboard up.
  const editable = !(useCoarsePointer() && readOnly);

  const live = useRef<NotesSession | null>(null);
  const host: NotesHost = {
    readOnly,
    onNotes,
    onFull,
    onVisit: (visiting) => {
      // Shows what was stored, should a change have been refused.
      if (!visiting) live.current?.show(slideId, notes);
      onVisit?.(visiting);
    },
    onEscape: onEscape ?? (() => root.current?.blur()),
    onPicked: () => {
      const now = live.current;
      setPicked(now?.pickedBox() ? now.state : null);
      if (now?.visiting) onPicked?.(now.state);
    },
    onCaret,
  };
  const latest = useRef(host);
  useLayoutEffect(() => {
    latest.current = host;
  });

  const first = useRef({ slideId, notes, autoFocus, openAt });
  useLayoutEffect(() => {
    const { slideId, notes, autoFocus, openAt } = first.current;
    const started = new NotesSession(root.current!, slideId, notes, latest);
    live.current = started;
    setSession(started);
    if (openAt !== undefined) started.open(openAt);
    else if (autoFocus) root.current!.focus();
    return () => {
      started.end();
      live.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    session?.show(slideId, notes);
  }, [session, slideId, notes]);

  return (
    <>
      <div
        ref={root}
        role="textbox"
        aria-multiline="true"
        aria-readonly={readOnly}
        aria-label={label}
        aria-placeholder={hint}
        data-speaker-notes=""
        dir="auto"
        tabIndex={0}
        spellCheck={!readOnly}
        contentEditable={editable}
        suppressContentEditableWarning
        className={cn(NOTES_TEXT, HINT, 'select-text outline-none', className)}
        style={style}
      />
      {session && picked ? <NotesStrip session={session} picked={picked} /> : null}
    </>
  );
}

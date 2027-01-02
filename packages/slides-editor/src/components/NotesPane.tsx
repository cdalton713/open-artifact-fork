/**
 * Speaker notes of a slide: plain text (at most 4,000 characters) with bold,
 * italic and lists, edited under the slide on stage, under its tile in the
 * grid and in the presenter views. Notes are never shown on the slide;
 * everyone who can open the deck can read them. Typing coalesces into one
 * undo step per visit to the field.
 */

import { useRef, type ReactNode } from 'react';
import { LIMITS, setNotes, slideTitle, type NotesState } from '@openartifactsai/slides-core';
import { cn, toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { notesCutWords, notesFieldName } from '../lib/notes-size.ts';
import { useDeck } from '../state/deck.ts';
import { changeSlide, editableEntry } from '../services/commands.ts';
import { NotesField } from './NotesField.tsx';

/** What a field needs to edit a slide's notes: all that is written in one visit is one step of the deck's history. */
export interface SlideNotes {
  notes: string;
  editable: boolean;
  onNotes: (notes: string) => void;
  /** Says that words were left out: once for as long as the message is up. */
  onFull: () => void;
  onVisit: (visiting: boolean) => void;
}

export function useSlideNotes(slideId: string): SlideNotes {
  const notes = useDeck((s) => s.slides[slideId]?.slide.notes ?? '');
  const editable = useDeck((s) => !s.readOnly) && editableEntry(slideId) !== null;
  const told = useRef(false);
  const visit = useRef(0);
  return {
    notes,
    editable,
    onNotes: (text) => {
      const kept = text.trim() ? text : '';
      changeSlide(slideId, uiText('Edit notes'), (slide) => (slide.notes === kept ? null : setNotes(slide, kept)), { coalesce: `notes:${slideId}:${visit.current}` });
    },
    onFull: () => {
      if (told.current) return;
      told.current = true;
      toast.add({ title: notesCutWords(LIMITS.notes), onClose: () => void (told.current = false) });
    },
    onVisit: (visiting) => {
      if (visiting) visit.current = performance.now();
    },
  };
}

/** How the speaker views set notes: in a column of a readable width, in the middle of a panel or at the start of a side column. */
const COLUMNS = {
  center: 'px-4 py-3 caret-accent [&>*]:mx-auto [&>*]:max-w-[70ch]',
  start: 'px-4 py-3 caret-accent [&>*]:max-w-[70ch]',
};

/** Props of {@link NotesEditor}. */
export interface NotesEditorProps {
  slideId: string;
  className?: string;
  autoFocus?: boolean;
  /** Grow with the text instead of filling the parent's height. */
  autoGrow?: boolean;
  /** The field's name; by default "Speaker notes for slide n: title". */
  label?: string;
  /** What is selected, each time it changes. */
  onPicked?: (slideId: string, picked: NotesState) => void;
  /** The words were changed here. */
  onEdited?: () => void;
  /** Set the text in a column, with its own padding. */
  column?: keyof typeof COLUMNS;
}

/** The notes editor of one slide. */
export function NotesEditor({ slideId, className, autoFocus, autoGrow = false, label, onPicked, onEdited, column }: NotesEditorProps): ReactNode {
  const { notes, editable, onNotes, onFull, onVisit } = useSlideNotes(slideId);
  const name = useDeck((s) => {
    const slide = s.slides[slideId]?.slide;
    return label ?? notesFieldName(s.index.order.indexOf(slideId), slide ? slideTitle(slide) : undefined);
  });
  return (
    <NotesField
      slideId={slideId}
      notes={notes}
      readOnly={!editable}
      label={name}
      hint={editable ? uiText('Speaker notes. Never shown on the slide.') : uiText('No speaker notes on this slide.')}
      onNotes={(text) => {
        onNotes(text);
        onEdited?.();
      }}
      onFull={onFull}
      onVisit={onVisit}
      onPicked={onPicked && ((picked) => onPicked(slideId, picked))}
      autoFocus={autoFocus}
      className={cn(!autoGrow && 'overflow-y-auto', column && COLUMNS[column], className ?? 'h-full w-full px-4 py-2 text-[13px] leading-relaxed text-fg before:text-fg-subtle')}
    />
  );
}

/** The speaker notes under a slide of the grid: read as text, written in place after a click or Enter. */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { trimNotes } from '@openartifactsai/slides-core';
import { cn } from '@openartifactsai/ui';
import { uiText } from '../../i18n/locale.ts';
import { noteOffsetAt, notesMarkup, scrollIntoFrame } from '../../lib/notes-dom.ts';
import { placeInWholeNotes } from '../../lib/notes-field.ts';
import { notesFieldName } from '../../lib/notes-size.ts';
import { useView } from '../../state/view.ts';
import { NOTES_TEXT, NotesField } from '../NotesField.tsx';
import { useSlideNotes } from '../NotesPane.tsx';
import { pressSlide } from '../useSlideDrag.ts';

/** Room kept around the caret when the grid scrolls to it: the notes' padding, and the gap to the next row below. */
const CARET_ROOM = { above: 8, below: 16 };

const LOOK = '-mx-2 rounded-md px-2 py-2 text-[13px] leading-[18px]';

/** Props of {@link GridNotes}. */
export interface GridNotesProps {
  slideId: string;
  /** Place in the deck order (0-based). */
  index: number;
  /** The slide is being dragged. */
  dragging: boolean;
  /** A press on the notes picks and drags the slide, as one on its tile does. */
  onPress: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  onOpenSlide: (id: string) => void;
}

export function GridNotes({ slideId, index, dragging, onPress, onOpenSlide }: GridNotesProps): ReactNode {
  const { notes, editable, onNotes, onFull, onVisit } = useSlideNotes(slideId);
  const current = useView((s) => s.current === slideId);
  const [openAt, setOpenAt] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const open = openAt !== null;

  // The grid keeps the focus where it is on a press; one elsewhere still ends the writing.
  useEffect(() => {
    if (!open) return;
    const listening = new AbortController();
    document.addEventListener('pointerdown', ({ target }) => {
      const { activeElement } = document;
      const inside = target instanceof Element && (box.current?.contains(target) || target.closest('[data-note-format]'));
      if (!inside && activeElement instanceof HTMLElement) activeElement.blur();
    }, { capture: true, signal: listening.signal });
    return () => listening.abort();
  }, [open]);

  const shown = trimNotes(notes);
  // The same object while the words are the same: written anew between a press and its release, the text takes no click.
  const markup = useMemo(() => ({ __html: shown ? notesMarkup(shown) : '' }), [shown]);
  const label = notesFieldName(index, undefined);
  const hint = uiText('Speaker notes. Never shown on the slide.');

  if (open) {
    return (
      <div ref={box} data-tile-notes={slideId}>
        <NotesField
          slideId={slideId}
          notes={notes}
          readOnly={!editable}
          label={label}
          hint={hint}
          openAt={openAt}
          onNotes={onNotes}
          onFull={onFull}
          onVisit={(visiting) => {
            onVisit(visiting);
            if (!visiting) setOpenAt(null);
          }}
          onCaret={(caret) => {
            const list = box.current?.closest<HTMLElement>('[data-section-scroll]');
            if (list) scrollIntoFrame(list, caret.top - CARET_ROOM.above, caret.bottom + CARET_ROOM.below);
          }}
          className={cn(LOOK, 'text-fg shadow-[0_0_0_1px_var(--color-accent)] before:text-fg-subtle')}
        />
      </div>
    );
  }

  if (!shown && !editable) return null;
  return (
    <div
      data-tile-notes={slideId}
      role="textbox"
      aria-readonly="true"
      aria-multiline="true"
      aria-label={label}
      aria-placeholder={shown ? undefined : hint}
      aria-description={editable ? uiText('Press Enter to edit') : undefined}
      dir="auto"
      tabIndex={current ? 0 : -1}
      className={cn(
        NOTES_TEXT,
        LOOK,
        'select-none text-fg-muted outline-none focus-visible:shadow-[0_0_0_2px_var(--color-accent)]',
        editable ? 'cursor-text hover:text-fg' : 'cursor-default',
        shown && dragging && 'opacity-40',
        !shown && 'text-fg-subtle before:content-[attr(aria-placeholder)]',
        !shown && !current && 'opacity-0 focus-visible:opacity-100 group-hover/gap:opacity-100 pointer-coarse:pointer-events-none',
      )}
      onPointerDown={(event) => {
        if (event.pointerType !== 'touch') onPress(event, slideId);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (!editable || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
        if (!current) pressSlide(slideId, event);
        const at = shown ? noteOffsetAt(event.currentTarget, event.clientX, event.clientY) : null;
        setOpenAt(at === null ? Infinity : placeInWholeNotes(notes, shown, at));
      }}
      onDoubleClick={() => {
        if (!editable) onOpenSlide(slideId);
      }}
      onKeyDown={(event) => {
        const { key } = event;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        // The slide's own keys: here they are pressed on its notes.
        if (key === 'Delete' || key === 'Backspace') event.stopPropagation();
        if (!editable || (key !== 'Enter' && key !== ' ')) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setOpenAt(Infinity);
      }}
      dangerouslySetInnerHTML={markup}
    />
  );
}

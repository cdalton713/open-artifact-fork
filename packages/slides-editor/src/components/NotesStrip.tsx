/** The format strip over the words selected in the speaker notes. */

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { Menu } from '@base-ui/react/menu';
import { Bold, ChevronDown, Italic, List, ListOrdered } from 'lucide-react';
import { noteMarks, pickedNoteList, type NoteListKind, type NoteMark, type NotesState } from '@openartifactsai/slides-core';
import { Card, ChromeButton, ChromeMenuItem, POPUP } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { clearAndroidMenu } from '../lib/floating.ts';
import { placeNoteStrip } from '../lib/notes-field.ts';
import { commandLetter, undoRedoKey } from '../lib/shortcut-keys.ts';
import type { NotesSession } from '../services/notes-session.ts';
import { hasSelectionMenu, stripInUse, watchPopupTaps } from '../services/selection-menu.ts';

const ICON = { className: 'size-4', strokeWidth: 1.75 };

/** React passes events on to whatever drew the field, such as the stage; the strip is over it, not in it. */
const KEPT_IN = Object.fromEntries(
  ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onMouseUp', 'onClick', 'onDoubleClick', 'onContextMenu', 'onWheel', 'onCopy', 'onCut', 'onPaste'].map((name) => [
    name,
    (event: SyntheticEvent): void => event.stopPropagation(),
  ]),
);

/** Keeps the strip by the selected words while the page scrolls, or the field moves or changes its width. `clearance` is how far it stands from its own place, clear of the system's menu. */
function followWords(session: NotesSession, strip: HTMLElement, clearance: { current: number }): () => void {
  const { root } = session;
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const wiring = new AbortController();
  const menu = hasSelectionMenu();
  let seen = '';
  let frame = 0;
  const clear = (words: DOMRect, top: number): number => {
    const height = strip.offsetHeight;
    const room = { top: 0, bottom: doc.querySelector('[data-slide-workspace]')?.getBoundingClientRect().bottom ?? view.innerHeight };
    const now = top + clearance.current;
    if (stripInUse(strip) && now >= room.top && now + height <= room.bottom) return clearance.current;
    return clearAndroidMenu({ top, bottom: top + height }, words, room, clearance.current);
  };
  const place = (): void => {
    const words = session.pickedBox();
    strip.style.visibility = words ? '' : 'hidden';
    if (!words) return;
    const { left, top } = placeNoteStrip(words, { width: strip.offsetWidth, height: strip.offsetHeight }, doc.documentElement.clientWidth);
    if (menu) clearance.current = clear(words, top);
    strip.style.left = `${left}px`;
    strip.style.top = `${top + clearance.current}px`;
  };
  const watch = (): void => {
    const { x, y, width } = root.getBoundingClientRect();
    const now = [x, y, width].join(' ');
    if (now !== seen) place();
    seen = now;
    frame = view.requestAnimationFrame(watch);
  };
  watch();
  const sizes = new view.ResizeObserver(place);
  sizes.observe(strip);
  doc.addEventListener('scroll', place, { capture: true, passive: true, signal: wiring.signal });
  view.addEventListener('resize', place, { signal: wiring.signal });
  const stopTaps = menu ? watchPopupTaps(strip) : null;
  return () => {
    wiring.abort();
    stopTaps?.();
    sizes.disconnect();
    view.cancelAnimationFrame(frame);
  };
}

/** Props of {@link NotesStrip}. */
export interface NotesStripProps {
  session: NotesSession;
  /** The notes, and the words selected in them. */
  picked: NotesState;
}

export function NotesStrip({ session, picked }: NotesStripProps): ReactNode {
  const strip = useRef<HTMLDivElement>(null);
  const clearance = useRef(0);
  const chosen = useRef(false);
  const [listOpen, setListOpen] = useState(false);
  const { root } = session;
  const marks = noteMarks(picked.notes, picked.span);
  const list = pickedNoteList(picked.notes, picked.span);

  useLayoutEffect(() => {
    session.strip = strip.current;
    return () => {
      session.strip = null;
    };
  }, [session]);
  // Runs for each selection: the strip goes where the words are now.
  useLayoutEffect(() => followWords(session, strip.current!, clearance), [session, picked]);

  const run = (command: () => void): void => {
    setListOpen(false);
    session.restore();
    command();
  };
  const markButton = (mark: NoteMark, label: string, icon: ReactNode): ReactNode => (
    <ChromeButton square aria-label={label} title={label} pressed={marks[mark]} onClick={() => run(() => session.mark(mark))}>
      {icon}
    </ChromeButton>
  );
  // The menu puts the focus on the row that was chosen, so the words take it back once the menu is gone.
  const afterMenu = (): boolean => {
    if (chosen.current) session.restore();
    return !chosen.current;
  };
  const listRow = (kind: NoteListKind | null, label: string): ReactNode => (
    <ChromeMenuItem
      checked={list === kind}
      onSelect={() => {
        chosen.current = true;
        run(() => session.setList(kind));
      }}
    >
      {label}
    </ChromeMenuItem>
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const letter = event.shiftKey ? null : commandLetter(event);
    const history = undoRedoKey(event);
    const own = history !== null || letter === 'b' || letter === 'i';
    // The editor's other shortcuts, such as Find, still work from here.
    if ((event.metaKey || event.ctrlKey) && !own) return;
    event.stopPropagation();
    const take = (command: () => void): void => {
      event.preventDefault();
      if (!event.repeat) run(command);
    };
    if (event.key === 'Escape') {
      event.preventDefault();
      if (listOpen) setListOpen(false);
      else session.restore();
    } else if (letter === 'b') take(() => session.mark('bold'));
    else if (letter === 'i') take(() => session.mark('italic'));
    else if (history) {
      event.preventDefault();
      run(() => session.step(history));
    } else if (event.key === 'Tab') {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="toolbar"] button'));
      const edge = event.shiftKey ? buttons[0] : buttons.at(-1);
      const leaves = listOpen || edge === root.ownerDocument.activeElement;
      if (!leaves) return;
      event.preventDefault();
      setListOpen(false);
      session.restore();
    }
  };

  return createPortal(
    <div
      ref={strip}
      {...KEPT_IN}
      data-note-format=""
      className="pointer-events-none fixed z-[45]"
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={onKeyDown}
      onBlur={() => setTimeout(() => session.checkFocus())}
    >
      <Card role="toolbar" aria-label={uiText('Speaker notes formatting')} className="h-10 gap-0.5 px-1">
        {markButton('bold', uiText('Bold'), <Bold {...ICON} />)}
        {markButton('italic', uiText('Italic'), <Italic {...ICON} />)}
        <Menu.Root
          modal={false}
          open={listOpen}
          onOpenChange={(open) => {
            if (open) chosen.current = false;
            setListOpen(open);
          }}
        >
          <Menu.Trigger
            render={
              <ChromeButton aria-label={uiText('List')} title={uiText('List')} pressed={Boolean(list)} className="gap-0 pl-1.5 pr-0.5">
                {list === 'number' ? <ListOrdered {...ICON} /> : <List {...ICON} />}
                <ChevronDown className="size-3.5 text-chrome-muted" strokeWidth={1.5} />
              </ChromeButton>
            }
          />
          <Menu.Portal container={strip}>
            <Menu.Positioner align="start" sideOffset={6} className="pointer-events-auto">
              <Menu.Popup className={POPUP} finalFocus={afterMenu}>
                {listRow(null, uiText('No list'))}
                {listRow('bullet', uiText('Bulleted list'))}
                {listRow('number', uiText('Numbered list'))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </Card>
    </div>,
    root.closest('[aria-modal="true"]') ?? root.ownerDocument.body,
  );
}

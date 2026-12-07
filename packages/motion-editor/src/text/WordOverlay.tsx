import type { CSSProperties, ReactElement } from 'react';
import { Tip } from '@openartifactsai/editor-kit/react';
import { cn } from '@openartifactsai/ui';
import type { TextBox } from '@openartifactsai/motion-core';
import type { StageOverlayContext } from '../player/overlays.ts';
import { useUi } from '../stores/ui.ts';
import { useWorking } from '../stores/working.ts';
import { useTextBar } from '../layers/text-bar.ts';
import { TWEAKS_PANEL } from '../tweaks/panel-id.ts';
import { askForWord, isPlainTabKey, isWordTypingKey, tappedWord, useEditableWords, useText } from './text-store.ts';
import * as words from './words.ts';

const percent = (fraction: number): string => `${fraction * 100}%`;

function placed(box: TextBox, width: number, height: number): CSSProperties {
  return { left: percent(box.x / width), top: percent(box.y / height), width: percent(box.w / width), height: percent(box.h / height) };
}

function chooseWord(id: string, quiet: boolean): void {
  if (useUi.getState().panel !== TWEAKS_PANEL) useUi.getState().openPanel(TWEAKS_PANEL);
  askForWord(id, quiet);
}

/** The field (in Tweaks) of the line `id`, if it is on the page. */
function fieldOf(page: Document, id: string): HTMLTextAreaElement | null {
  for (const field of page.querySelectorAll<HTMLTextAreaElement>('textarea[data-video-text]')) if (field.dataset.videoText === id) return field;
  return null;
}

/** The pointer that pressed a word last: a click reports the press that started it (a touch may end in a mouse click). */
let pressedWith = '';

/**
 * A button over each box of a line that can be retyped, while the picture holds still; pressing one opens Tweaks at
 * its field. With Tweaks open, words that have no field say so on hover.
 */
export function WordOverlay({ filmWidth, filmHeight }: StageOverlayContext): ReactElement | null {
  const panelOpen = useUi((s) => s.panel === TWEAKS_PANEL);
  const agentWorking = useWorking((s) => s.activity === 'working');
  const agent = useWorking((s) => s.name);
  const held = useText((s) => s.held?.id ?? null);
  // The word the floating text styles are for stays marked while its field is not focused.
  const styled = useTextBar((s) => s.id);
  // A word tapped on the picture stays marked too: its field was scrolled to without focus.
  const tapped = useText(tappedWord);
  const active = held ?? styled ?? tapped;
  const near = useText((s) => s.near);
  const { words: list, fieldless } = useEditableWords();
  if (!(filmWidth > 0) || !(filmHeight > 0) || (!panelOpen && agentWorking)) return null;
  // Bigger boxes go under smaller ones, so a word inside a heading's box can still be pressed.
  const items = list
    .flatMap((word) => word.boxes.map((box, index) => ({ word, box, key: `${word.id} ${index}` })))
    .sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
  return (
    <>
      {panelOpen
        ? fieldless.map((box) => (
            <Tip key={`${box.x} ${box.y} ${box.w} ${box.h}`} label={words.fieldlessNote(agent)} side="top">
              <span className="absolute cursor-help" style={placed(box, filmWidth, filmHeight)} onClick={(event) => event.stopPropagation()} />
            </Tip>
          ))
        : null}
      {items.map(({ word, box, key }, index) => (
        <button
          key={key}
          type="button"
          tabIndex={-1}
          aria-label={words.changeWords(word.text)}
          className={cn(
            'absolute cursor-text rounded-[3px] outline-offset-2 transition-[outline-color] hover:outline-2 hover:outline-chrome-accent/70',
            near === word.id && 'outline-2 outline-chrome-accent/70',
            active === word.id && 'outline-2 outline-chrome-accent',
          )}
          style={{ ...placed(box, filmWidth, filmHeight), zIndex: index + 1 }}
          onPointerEnter={() => useText.setState({ near: word.id })}
          onPointerLeave={() => useText.setState((state) => (state.near === word.id ? { near: null } : state))}
          onPointerDown={(event) => {
            pressedWith = event.pointerType;
          }}
          onKeyDown={(event) => {
            // Tab goes into the word's field (unless the text styles are open over it); typing on a tapped word does too.
            const tab = isPlainTabKey(event) && word.line !== undefined && useTextBar.getState().id === null;
            const typing = !tab && tappedWord(useText.getState()) === word.id && isWordTypingKey(event);
            if (!tab && !typing) return;
            const field = fieldOf(event.currentTarget.ownerDocument, word.id);
            if (field === null) return;
            field.focus();
            if (tab && event.currentTarget.ownerDocument.activeElement === field) event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            // A tap scrolls Tweaks to the line's field without focusing it, so no keyboard comes up over the picture.
            chooseWord(word.id, pressedWith === 'touch');
            pressedWith = '';
          }}
        />
      ))}
    </>
  );
}

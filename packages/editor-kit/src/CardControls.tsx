/** The switches of a selected card: its artifact live in the page or as a card, and whether people may edit it there. */

import type { ComponentType } from 'react';
import { cardEditing, type CardEditing } from './card-in-use.ts';
import { ChromeButton, Tip, type ChromeButtonProps, type ChromeMark, type ChromeSide } from './chrome.tsx';

export interface CardControlsProps {
  /** The card shows its artifact live. */
  live: boolean;
  /** The linked artifact's type. */
  type: string | undefined;
  /** The card can offer people to edit there. */
  offersEdits: boolean;
  /** They may now. */
  editable: boolean | undefined;
  words: { page: string; card: string; edits: string; editing: Record<CardEditing, string> };
  disabled: boolean;
  /** Why they are disabled, in place of their tips. */
  reason?: string;
  /** The display switch has no tip without one. */
  displayTip?: string;
  side?: ChromeSide;
  /** The editor's own button, where it differs. */
  button?: ComponentType<ChromeButtonProps>;
  marks?: { display: ChromeMark; edits: ChromeMark };
  onDisplay(): void;
  onEdits(): void;
}

export function CardControls({ live, type, offersEdits, editable, words, disabled, reason, displayTip, side, button: Button = ChromeButton, marks, onDisplay, onEdits }: CardControlsProps) {
  const display = (
    <Button {...(marks ? { [marks.display]: '' } : {})} disabled={disabled} onClick={onDisplay}>
      {live ? words.card : words.page}
    </Button>
  );
  return (
    <>
      {displayTip === undefined ? display : <Tip side={side} label={reason ?? displayTip}>{display}</Tip>}
      {live && offersEdits ? (
        <Tip side={side} label={reason ?? words.editing[cardEditing(editable === true, type)]}>
          <Button {...(marks ? { [marks.edits]: '' } : {})} disabled={disabled} pressed={editable} onClick={onEdits}>
            {words.edits}
          </Button>
        </Tip>
      ) : null}
    </>
  );
}

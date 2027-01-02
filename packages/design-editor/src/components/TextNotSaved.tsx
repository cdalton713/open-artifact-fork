/**
 * What a "change not saved" toast holds when typed words could not be
 * written: the words (cut short, newest first), a button that copies them
 * all, and, while their text is there to edit, one that reopens it with
 * them.
 */

import { characterPrefix } from '../lib/character-limit.ts';
import { markOtherCopy } from '../services/own-copy.ts';
import { uiText } from '../i18n/locale.ts';
import { useState } from 'react';
import { writeClipboardText } from '@openartifactsai/editor-kit';
import { announce } from '../services/announce.ts';
import { session } from '../services/session.ts';
import { EDIT_AGAIN_FAILED } from '../services/text-edit.ts';

/** How much of the words the toast shows. */
const SHOWN_CHARS = 240;

/** The words as the toast shows them: at most {@link SHOWN_CHARS}, not ending inside a character pair. */
export function shownWords(words: string): string {
  if (words.length <= SHOWN_CHARS) return words;
  return `${characterPrefix(words, SHOWN_CHARS)}\u2026`;
}

const BUTTON = 'h-6 rounded-md border border-chrome-line px-2 text-[12px] font-medium text-chrome-fg hover:bg-chrome-hover';

export function TextNotSaved({ words, again }: { words: string[]; again?: () => boolean }) {
  const [status, setStatus] = useState<string | null>(null);
  const tell = (said: string) => {
    setStatus(said);
    announce(said);
  };
  const all = words.join('\n');
  return (
    <span className="flex flex-col gap-2">
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{shownWords([...words].reverse().join('\n'))}</span>
      {status !== null ? <span className="text-xs text-chrome-muted">{status}</span> : null}
      <span className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            markOtherCopy();
            writeClipboardText(all, session().shell).then(
              () => tell(uiText('Copied')),
              () => tell(uiText('Couldn\u2019t copy the text.')),
            );
          }}
        >
          {uiText("Copy text")}
        </button>
        {again ? (
          <button
            type="button"
            className={BUTTON}
            onClick={() => {
              if (again()) setStatus(null);
              else tell(EDIT_AGAIN_FAILED);
            }}
          >
            {uiText("Edit again")}
          </button>
        ) : null}
      </span>
    </span>
  );
}

import { createElement, type ReactElement } from 'react';
import { MenuCheckboxItem } from '@openartifactsai/ui';
import { filmComments, useComments } from '../comments/comments.ts';
import { MORE_GROUP, registerMoreItem } from '../transport/more.ts';
import { setLetterKeys, useLetterKeys } from './letter-keys.ts';
import { SINGLE_KEY_SHORTCUTS, letterKeysDescription } from './words.ts';

function LetterKeysRow(): ReactElement {
  const on = useLetterKeys((s) => s.on);
  const comments = useComments((s) => s.available) && filmComments.canComment();
  return (
    <>
      <MenuCheckboxItem checked={on} onCheckedChange={setLetterKeys}>
        {SINGLE_KEY_SHORTCUTS}
      </MenuCheckboxItem>
      <div className="-mt-1 pr-2 pb-1 pl-8 text-xs text-fg-subtle" data-letter-keys-description="">
        {letterKeysDescription(comments)}
      </div>
    </>
  );
}

/** The More menu's Single-key shortcuts check. */
export function registerLetterKeysRow(): () => void {
  return registerMoreItem({ id: 'letter-keys', group: MORE_GROUP.keys, order: 10, render: () => createElement(LetterKeysRow) });
}

/** Pasted and dropped words, read as typed ones are: a web address is a link, and signs around words are their look. */
import { inStartedFormula, NOT_TEXT } from '@openartifactsai/docs-core';
import type { Slice } from 'prosemirror-model';
import { type EditorState, Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { linkAddresses } from './addresses-in.ts';
import { drawSigns } from './signs-around.ts';

/** ProseMirror's own test for a plain paste: Shift held, and not Shift+Insert. */
export const plainPaste = (view: EditorView): boolean => {
  const input = (view as unknown as { input?: { shiftKey?: boolean; lastKeyCode?: number | null } }).input;
  return !!input?.shiftKey && input.lastKeyCode !== 45;
};

function takesLooks({ selection }: EditorState): boolean {
  const { parent, parentOffset } = selection.$from;
  return !parent.type.spec.code && !(parent.isTextblock && inStartedFormula(parent.textBetween(0, parentOffset, undefined, NOT_TEXT)));
}

export const readWords = (slice: Slice, suggesting: boolean): Slice => drawSigns(linkAddresses(slice, suggesting));

export function pastedWords(suggesting: () => boolean): Plugin {
  /** What comes in was copied or dragged out of a doc, where words with no look have none on purpose. */
  let fromDoc = false;
  const readSource = (data: DataTransfer | null) => {
    fromDoc = !!data?.getData('text/html').includes('data-pm-slice');
    return false;
  };
  return new Plugin({
    props: {
      handleDOMEvents: {
        paste: (_view, event) => readSource(event.clipboardData),
        drop: (_view, event) => readSource(event.dataTransfer),
      },
      transformPasted(slice, view) {
        if (fromDoc || !takesLooks(view.state)) return slice;
        return plainPaste(view) ? linkAddresses(slice, suggesting()) : readWords(slice, suggesting());
      },
    },
  });
}

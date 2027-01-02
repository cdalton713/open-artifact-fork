/** The dialog that sets a picture's alt text. */
import { Button, Dialog, cn, isComposingKey } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { type FocusEvent, type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { altDrafts } from '../editor/unsaved-drafts.ts';
import { findTarget, saveAltText } from './actions.ts';
import { ALT_MAX, cleanAlt } from './geometry.ts';
import { setImages, useImages } from './store.ts';

export function AltTextDialog(): ReactNode {
  const open = useImages(state => state.alt);
  const [text, setText] = useState('');
  const [shown, setShown] = useState<typeof open>(null);
  const caretPlaced = useRef<typeof open>(null);
  const draft = altDrafts.get(open?.draftKey ?? null);

  if (open !== shown) {
    setShown(open);
    setText(draft ?? open?.text ?? '');
  }

  const write = (next: string) => {
    setText(next);
    if (cleanAlt(next) === null || next === open?.text) altDrafts.drop(open?.draftKey ?? null);
    else altDrafts.keep(open?.draftKey ?? null, next);
  };
  /** `keepDraft`: a click outside only leaves the box, and what was typed waits for it to open again. */
  const close = (keepDraft = false) => {
    const target = useImages.getState().alt;
    if (!keepDraft) altDrafts.drop(target?.draftKey ?? null);
    setImages({ alt: null });
    if (target) findTarget(target)?.view.focus();
  };
  const placeCaret = ({ currentTarget: field }: FocusEvent<HTMLTextAreaElement>) => {
    if (caretPlaced.current === open) return;
    caretPlaced.current = open;
    if (draft === undefined) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);
  };
  const tooLong = [...text].length > ALT_MAX;
  const empty = cleanAlt(text) === null;
  const save = () => {
    if (!open || tooLong || empty) return;
    if (!saveAltText(open, text)) return;
    altDrafts.drop(open.draftKey);
    setImages({ alt: null });
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || isComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    save();
  };
  const hint = tooLong ? uiText('Alt text can be up to 2,048 characters.') : empty ? uiText('Add alt text to save.') : null;

  return (
    <Dialog
      open={!!open}
      onOpenChange={(next, reason) => (next ? undefined : close(reason === 'outside-press'))}
      title={uiText('Alt text')}
      description={uiText('Describe the image for people who can’t see it.')}
      footer={
        <>
          <Button onClick={() => close()}>{uiText('Cancel')}</Button>
          <Button variant="primary" disabled={tooLong || empty} onClick={save}>
            {uiText('Save')}
          </Button>
        </>
      }
    >
      <textarea
        autoFocus
        aria-label={uiText('Alt text')}
        aria-invalid={tooLong}
        aria-describedby="doc-alt-hint"
        className={cn(
          'block min-h-24 w-full resize-y rounded-control border border-line bg-surface-2 px-2 py-1.5 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent focus:bg-surface',
          tooLong && 'border-danger focus:border-danger',
        )}
        value={text}
        placeholder={uiText('A short description of the image')}
        onChange={event => write(event.target.value)}
        onFocus={placeCaret}
        onKeyDown={key}
      />
      <div id="doc-alt-hint" className={cn('mt-1.5 min-h-4 text-xs', tooLong ? 'text-danger' : 'text-fg-muted')} aria-live="polite">
        {hint}
      </div>
    </Dialog>
  );
}

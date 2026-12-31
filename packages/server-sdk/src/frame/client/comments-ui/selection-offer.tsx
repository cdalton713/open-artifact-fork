/** The offer to comment on the text a person selected in the page: a small card by the selection. */

import { CommentOffer } from '@openartifactsai/editor-kit/react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { SelectedText } from '../page/selection.ts';
import { offerPlace, type Size } from './offer-place.ts';

export interface SelectionOfferProps {
  /** Where the page says the selected text is; null for none. */
  text: SelectedText | null;
  view: Size;
  onComment(): void;
  onLeave(): void;
}

export function SelectionOffer({ text, view, onComment, onLeave }: SelectionOfferProps): ReactNode {
  /** The text the card is for while the person uses it: the page takes its word back once the focus moves here. */
  const [using, setUsing] = useState<SelectedText | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const shown = using ?? text;
  const open = shown !== null;
  useLayoutEffect(() => {
    const el = card.current;
    if (!open || !el) return;
    const sizes = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      setSize(width > 0 && height > 0 ? { width, height } : null);
    });
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [open]);
  if (!shown) return null;
  const done = (then: () => void) => (): void => {
    setUsing(null);
    then();
  };
  return (
    <div ref={card} className="frame-comments-offer" data-placed={size ? '' : undefined} style={size ? offerPlace(shown, size, view) : undefined}>
      <CommentOffer onComment={done(onComment)} onLeave={done(onLeave)} onUse={(on) => setUsing(on ? shown : null)} />
    </div>
  );
}

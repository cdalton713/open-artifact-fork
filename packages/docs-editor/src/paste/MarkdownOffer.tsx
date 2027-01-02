/** The question under pasted words that may be Markdown: format them, or leave them. */
import { cn } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { type ReactNode, useRef } from 'react';
import type { EditorView } from 'prosemirror-view';
import { useDocs } from '../app/store.ts';
import { useEditor } from '../editor/format.ts';
import { PLACED, usePlaceAt } from '../insert/placement.ts';
import { closeOffer, OFFER_POPUP, offerIn, takeOffer } from './offer.ts';

export function MarkdownOffer(): ReactNode {
  const view = useEditor(state => state.view);
  const state = useEditor(state => state.state);
  const writable = useDocs(state => state.writable);
  const offer = offerIn(state);
  return view && offer && writable ? <OfferPopup view={view} pos={offer.to} /> : null;
}

const CHOICE = 'flex h-8 w-full items-center rounded-[8px] px-2.5 text-left hover:bg-chrome-hover focus-visible:bg-chrome-hover';

function OfferPopup({ view, pos }: { view: EditorView; pos: number }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  usePlaceAt(view, pos, ref);
  const question = uiText('Looks like markdown — apply formatting?');
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={question}
      {...{ [OFFER_POPUP]: '' }}
      className={cn(PLACED, 'max-w-80 rounded-[12px] bg-chrome p-1.5 text-[14px] leading-5 text-chrome-fg shadow-chrome-popup forced-colors:border')}
      onMouseDown={event => event.preventDefault()}
    >
      <div className="px-2.5 py-1.5 text-chrome-muted">{question}</div>
      <button type="button" className={CHOICE} onClick={() => takeOffer(view)}>
        {uiText('Apply')}
      </button>
      <button type="button" className={CHOICE} onClick={() => closeOffer(view)}>
        {uiText('Dismiss')}
      </button>
    </div>
  );
}

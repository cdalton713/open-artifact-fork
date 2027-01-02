/** What a shown page says in its corner about the board: connected to it, or why it cannot be. */

import { Popover } from '@base-ui/react/popover';
import { watchPopupBack } from '@openartifactsai/ui';
import { Cable, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { uiText } from '../i18n/locale.ts';
import { CONNECTED_WORDS_MIN_WIDTH } from '../lib/link-connection.ts';

const TIP_DELAY_MS = 500;

/** An icon whose words open on hover, on focus and Return, or on a press. */
function Why({ name, words, tabIndex, children }: { name: string; words: readonly string[]; tabIndex: 0 | -1; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger type="button" className="wb-connected-why" aria-label={name} openOnHover delay={TIP_DELAY_MS} tabIndex={tabIndex}
        data-no-pan="" data-wb-chrome="" data-wb-connected-why=""
        onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={6} collisionPadding={8} className="z-[1000]">
          <Popover.Popup ref={watchPopupBack} aria-label={name} data-wb-chrome="" className="max-w-[min(18rem,calc(100vw-16px))] rounded-md bg-fg px-2 py-1.5 text-xs text-surface shadow-popup outline-none">
            {words.map(line => <span key={line} className="block">{line}</span>)}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** `tabIndex`: whether Tab reaches the icon, as it does while its card is selected. */
export function ConnectionMark({ apart, width, tabIndex }: { apart: boolean; width: number; tabIndex: 0 | -1 }) {
  const narrow = width < CONNECTED_WORDS_MIN_WIDTH;
  const title = apart ? uiText('Can\u2019t connect here') : uiText('Connected to this board');
  if (apart) {
    const why = uiText('This board may be open to people from outside, or have content from them.');
    return (
      <div className="wb-connected" data-wb-connected="apart" data-narrow={narrow || undefined}>
        <Why name={uiText('Why this artifact can\u2019t connect')} words={narrow ? [title, why] : [why]} tabIndex={tabIndex}><Info size={14} aria-hidden="true" /></Why>
        {!narrow && <span>{title}</span>}
      </div>
    );
  }
  return (
    <div className="wb-connected" data-wb-connected="" data-narrow={narrow || undefined}>
      {narrow ? <Why name={title} words={[title]} tabIndex={tabIndex}><Cable size={14} aria-hidden="true" /></Why> : <><Cable size={14} aria-hidden="true" /><span>{title}</span></>}
    </div>
  );
}

/** "Add an artifact": the artifact picker over the Media button, for the slide on stage. */

import { uiText } from '../i18n/locale.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Dialog } from '@openartifactsai/ui';
import { ArtifactPicker, type ArtifactPickerProps } from '@openartifactsai/editor-kit/react';
import { stageDestination } from '../lib/focus-landing.ts';
import { artifactSource, insertArtifact, lastPointed } from '../services/linked-artifacts.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';

export function ArtifactDialog({ onClose }: { onClose: () => void }): ReactNode {
  const [button] = useState(() => document.querySelector<HTMLElement>('[data-open-artifacts-media]'));
  const [openedByKey] = useState(() => !lastPointed());
  const [source] = useState(artifactSource);
  const input = useRef<HTMLInputElement>(null);
  const picked = useRef(false);

  // The button goes with the toolbar, when another view or a read-only deck takes its place.
  const mode = useView((s) => s.mode);
  const readOnly = useDeck((s) => s.readOnly);
  useEffect(() => {
    if (button && !button.isConnected) onClose();
  }, [button, mode, readOnly, onClose]);

  const pick: ArtifactPickerProps['onPick'] = (choice, by) => {
    picked.current = true;
    onClose();
    insertArtifact(choice.href, by, choice.type);
  };
  const finalFocus = (): HTMLElement | undefined => (openedByKey && !picked.current && button?.isConnected ? button : stageDestination());
  const picker = <ArtifactPicker source={source} inputRef={input} onPick={pick} />;

  if (!button) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()} title={uiText('Add an artifact')} initialFocus={input} finalFocus={finalFocus}>
        {picker}
      </Dialog>
    );
  }
  return (
    <Popover.Root open modal onOpenChange={(open) => !open && onClose()}>
      <Popover.Portal>
        <Popover.Positioner anchor={button} side="top" sideOffset={6} collisionPadding={8} className="z-[1000]">
          <Popover.Popup
            aria-label={uiText('Add an artifact')}
            initialFocus={input}
            finalFocus={finalFocus}
            className="w-[328px] max-w-[calc(100vw-16px)] rounded-[14px] bg-chrome p-1.5 font-control text-chrome-fg shadow-chrome-popup outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-100 motion-reduce:transition-none data-[side=top]:min-h-[320px] data-[starting-style]:scale-95 data-[starting-style]:opacity-0"
          >
            {picker}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

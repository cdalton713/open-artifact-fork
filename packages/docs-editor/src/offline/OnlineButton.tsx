import { TipButton } from '@openartifactsai/editor-kit/react';
import { useFocusReturn } from '@openartifactsai/ui';
import type { ComponentProps, ReactNode } from 'react';

/** A button that is off for as long as there is a reason in `held`, which is then its tip. */
export function OnlineButton({ held, tip, disabled, ...rest }: Omit<ComponentProps<typeof TipButton>, 'ref'> & { held: string | undefined }): ReactNode {
  const kept = useFocusReturn<HTMLButtonElement>(!!held);
  // A tip loses its button when that turns off under it: the button starts anew, and gets its focus back.
  return <TipButton key={held ? 'off' : 'on'} ref={kept} tip={held ?? tip} disabled={disabled || !!held} {...rest} />;
}

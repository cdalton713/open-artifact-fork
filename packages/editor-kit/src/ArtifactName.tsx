/** A linked artifact by its type's icon and its name: as a button that opens it, and as a label. */

import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@openartifactsai/ui';
import { ArtifactTypeIcon } from './artifact-icons.tsx';
import { ChromeButton } from './chrome.tsx';

export interface ArtifactNameProps {
  /** The artifact's type; not known yet: undefined. */
  type: string | undefined;
  name: string;
  className?: string;
}

export function ArtifactName({ type, name, className }: ArtifactNameProps): ReactNode {
  return (
    <span className={cn('flex min-w-0 max-w-60 items-center gap-1.5', className)}>
      <ArtifactTypeIcon type={type} />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function ArtifactNameButton({ onOpen, ...name }: ArtifactNameProps & { onOpen(): void }): ReactNode {
  return (
    <ChromeButton role="link" title={name.name} onClick={onOpen}>
      <ArtifactName {...name} />
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
    </ChromeButton>
  );
}

import type { ReactElement } from 'react';
import { Button } from '@openartifactsai/ui';
import { REQUEST_ACCESS_LABEL } from './sheet-card.ts';

/** Opens the Sheet's own page, where access to it is asked for. */
export function RequestAccessButton({ url }: { url: string }): ReactElement {
  return (
    <Button size="sm" onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}>
      {REQUEST_ACCESS_LABEL}
    </Button>
  );
}

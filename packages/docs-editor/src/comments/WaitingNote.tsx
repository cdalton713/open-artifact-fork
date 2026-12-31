/** Under words that wait for the connection: they will post. */
import { CloudOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { WILL_POST } from './kept.ts';

export function WaitingNote(): ReactNode {
  return (
    <span className="mt-1 flex items-center gap-1 text-[12px] text-chrome-muted" data-testid="will-post">
      <CloudOff aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.75} />
      {WILL_POST}
    </span>
  );
}

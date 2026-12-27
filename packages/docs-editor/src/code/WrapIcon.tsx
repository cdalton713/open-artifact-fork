/** The lines of a code block: turned back at the edge, or running on past it. */
import type { ReactNode } from 'react';

export function WrapIcon({ wraps }: { wraps: boolean }): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={wraps ? 'M20 4v16M4 8h7.5a4 4 0 0 1 0 8H5m3.5-3.5L5 16l3.5 3.5' : 'M12 4v3.5M12 16.5V20M3.5 12h17M17 8.5l3.5 3.5-3.5 3.5'} />
    </svg>
  );
}

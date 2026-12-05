/** A small rounded label (a trashed artifact's type, a site type's facts). */

import type { ReactNode } from 'react';

/** A small rounded label. */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-2 px-2 py-px text-xs text-fg-muted">{children}</span>;
}

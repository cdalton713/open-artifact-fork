/** The small slide on a start or "Change layout" card, as tall as a 16:9 one in a narrower deck. */

import type { ReactNode } from 'react';
import type { LayoutId } from '@openartifactsai/slides-core';
import { cn } from '@openartifactsai/ui';
import { cardSlideShare } from '../lib/start-layouts.ts';
import { useDeck } from '../state/deck.ts';
import { LayoutPreview } from './Dialogs.tsx';

export function StartCardSlide({ layout, className }: { layout: LayoutId; className?: string }): ReactNode {
  // The share follows the deck's size.
  useDeck((s) => s.index.size);
  return (
    <span aria-hidden="true" className={cn('mx-auto block overflow-hidden rounded-[4px] ring-1 ring-line', className)} style={{ width: `${cardSlideShare() * 100}%` }}>
      <LayoutPreview layout={layout} />
    </span>
  );
}

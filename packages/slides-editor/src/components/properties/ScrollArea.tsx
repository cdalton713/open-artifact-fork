/** A scrolling column whose scrollbar floats over its edge, so what it holds is as wide whether or not it scrolls. */

import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area';
import type { ReactNode } from 'react';
import { cn } from '@openartifactsai/ui';

export interface ScrollAreaProps {
  /** Classes of the area itself. */
  className?: string;
  /** Classes of the part that scrolls. */
  scrollerClassName?: string;
  /** The height the area scrolls from, in pixels. */
  maxHeight?: number;
  children: ReactNode;
}

/** The bar is 8px with its margin: keep controls that far from the right edge. */
export function ScrollArea({ className, scrollerClassName, maxHeight, children }: ScrollAreaProps): ReactNode {
  return (
    <BaseScrollArea.Root className={cn('relative min-w-0', className)}>
      <BaseScrollArea.Viewport tabIndex={-1} className={cn('outline-none [scrollbar-width:none]', scrollerClassName)} style={{ overflow: 'hidden auto', maxHeight }}>
        <BaseScrollArea.Content style={{ minWidth: 0 }}>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar className="pointer-events-none z-10 flex w-2 py-0.5 pr-0.5 opacity-0 transition-opacity delay-300 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[hovering]:delay-0 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100 data-[scrolling]:delay-0">
        <BaseScrollArea.Thumb className="w-full rounded-full bg-chrome-fg/25 hover:bg-chrome-fg/40 forced-colors:bg-[CanvasText]" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  );
}

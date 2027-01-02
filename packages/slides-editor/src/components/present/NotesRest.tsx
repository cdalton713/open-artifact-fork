import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { cn } from '@openartifactsai/ui';

const LINE_PX = 40;
const SCROLL: Record<string, (box: Element) => number> = {
  ArrowUp: (box) => box.scrollTop - LINE_PX,
  ArrowDown: (box) => box.scrollTop + LINE_PX,
  Home: () => 0,
  End: (box) => box.scrollHeight,
};

const scrollable = (part: Element): boolean => part.scrollHeight > part.clientHeight + 1 && getComputedStyle(part).overflowY !== 'visible';

/**
 * Holds the notes of a show. Escape while writing leaves the focus on them:
 * the arrows, Home and End then scroll notes that do not fit instead of
 * turning the slide.
 */
export function NotesRest({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }): ReactNode {
  const leaveWriting = (event: KeyboardEvent<HTMLDivElement>): void => {
    const rest = event.currentTarget;
    if (event.key !== 'Escape' || event.target === rest) return;
    const page = rest.ownerDocument;
    setTimeout(() => {
      if (page.activeElement === page.body) rest.focus({ preventScroll: true });
    });
  };
  const scroll = (event: KeyboardEvent<HTMLDivElement>): void => {
    const to = SCROLL[event.key];
    if (event.target !== event.currentTarget || !to || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const box = [...event.currentTarget.querySelectorAll('*')].find(scrollable);
    if (!box) return;
    event.preventDefault();
    box.scrollTo({ top: to(box) });
  };
  return (
    <div tabIndex={-1} data-notes-rest="" className={cn('focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', className)} style={style} onKeyDownCapture={leaveWriting} onKeyDown={scroll}>
      {children}
    </div>
  );
}

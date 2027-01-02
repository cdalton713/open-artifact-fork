/**
 * The page in a narrow place (narrow.ts): whether it is narrow, for what it shows (`useNarrow`), and the bar a dialog
 * that takes the whole panel opens with (`PanelBar`: back, its name, a mark such as Official).
 */
import { createContext, useContext, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import type { Translate } from '../i18n.ts';
import { Icon } from '../look.tsx';
import { isNarrow } from '../narrow.ts';

/** Back, a chevron pointing left. */
export const BACK_ICON = 'M10 3.5 5.5 8l4.5 4.5';

const NarrowContext = createContext(false);

/** The page is narrow: what it shows (its dialogs) lays itself out for a side panel. */
export const NarrowProvider = NarrowContext.Provider;

/** Whether the page around is narrow. */
export const useNarrow = (): boolean => useContext(NarrowContext);

/** Whether the element `ref` holds is narrow, measured before the first paint and again whenever its width changes. */
export function useNarrowBox(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => setNarrow(isNarrow(box.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

/** A whole-panel dialog's bar: back (what closes it), its name, and a mark beside the name. */
export function PanelBar({ title, onBack, t, mark, testId }: { title: string; onBack(): void; t: Translate; mark?: ReactNode; testId?: string }) {
  return (
    <header className="oa-pbar" data-testid={testId}>
      <button type="button" className="oa-tool" data-panel-back="true" data-testid="panel-back" aria-label={t('narrow.back')} title={t('narrow.back')} onClick={onBack}>
        <Icon d={BACK_ICON} size={18} />
      </button>
      <h2 dir="auto">{title}</h2>
      {mark}
    </header>
  );
}

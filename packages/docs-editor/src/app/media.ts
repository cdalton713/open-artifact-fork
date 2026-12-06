import { useSyncExternalStore } from 'react';

/** A phone: a bar with only the tab instead of the page's cards and its foot toolbar, and comments rise from the foot of the screen. */
export const PHONE_QUERY = '(max-width: 480px) and (pointer: coarse)';

/** Wide enough for the tabs beside the text (Tailwind's `md`). */
export const MD_QUERY = '(min-width: 768px)';

export function useMedia(query: string, serverValue = false): boolean {
  return useSyncExternalStore(
    change => {
      const list = window.matchMedia(query);
      list.addEventListener('change', change);
      return () => list.removeEventListener('change', change);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

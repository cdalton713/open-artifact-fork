/** Whether what this tab copied is still the newest thing on the clipboard. */

import { createFreshness } from '../lib/replace-gate.ts';

export const ownFreshness = createFreshness({
  inFront: () => typeof document !== 'undefined' && document.visibilityState !== 'hidden' && document.hasFocus(),
  watch(check, drop) {
    const later = () => void setTimeout(check);
    const timer = setInterval(check, 1000);
    window.addEventListener('blur', later);
    document.addEventListener('visibilitychange', check);
    document.addEventListener('copy', drop, true);
    document.addEventListener('cut', drop, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener('blur', later);
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('copy', drop, true);
      document.removeEventListener('cut', drop, true);
    };
  },
});

/** Something else went on the clipboard (a link, a picture, words being edited). */
export const markOtherCopy = (): void => ownFreshness.other();

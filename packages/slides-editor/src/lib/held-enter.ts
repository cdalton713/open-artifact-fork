/** Enter held down in a form: it submits or switches once, however long it is held. */

interface HeldKey {
  key: string;
  repeat: boolean;
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

/** What tells a field where a held Enter starts one new line after another. */
interface FieldTarget {
  tagName?: string;
  isContentEditable?: boolean;
}

/** For the capture phase of a dialog's keys: only a field of several lines sees the repeats of a held Enter. */
export function dropHeldEnter(event: HeldKey): void {
  if (event.key !== 'Enter' || !event.repeat) return;
  const { tagName, isContentEditable } = (event.target ?? {}) as FieldTarget;
  if (isContentEditable || tagName === 'TEXTAREA') return;
  event.preventDefault();
  event.stopPropagation();
}

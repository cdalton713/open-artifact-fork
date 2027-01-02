/** How long a save has to stay stuck before the card says so. */
export const SAVE_NOTICE_DELAY_MS = 1000;

/**
 * Holds a notice back for a while. Reporting again before it shows only
 * changes what it will say; the wait is not started over.
 */
export function delayedNotice<T>(show: (value: T) => void, delay: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T;
  return {
    report(value: T): void {
      pending = value;
      timer ??= setTimeout(() => {
        timer = null;
        show(pending);
      }, delay);
    },
    cancel(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

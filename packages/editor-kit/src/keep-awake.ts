/** Keeps the display on while something plays (a show, a prototype), where the browser can. */

/** A lock the browser let go of sooner than this is not asked for again until the page shows again. */
const KEPT_MS = 1_000;

/** Whether this document's Permissions Policy allows requesting a screen wake lock. */
function wakeLockAllowed(page: Document | undefined): boolean {
  if (!page) return true;
  const doc = page as Document & {
    permissionsPolicy?: { allowsFeature?(feature: string): boolean };
    featurePolicy?: { allowsFeature?(feature: string): boolean };
  };
  const allowed = doc.permissionsPolicy?.allowsFeature?.('screen-wake-lock') ?? doc.featurePolicy?.allowsFeature?.('screen-wake-lock');
  return allowed !== false;
}

/** Returns the way to let the display sleep again. `view` is the window it plays in, when that is not this one. */
export function keepAwake(view?: Pick<Window, 'document' | 'navigator'>): () => void {
  const nav = view ? view.navigator : typeof navigator === 'undefined' ? undefined : navigator;
  const page = view ? view.document : typeof document === 'undefined' ? undefined : document;
  const api = (nav as { wakeLock?: WakeLock } | undefined)?.wakeLock;
  if (!api || !page || !wakeLockAllowed(page)) return () => {};
  let stopped = false;
  let asking = false;
  let lock: WakeLockSentinel | null = null;

  const ask = async (): Promise<void> => {
    if (stopped || asking || lock || page.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await api.request('screen');
      if (stopped) {
        void got.release().catch(() => undefined);
        return;
      }
      const since = performance.now();
      lock = got;
      got.addEventListener('release', () => {
        lock = null;
        if (performance.now() - since > KEPT_MS) void ask();
      }, { once: true });
    } catch {
      // Not allowed here, or the battery is low: the display follows its own settings.
    } finally {
      asking = false;
    }
  };

  const shown = (): void => void ask();
  page.addEventListener('visibilitychange', shown);
  void ask();
  return () => {
    stopped = true;
    page.removeEventListener('visibilitychange', shown);
    void lock?.release().catch(() => undefined);
    lock = null;
  };
}

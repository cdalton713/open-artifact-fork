/**
 * Safari can hang or crash on a page that is taken away while its MutationObservers still have changes to hear of, as
 * when a new version takes its place. There every observer the page started is stopped as it goes.
 */

/** Before the page's own scripts make an observer. */
export function stopObserversOnLeave(): void {
  // Safari alone has the event of its trackpad gestures.
  if (!('GestureEvent' in window)) return;
  const gone = new AbortController();
  const started = new WeakSet<MutationObserver>();
  const { observe } = MutationObserver.prototype;
  MutationObserver.prototype.observe = function (this: MutationObserver, ...what: Parameters<MutationObserver['observe']>): void {
    if (gone.signal.aborted) return;
    observe.apply(this, what);
    if (started.has(this)) return;
    started.add(this);
    // Held weakly: one the page dropped is not kept for this.
    const observer = new WeakRef(this);
    gone.signal.addEventListener('abort', () => observer.deref()?.disconnect(), { once: true });
  };
  // Only once it leaves for good: a listener for `unload` from the start would keep the page out of the Back button's memory.
  window.addEventListener('pagehide', (ev) => {
    if (!ev.persisted) window.addEventListener('unload', () => gone.abort(), { once: true });
  });
}

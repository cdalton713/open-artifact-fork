/**
 * Scrolling boxes the keyboard can get to. Chromium lets Tab stop at a box that scrolls and holds nothing to focus;
 * Safari does not, so there the box is made a tab stop for as long as it is one of those.
 */

const SOONEST_MS = 250;
/** A look at the whole page may take this share of the time, at most: 1 part in 20. */
const REST_PER_LOOK = 20;

/** Runs `look` some time after it is asked for, once however often that is, and less often the longer it takes. */
export function unhurried(look: () => void): () => void {
  let waiting = false;
  let rest = SOONEST_MS;
  return () => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => {
      waiting = false;
      const from = Date.now();
      look();
      rest = Math.max(SOONEST_MS, REST_PER_LOOK * (Date.now() - from));
    }, rest);
  };
}

/** `focusable`: what can take the focus by itself. */
export function stopAtScrollers(focusable: string, scrolls: (el: Element) => boolean): void {
  // Every browser on WebKit says so, on a phone too.
  if (!navigator.vendor.startsWith('Apple')) return;
  const ours = new Set<Element>();
  const inTheWay = (box: Element): boolean =>
    [...box.querySelectorAll(focusable)].some((el) => !ours.has(el) && !el.getAttribute('tabindex')?.startsWith('-'));
  const wanted = (el: Element): boolean => {
    if (!ours.has(el) && el.matches(focusable)) return false;
    return scrolls(el) && !el.closest('[contenteditable]:not([contenteditable=false])') && !inTheWay(el);
  };
  const letGo = (box: Element): void => {
    box.removeAttribute('tabindex');
    ours.delete(box);
  };
  const look = (): void => {
    for (const el of document.body?.getElementsByTagName('*') ?? []) {
      const stop = wanted(el);
      if (stop && !ours.has(el)) {
        el.setAttribute('tabindex', '0');
        ours.add(el);
      }
      // While the person is in it, it stays one.
      if (!stop && ours.has(el) && el !== document.activeElement) letGo(el);
    }
    for (const box of ours) if (!box.isConnected) letGo(box);
    changes.takeRecords();
  };
  const later = unhurried(look);
  const changes = new MutationObserver((records) => {
    // A tabindex the page sets is the page's from then on.
    for (const { attributeName, target } of records) if (attributeName === 'tabindex') ours.delete(target as Element);
    later();
  });
  changes.observe(document, { subtree: true, childList: true, attributeFilter: ['class', 'hidden', 'open', 'style', 'tabindex'] });
  new ResizeObserver(later).observe(document.documentElement);
  document.addEventListener('load', later, true);
  void document.fonts?.ready.then(later, () => {});
  later();
}

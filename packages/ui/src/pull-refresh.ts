/**
 * On an Android phone, swiping down on an open popup would pull the page to refresh it. While any popup is open the
 * page's root carries {@link PULL_HELD_ATTRIBUTE}, which `styles.css` turns into a page that cannot be pulled.
 */
import { onAndroid, type NavigatorLike } from './android.ts';

export const PULL_HELD_ATTRIBUTE = 'data-pull-held';
/** The swipe that closes the last popup is still going on: the page is held this much longer. */
export const PULL_RELEASE_MS = 500;

/** The parts of a window {@link holdPull} uses. */
export interface PullWindow {
  readonly navigator: NavigatorLike;
  readonly parent: unknown;
  readonly document: { readonly documentElement: { toggleAttribute(name: string, force: boolean): boolean } };
  matchMedia(query: string): { readonly matches: boolean };
  requestAnimationFrame(run: () => void): number;
  setTimeout(run: () => void, ms: number): number;
}

/** How many popups are open in each window. */
const open = new WeakMap<PullWindow, number>();

const canPull = (view: PullWindow): boolean =>
  onAndroid(view.navigator) && view.parent === view && view.matchMedia('(pointer: coarse), (hover: none)').matches;

/** Call as a popup opens; the function returned, as it closes. Undefined where the page cannot be pulled. */
export function holdPull(view: PullWindow): (() => void) | undefined {
  if (!canPull(view)) return undefined;
  const count = (by: number): void => {
    open.set(view, (open.get(view) ?? 0) + by);
  };
  const show = (): void => {
    view.document.documentElement.toggleAttribute(PULL_HELD_ATTRIBUTE, (open.get(view) ?? 0) > 0);
  };
  let closed = false;
  count(1);
  // Held only once the popup is drawn: changing the root's style while it opens would lay the page out twice.
  view.requestAnimationFrame(() => view.requestAnimationFrame(show));
  return () => {
    if (closed) return;
    closed = true;
    view.setTimeout(() => {
      count(-1);
      show();
    }, PULL_RELEASE_MS);
  };
}

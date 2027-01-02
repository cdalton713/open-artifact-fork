/**
 * A page whose frame is as tall as it is has nothing to scroll: the page around it does. What takes the person to a
 * place in this page then has the page around go there, which a browser does for `scrollIntoView` and for nothing else.
 */

import { goThrough } from './browser-calls.ts';
import { isRecord } from './frame.ts';

/** Where to take the person: an element, or a height of this page, px. */
type Place = Element | number;

/** The height a call of `scroll` or `scrollTo` asks for; null when it leaves it. */
export function heightAsked(args: unknown[]): number | null {
  const [first, second] = args;
  const top = args.length > 1 ? second : isRecord(first) ? first.top : null;
  return typeof top === 'number' && !Number.isNaN(top) ? top : null;
}

/** `personActs`: only then does the page around move. `readsPosition`: the page read how far it is scrolled since the person last used it. */
export function movesPageAround(personActs: () => boolean, readsPosition: () => boolean): void {
  /** Stands at a height of the page while the page around goes to it. */
  const point = document.createElement('i');
  Object.assign(point.style, { position: 'absolute', left: '0', width: '1px', height: '1px' });

  function show(place: Place, block: ScrollLogicalPosition): void {
    if (typeof place !== 'number') return place.scrollIntoView({ block });
    point.style.top = `${place}px`;
    document.documentElement.append(point);
    point.scrollIntoView({ block });
    point.remove();
  }

  /** What to show as soon as the frame is as tall as the page, which may take its next change of size. */
  let next: Element | null = null;
  function take(place: Place, block: ScrollLogicalPosition): boolean {
    const hasOwnScroll = document.scrollingElement === null || document.scrollingElement.scrollHeight > innerHeight + 1;
    if (hasOwnScroll || !personActs()) return false;
    show(place, block);
    return true;
  }

  for (const method of ['scroll', 'scrollTo']) {
    goThrough(window, method, (browser, _, args) => {
      browser(...args);
      const height = heightAsked(args);
      // A page that kept its position and goes back to it is at 0 all along.
      if (height === null || (height <= 0 && readsPosition())) return;
      const line = Math.min(Math.max(height, 0), innerHeight - 1);
      take(line, line > 0 && line < innerHeight - 1 ? 'start' : 'nearest');
    });
  }

  const takeToFragment = (): void => {
    const target = document.querySelector(':target');
    if (target) take(target, 'start');
  };
  addEventListener('hashchange', takeToFragment);
  // A link to where the address already is changes nothing the page could hear of, and one to the top names no element.
  addEventListener('click', (ev) => {
    const [pressed] = ev.composedPath();
    const link = pressed instanceof Element ? pressed.closest<HTMLAnchorElement>('a[href*="#"]') : null;
    if (!link || ev.defaultPrevented || link.pathname + link.search !== location.pathname + location.search || link.origin !== origin) return;
    if (link.hash === '' || link.hash === '#top') take(0, 'nearest');
    else if (link.hash === location.hash) takeToFragment();
  });

  // A dialog gives the focus back to what opened it as it closes; the page may be let go only a moment later.
  const takeToFocus = (): void => {
    if (next && take(next, 'nearest')) next = null;
  };
  document.addEventListener(
    'close',
    () => {
      const { activeElement } = document;
      next = activeElement === document.body ? null : activeElement;
      takeToFocus();
    },
    true,
  );
  addEventListener('resize', takeToFocus);
}

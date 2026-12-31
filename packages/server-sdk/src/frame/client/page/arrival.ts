/**
 * Arriving at the place the page's address names when the browser alone does not get there: the place is in a closed
 * panel, or the address names it in words that are no id on the page.
 */

import { fragmentTarget, hasFragment, loaded } from './frame.ts';
import { showPart } from './parts.ts';
import { bringToTop, onShow, reveal, sized, whenShown } from './reveal.ts';

/** How long before the page's parts are searched, and again when it had no such part: it may still be drawing. */
const LOOK_AFTER_MS = 250;
/** How long after its fragment was set what the page draws is its answer to that. */
const ANSWER_MS = 100;

/** Opens the panel that hides the element the address names, and goes to it. */
async function openFragmentTarget(): Promise<void> {
  await sized();
  const target = fragmentTarget();
  if (!target || onShow(target) || !reveal(target)) return;
  // The page may draw the element anew as it opens the panel.
  whenShown(
    () => fragmentTarget() ?? target,
    (el) => el && bringToTop(el),
  );
}

/** The fragment that the page drew something for when it was sent there: such a page is a router, with views of its own. */
let answered: string | null = null;
function noteAnswer(): void {
  if (document.readyState !== 'complete') return;
  const onDrawn = new MutationObserver(() => {
    answered = location.hash;
    onDrawn.disconnect();
  });
  onDrawn.observe(document, { childList: true, subtree: true });
  setTimeout(() => onDrawn.disconnect(), ANSWER_MS);
}

let latest = 0;
/** After the address was given `fragment` from outside: where nothing has that id, it may be a part's name. */
export async function arriveAt(fragment: string): Promise<void> {
  const turn = ++latest;
  const wanted = (): boolean => turn === latest;
  noteAnswer();
  await loaded;
  await sized();
  for (let looks = 0; looks < 2; looks++) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_AFTER_MS));
    if (!wanted() || answered === location.hash || location.hash.slice(1) !== fragment || !hasFragment()) return;
    if (fragmentTarget()) return openFragmentTarget();
    if (document.getElementsByName(fragment).length > 0 || showPart(fragment, wanted)) return;
  }
}

/** Called once, by client/page.ts, in the shell's own frame. */
export function followFragment(): void {
  // After the page's own listeners: one that opens the panel itself leaves nothing to do.
  addEventListener('hashchange', () => setTimeout(() => void openFragmentTarget(), 0));
  void loaded.then(() => setTimeout(() => void openFragmentTarget(), 0));
}

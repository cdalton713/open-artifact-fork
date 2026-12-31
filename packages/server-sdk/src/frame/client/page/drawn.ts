/** Tells the shell when this page has something to look at, so that it takes the last version's place without a blank between. */

import { loaded, nextFrame, parsed, post } from './frame.ts';

/** A page that has drawn nothing this long after its document was read may be meant to be empty. */
const BLANK_MS = 1000;

const painted = (): Promise<void> =>
  new Promise((done) => {
    try {
      const watch = new PerformanceObserver((list) => {
        if (list.getEntriesByName('first-contentful-paint').length) done();
      });
      watch.observe({ type: 'paint', buffered: true });
    } catch {
      // a browser that does not report it: the page's load ends the wait
    }
  });

/** Drawn: the document is read (its place and its boxes are back by then), and something of it is on the screen. */
export function tellWhenDrawn(): void {
  let told = false;
  const tell = (): void => {
    if (!told) post({ __frame_drawn: true });
    told = true;
  };
  const blank = new Promise<void>((done) => void parsed.then(() => setTimeout(done, BLANK_MS)));
  void Promise.all([parsed, Promise.race([painted(), loaded, blank])]).then(() => {
    // The frame that shows what was put back; a hidden page has none.
    if (document.hidden) tell();
    else nextFrame(tell);
  });
}

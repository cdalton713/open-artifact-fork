/**
 * The page laid out for paper.
 *
 * Loaded by client/page.ts the first time the shell prints. Messages: `__frame_chrome_cmd` with `cmd: "export"`,
 * `format: "print"` and a `request` lays the page out and answers `__frame_print_ready {request, h, page, bleed?}`: the
 * height of the print and of one sheet, and whether it goes to the edge of the paper. With `plain` the browser breaks the
 * page over the paper it has; the page answers `{request, narrow: true, landscape?}` first, and the shell makes the frame
 * as wide as that paper. `__frame_print_done {printed}` puts the page back.
 */

import type { Fields } from './page/frame.ts';
import type { ModuleStart } from './page/modules.ts';
import type { PrintRecords } from './page/print-pass.ts';
import { askForLight, backToDark, hasFadesSafariSpoils, paintGround } from './print/light.ts';
import { PaperLayout } from './print/layout.ts';
import { LONGEST_SHEET, PAPER_HEIGHT, type PrintSize } from './print/paper.ts';
import { paperWish, printColorsText } from './print/rules.ts';
import { chooseSlideshow, type Slideshow } from './print/slideshow.ts';

/** How often the page is looked at while it settles for print. */
const LOOK_MS = 250;
/** How long it may keep changing before it prints. The shell waits three seconds for a plain print. */
const SETTLE_LIMIT_MS = 50_000;
const PLAIN_SETTLE_LIMIT_MS = 2_300;

const isDarkSystem = (): boolean => matchMedia('(prefers-color-scheme: dark)').matches;
const hasLoadingPictures = (): boolean => [...document.images].some((image) => !image.complete);

class PagePrint {
  #send: ModuleStart['send'];
  #records: PrintRecords;
  #layout: PaperLayout;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** What `afterprint` says (its `detail`): whether the sheets went to the print dialog. */
  #sentToPrint = false;
  /** The deck, until its slides are laid out. */
  #slideshow: Slideshow | null = null;

  constructor({ send, ...records }: ModuleStart & PrintRecords) {
    this.#send = send;
    this.#records = records;
    this.#layout = new PaperLayout(records);
  }

  start(request: string, isPlain: boolean): void {
    this.#putBack(false);
    const { drawings, transitions } = this.#records;
    if (isPlain && drawings.canvases.length > 0) {
      // A layout for paper resizes the canvas, and with that clears what was drawn on it.
      drawings.keep(false);
      this.#send({ __frame_print_ready: true, request, h: 0, page: 0 });
      return;
    }
    const layout = this.#layout;
    // A page with colours of its own for paper is printed with them, and with grounds as the browser is set to.
    const keepsColors = !isPlain || !(printColorsText() || hasFadesSafariSpoils());
    layout.prepare(keepsColors, () => {
      if (this.#slideshow) dispatchEvent(new Event('beforeprint'));
      dispatchEvent(new CustomEvent('afterprint', { detail: this.#sentToPrint }));
    });
    // Nothing on the page can be pressed or typed into while it settles.
    const { body, documentElement: root } = document;
    const wasInert = body.inert;
    const letGo = (): void => void (body.inert = wasInert);
    body.inert = true;
    layout.changes.add(letGo);

    const { theme } = root.dataset;
    layout.paper = { isPlain: false, height: PAPER_HEIGHT.portrait };
    if (isPlain) {
      const colors = askForLight(layout.changes);
      this.#slideshow = chooseSlideshow({ height: layout.windowHeight, medium: 'print', colors }, (animation) => transitions.isSlow(animation));
      const wish = paperWish();
      const isLandscape = this.#slideshow !== null || wish.landscape;
      layout.paper = { isPlain, colors, height: isLandscape ? PAPER_HEIGHT.landscape : PAPER_HEIGHT.portrait, isMarginless: wish.marginless };
      this.#send({ __frame_print_ready: true, request, narrow: true, ...(isLandscape && { landscape: true }) });
    }
    const hasLeftDark = keepsColors && theme !== root.dataset.theme && (theme === 'dark' || isDarkSystem());
    const isBusy = (): boolean => document.querySelector('[aria-busy=true]') !== null || (hasLeftDark && backToDark(theme === 'dark'));

    const giveUpAt = performance.now() + (isPlain ? PLAIN_SETTLE_LIMIT_MS : SETTLE_LIMIT_MS);
    const isLate = (): boolean => performance.now() >= giveUpAt;
    const answer = (size: PrintSize): void => {
      clearInterval(this.#timer);
      this.#timer = setTimeout(() => {
        letGo();
        this.#send({ __frame_print_ready: true, request, ...size });
        layout.give(size.h);
        this.#sentToPrint = true;
        layout.changes.listen(window, 'pointerdown', () => this.#putBack(true), { capture: true });
      }, LOOK_MS);
    };
    /** The deck printed slide by slide. False: it can not be. */
    const answerWithSlides = (show: Slideshow): boolean => {
      const page = layout.laySlides(show, Math.min(layout.windowHeight, PAPER_HEIGHT.landscape), LONGEST_SHEET);
      this.#slideshow = null;
      if (page === 0) return false;
      clearInterval(this.#timer);
      const size: PrintSize = { h: root.scrollHeight, page, ...(layout.paper.isPlain && layout.paper.isMarginless && { bleed: true }) };
      dispatchEvent(new Event('beforeprint'));
      const answerOnceLoaded = (): void => {
        if (hasLoadingPictures() && !isLate()) this.#timer = setTimeout(answerOnceLoaded, LOOK_MS);
        else answer(size);
      };
      answerOnceLoaded();
      return true;
    };

    let hasBegun = !isPlain;
    let lastHeight = -1;
    const look = (): void => {
      if (this.#slideshow) {
        if (layout.onScreen(isBusy) && !isLate()) return;
        if (answerWithSlides(this.#slideshow)) return;
      }
      if (!hasBegun) {
        hasBegun = true;
        layout.begin();
        return;
      }
      layout.lay();
      const height = isBusy() ? -1 : root.scrollHeight;
      const isStill = height !== -1 && height === lastHeight && !layout.isChartDue;
      lastHeight = height;
      if (!isStill && !isLate()) return;
      const size = layout.cut(isLate());
      if (isPlain && keepsColors) paintGround(size.h, layout.changes);
      answer(size);
    };
    // For a plain print the shell first makes the frame as wide as the paper.
    if (!isPlain) layout.begin();
    this.#timer = setInterval(look, LOOK_MS);
  }

  /** The print is over. */
  end(hasPrinted: boolean): void {
    this.#putBack(hasPrinted);
    this.#records.drawings.end();
  }

  #putBack(hasPrinted: boolean): void {
    clearInterval(this.#timer);
    this.#sentToPrint = hasPrinted;
    this.#layout.undo();
    this.#slideshow = null;
  }
}

const w: Window & {
  /** Set by client/page.ts while it waits for this script. */
  __openArtifactsPrint?: (start: (env: ModuleStart & PrintRecords) => (message: Fields) => void) => void;
} = window;
w.__openArtifactsPrint?.((env) => {
  const print = new PagePrint(env);
  return (message) => {
    if (message.__frame_print_done === true) print.end(message.printed === true);
    else if (typeof message.request === 'string') print.start(message.request, message.plain === true);
  };
});

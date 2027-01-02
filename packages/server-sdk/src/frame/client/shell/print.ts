/**
 * Prints the page: the browser prints this document with nothing on it but the page's frame, as tall as the page is on
 * paper.
 *
 * The page lays itself out first (client/print.ts) and answers `__frame_print_ready`. The shell's own print (`plain`)
 * goes over the paper the browser has: the page first asks for a frame as wide as that paper, and when it is not laid out
 * in time it is printed as it stands. A page that declares `print` among its formats is printed as wide as it is on
 * screen, and the shell waits for it. `__frame_print_done {printed}` tells the page that it can go back to the screen.
 */

type Fields = Record<string, unknown>;

/** How long the page has to lay itself out for paper. */
const READY_MS = 60_000;
const PLAIN_READY_MS = 3000;
/** Tallest page that is printed, in CSS pixels, and the most sheets: more, and the browser does not get to the end. */
const MAX_HEIGHT = 500_000;
const MAX_SHEETS = 500;
/** Letter paper, in CSS pixels, and the margin around the page on it. */
const PAPER_WIDTH = { portrait: 816, landscape: 1056 } as const;
const PAPER_MARGIN = 32;
/** `print()` that returns sooner had no dialog. */
const DIALOG_MS = 500;
/** How long a dialog has to open once `print()` returned: Safari opens it then. */
const OPENING_MS = 1000;
/** Chrome and Firefox print nothing while the document loads. */
const LOADING_MS = 60_000;
const LOADING_LOOK_MS = 250;

/** How the paper of the shell's own print lies. */
interface Paper {
  isLandscape: boolean;
}

const finite = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const frameRule = (declarations: string): string => `#stage iframe[data-printing]{${declarations}}`;
const paperWidth = (paper: Paper): number => PAPER_WIDTH[paper.isLandscape ? 'landscape' : 'portrait'];
/** The frame is as wide as the paper, on screen while the page lays itself out and in the print. */
const paperWidthRule = (paper: Paper): string => frameRule(`width:${paperWidth(paper)}px!important;margin-inline:auto!important`);

/** `@page` for a page of this height, cut in sheets of `sheet`. `paper`: for the shell's own print. */
function pageRule(size: { width: number; height: number; sheet: number }, isMarginless: boolean, paper: Paper | undefined): string {
  const margin = isMarginless ? 0 : PAPER_MARGIN;
  // In one piece, the page goes over the paper that is in the printer.
  if (paper && size.sheet >= size.height) return `${paper.isLandscape ? '@page{size:landscape}' : ''}${isMarginless ? '@page{margin:0}' : ''}`;
  return `@page{size:${size.width + 2 * margin}px ${Math.ceil(size.sheet) + 2 * margin}px;margin:${margin}px}`;
}

/** The rules that print the page on its sheets, from its `__frame_print_ready`. Null when that says no size. */
export function sheetRules(answer: Fields, frameWidth: number, paper?: Paper): string | null {
  const height = Math.min(Math.ceil(finite(answer.h)), MAX_HEIGHT);
  const sheet = Math.min(Math.max(finite(answer.page), height / MAX_SHEETS), height);
  const width = paper ? paperWidth(paper) : Math.ceil(frameWidth);
  if (!(width > 0) || !(sheet > 0)) return null;
  // A pixel less than the page: rounding would put an empty sheet after it.
  return `${pageRule({ width, height, sheet }, paper !== undefined && answer.bleed === true, paper)}@media print{#stage iframe:not([data-printing]){display:none}${frameRule(`display:block;height:${height - 1}px!important`)}}`;
}

/** How high the frame is in a print from the browser's menu, from the height the page says it has. 0: it says none. */
export function printedHeight(said: unknown, frameHeight: number): number {
  const height = Math.round(finite(said));
  return height > 0 ? Math.min(Math.max(height, frameHeight), MAX_HEIGHT) : 0;
}

/** How a print ended. `declined`: also by the shell, which has told the person why. `blocked`: this browser, or the frame the shell is in, opens no print dialog. */
export type PrintEnd = 'done' | 'declined' | 'failed' | 'blocked';

/** The page's frame, as far as a print goes. */
interface PrintedFrame {
  readonly dataset: DOMStringMap;
  getBoundingClientRect(): { width: number };
}

/** What a print needs of the shell. */
export interface PrintHost {
  /** Null while there is none. */
  frame(): PrintedFrame | null;
  toPage(message: Fields): void;
  /** Sends the page a command (`__frame_chrome_cmd`). */
  command(command: Fields): void;
  /** Whether the person may export, as of now. */
  mayExport(): Promise<boolean>;
  /** The print dialog is open: the person has what they asked for. */
  opened(request: string): void;
  ended(request: string, how: PrintEnd): void;
}

interface PrintJob {
  request: string;
  frame: PrintedFrame;
  /** Set for the shell's own print. */
  paper?: Paper;
  style: HTMLStyleElement;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The page was told to go back to the screen. */
  isReleased: boolean;
  /** Nothing is waited for but the print dialog. */
  isPrinting: boolean;
  /** The print dialog has opened. */
  hasOpened: boolean;
  dialog: AbortController;
}

async function untilLoaded(): Promise<void> {
  const giveUpAt = performance.now() + LOADING_MS;
  while (document.readyState !== 'complete' && / (Chrome|Firefox)\//.test(navigator.userAgent) && performance.now() < giveUpAt) {
    await new Promise((resolve) => setTimeout(resolve, LOADING_LOOK_MS));
  }
}

export class FramePrint {
  #host: PrintHost;
  #job: PrintJob | null = null;

  constructor(host: PrintHost) {
    this.#host = host;
  }

  /** The page is still laying itself out: another print has to wait. */
  get isBusy(): boolean {
    return this.#job !== null && !this.#job.isPrinting;
  }

  has(request: unknown): boolean {
    return this.#job !== null && this.#job.request === request;
  }

  /** Asks the page to lay itself out for paper. `declared`: its own `print` format, with what else the command says. */
  start(request: string, declared?: Fields): void {
    this.end(false, 'done');
    const frame = this.#host.frame();
    if (!frame) return this.#host.ended(request, 'failed');
    const style = document.createElement('style');
    document.head.append(style);
    const timer = declared ? setTimeout(() => this.end(false, 'failed'), READY_MS) : setTimeout(() => void this.#print(null), PLAIN_READY_MS);
    this.#job = { request, frame, style, timer, isReleased: false, isPrinting: false, hasOpened: false, dialog: new AbortController(), ...(!declared && { paper: { isLandscape: false } }) };
    this.#host.command({ ...(declared ?? { plain: true }), cmd: 'export', format: 'print', request, sender: 'viewer' });
  }

  /** The page's `__frame_print_ready`: it wants a frame as wide as paper (`narrow`), or is laid out. */
  answered(message: Fields): void {
    const job = this.#job;
    if (!job || job.isPrinting || job.request !== message.request) return;
    if (message.narrow !== true) return void this.#print(message);
    if (!job.paper) return;
    job.paper = { isLandscape: message.landscape === true };
    job.frame.dataset.printing = '';
    job.style.textContent = paperWidthRule(job.paper);
  }

  /** The print is over, or did not come to be: the page goes back to the screen. */
  end(hasPrinted: boolean, how: PrintEnd): void {
    const job = this.#job;
    if (!job) return;
    this.#job = null;
    clearTimeout(job.timer);
    job.dialog.abort();
    this.#release(job, hasPrinted);
    // From the dialog on, what becomes of the page is no matter of the print.
    this.#host.ended(job.request, job.hasOpened ? 'done' : how);
  }

  #release(job: PrintJob, hasPrinted: boolean): void {
    if (job.isReleased) return;
    job.isReleased = true;
    job.style.remove();
    delete job.frame.dataset.printing;
    this.#host.toPage({ __frame_print_done: true, printed: hasPrinted });
  }

  /** Prints the page on the sheets it answered. The shell's own print does without: the page as it stands. */
  async #print(answer: Fields | null): Promise<void> {
    const job = this.#job;
    if (!job) return;
    clearTimeout(job.timer);
    job.isPrinting = true;
    const { frame, paper, style } = job;
    const mayExport = await this.#host.mayExport();
    if (job !== this.#job) return;
    const rules = answer && sheetRules(answer, frame.getBoundingClientRect().width, paper);
    if (!mayExport) return this.end(false, 'declined');
    if (!(rules || paper)) return this.end(false, 'failed');
    if (rules) {
      frame.dataset.printing = '';
      style.textContent = rules + (paper ? paperWidthRule(paper) : '');
    } else {
      this.#release(job, false);
    }
    await untilLoaded();
    if (job !== this.#job) return;
    this.#openDialog(job);
    // The dialog has its picture of the page: on screen the frame is as wide as it was.
    if (rules && paper) style.textContent = `${rules}@media print{${paperWidthRule(paper)}}`;
  }

  /** In some apps, and in a frame that may open no dialogs, `print()` does nothing and does not say so. */
  #openDialog(job: PrintJob): void {
    const { signal } = job.dialog;
    const onOpen = (): void => {
      job.hasOpened = true;
      this.#host.opened(job.request);
    };
    addEventListener('beforeprint', onOpen, { signal, once: true });
    addEventListener('afterprint', () => this.end(true, 'done'), { signal });
    const calledAt = performance.now();
    let hasStayed = false;
    try {
      window.print();
      hasStayed = performance.now() - calledAt > DIALOG_MS;
    } catch {
      // this frame may not print
    }
    setTimeout(() => {
      if (job === this.#job && !job.hasOpened) this.end(hasStayed, hasStayed ? 'done' : 'blocked');
    }, OPENING_MS);
  }
}

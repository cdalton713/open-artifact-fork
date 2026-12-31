/**
 * A page opened at a place of its artifact (`#…`) says when that place is not there, so the page or card showing it
 * can say so instead of showing somewhere else, and says when it is there again.
 */

/** How long a place must stay missing before it is reported: content still arriving may bring it. */
export const PART_MISSING_MS = 1000;
/** How long after the last key someone still counts as typing. */
const TYPING_MS = 1000;
const BUSY_AGAIN_MS = 250;

/** The address the page was opened at, before anything rewrote it. */
export const openedHash: string = typeof location === 'undefined' ? '' : location.hash;

export interface PartReportOptions {
  asked: string;
  /** Whether the place `hash` names is there now; `null` while nothing is loaded, or when it names no kind of place. */
  present(hash: string): boolean | null;
  /** Someone is typing or dragging in the page. */
  busy(): boolean;
  send(found: boolean): void;
  /** The place reported missing is there again: go to it. */
  arrive?(hash: string): void;
  later(run: () => void, ms: number): () => void;
}

export interface PartReport {
  /** The content changed. */
  check(): void;
  /** The address asks for another place. */
  ask(hash: string): void;
  stop(): void;
}

export function createPartReport(options: PartReportOptions): PartReport {
  let asked = options.asked;
  /** The address reported missing. */
  let missed: string | null = null;
  let cancel: (() => void) | null = null;

  const wait = (ms: number): void => {
    cancel = options.later(() => {
      cancel = null;
      if (options.present(asked) !== false) return;
      if (options.busy()) return wait(BUSY_AGAIN_MS);
      missed = asked;
      options.send(false);
    }, ms);
  };
  const settle = (): void => {
    cancel?.();
    cancel = null;
  };

  const check = (): void => {
    const here = asked ? options.present(asked) : null;
    if (here === false) {
      if (missed === null && !cancel) wait(PART_MISSING_MS);
      return;
    }
    settle();
    if (missed === null || (here === null && missed === asked)) return;
    missed = null;
    if (here) options.arrive?.(asked);
    options.send(true);
  };

  return {
    check,
    ask(hash) {
      if (hash === asked) return check();
      asked = hash;
      settle();
      check();
    },
    stop: settle,
  };
}

/** Hears from a live card's frame whether the part its address names is there; a new document counts as there. */
export function watchCardPart(frame: HTMLIFrameElement, url: string, changed: (found: boolean) => void): () => void {
  const origin = new URL(url).origin;
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const said = event.data as { openArtifacts?: unknown; found?: unknown } | null;
    if (said?.openArtifacts === 'embed_part' && typeof said.found === 'boolean') changed(said.found);
  };
  const onLoad = (): void => changed(true);
  window.addEventListener('message', onMessage);
  frame.addEventListener('load', onLoad);
  return () => {
    window.removeEventListener('message', onMessage);
    frame.removeEventListener('load', onLoad);
  };
}

/**
 * Hears from a live card's frame that Escape was pressed in its page and nothing there took it, once this window has the
 * keyboard back. Safari never gives it back from a page of another origin, so there the page keeps it and nothing is heard.
 */
export function watchCardEscape(frame: HTMLIFrameElement, url: string, pressed: () => void): () => void {
  const origin = new URL(url).origin;
  // A show in a window of its own frames its cards there.
  const view = frame.ownerDocument.defaultView ?? window;
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    if ((event.data as { openArtifacts?: unknown } | null)?.openArtifacts !== 'embed_escape' || navigator.vendor?.startsWith('Apple')) return;
    view.focus();
    pressed();
  };
  view.addEventListener('message', onMessage);
  return () => view.removeEventListener('message', onMessage);
}

/** Watches for someone at work in the page: a pointer held down, or keys just typed. */
export function watchOperating(target: EventTarget, now: () => number = () => Date.now()): { busy(): boolean; stop(): void } {
  let held = false;
  let composing = false;
  let typed = -Infinity;
  const listeners: [string, () => void][] = [
    ['pointerdown', () => { held = true; }],
    ['pointerup', () => { held = false; }],
    ['pointercancel', () => { held = false; }],
    ['blur', () => { held = false; }],
    ['keydown', () => { typed = now(); }],
    ['input', () => { typed = now(); }],
    ['compositionstart', () => { composing = true; }],
    ['compositionend', () => { composing = false; }],
  ];
  for (const [type, listener] of listeners) target.addEventListener(type, listener, true);
  return {
    busy: () => held || composing || now() - typed < TYPING_MS,
    stop: () => {
      for (const [type, listener] of listeners) target.removeEventListener(type, listener, true);
    },
  };
}

/**
 * Starts reporting for the running page: `subscribe` calls back when its content changes. Does nothing without a
 * Shell, or when the page is not framed.
 */
export function startPartReport(options: {
  shell: { embedPart?(found: boolean): void } | null | undefined;
  present(hash: string): boolean | null;
  subscribe(changed: () => void): () => void;
  arrive?(hash: string): void;
}): () => void {
  const { shell } = options;
  if (!shell || typeof window === 'undefined' || window.parent === window) return () => undefined;
  const operating = watchOperating(window);
  const report = createPartReport({
    asked: openedHash,
    present: options.present,
    busy: operating.busy,
    send: (found) => shell.embedPart?.(found),
    ...(options.arrive ? { arrive: options.arrive } : {}),
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const unsubscribe = options.subscribe(report.check);
  // The new address from the event: the editor's own listener may have rewritten the page's by now.
  const onHashChange = (event: HashChangeEvent): void => report.ask(new URL(event.newURL).hash);
  window.addEventListener('hashchange', onHashChange);
  report.check();
  return () => {
    report.stop();
    operating.stop();
    unsubscribe();
    window.removeEventListener('hashchange', onHashChange);
  };
}

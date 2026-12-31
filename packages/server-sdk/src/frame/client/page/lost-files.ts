/** The style sheets and pictures the page asked for while its server could not be reached, loaded once it answers again. */

/** How long after a failure the server is asked, doubled for each time it does not answer, up to the longest wait. */
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 8000;
/** The server may answer that it will not have it this many times before the page gives up. */
const MAX_REFUSALS = 3;

type PageFile = HTMLLinkElement | HTMLImageElement;

/** What can be loaded again with nothing run twice: a script is not. */
function fileOf(target: EventTarget | null): PageFile | null {
  if (target instanceof HTMLImageElement) return target;
  return target instanceof HTMLLinkElement && target.relList.contains('stylesheet') ? target : null;
}
const addressOf = (file: PageFile): string => (file instanceof HTMLImageElement ? file.currentSrc || file.src : file.href);

/** The server gave an answer for this address (an error page is one): the file is missing, not lost on the way. */
function wasAnswered(address: string): boolean {
  const timing = performance.getEntriesByName(address, 'resource').at(-1);
  return timing instanceof PerformanceResourceTiming && timing.responseStatus >= 400 && timing.responseStatus < 500;
}

/** Has the browser load `file` again: it does when the address is taken away and given back. */
function loadAgain(file: PageFile): void {
  const attributes = file instanceof HTMLImageElement ? ['srcset', 'src'] : ['href'];
  const values = attributes.map((name) => file.getAttribute(name));
  for (const name of attributes) file.removeAttribute(name);
  attributes.forEach((name, i) => values[i] !== null && file.setAttribute(name, values[i]!));
}

/** The status the page's own server answers with; 0 for no answer. */
const askServer = (): Promise<number> =>
  fetch(location.pathname, { method: 'HEAD', cache: 'no-store' }).then(
    ({ status }) => status,
    () => 0,
  );

/** Listens for files of the page's own server that fail to load, and loads them once it is back. */
export function loadLostFilesAgain(ask: () => Promise<number> = askServer): void {
  const lost = new Map<PageFile, string>();
  let wait = FIRST_WAIT_MS;
  let refusals = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const askLater = (): void => {
    clearTimeout(timer);
    // Not every page of a server that comes back asks at the same moment.
    if (lost.size) timer = setTimeout(() => void askNow(), wait * (1 + Math.random()));
  };
  const askNow = async (): Promise<void> => {
    // Asked when the person comes back to it.
    if (document.hidden) return;
    const status = await ask();
    if (status >= 200 && status < 300) {
      const files = [...lost];
      lost.clear();
      wait = FIRST_WAIT_MS;
      refusals = 0;
      for (const [file, address] of files) {
        const shows = file instanceof HTMLImageElement && file.naturalWidth > 0;
        if (file.isConnected && !shows && addressOf(file) === address) loadAgain(file);
      }
    } else if (status === 410 || (status >= 300 && status < 500 && ++refusals > MAX_REFUSALS)) {
      lost.clear();
    } else {
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
      askLater();
    }
  };
  const askSoon = (): void => {
    wait = FIRST_WAIT_MS;
    askLater();
  };

  addEventListener(
    'error',
    (ev) => {
      const file = fileOf(ev.target);
      const address = file ? addressOf(file) : '';
      if (!file || !address.startsWith(`${location.origin}/`) || wasAnswered(address)) return;
      const first = !lost.size;
      lost.set(file, address);
      if (first) askLater();
    },
    true,
  );
  addEventListener('online', askSoon);
  document.addEventListener('visibilitychange', askSoon);
}

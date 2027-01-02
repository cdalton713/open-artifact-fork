/** Reading a file an export needs over a connection that may drop it or hold it back. */

/** Statuses that say the server or the way to it had a moment: worth one more try. */
const TRY_AGAIN = new Set([408, 425, 429, 500, 502, 503, 504]);
/** How long a request may take before another is sent beside it, ms. */
const SLOW_AFTER = 8_000;
/** How long the file may take in all, ms. */
const TIME_LIMIT = 12_000;
/** The least time worth starting another request for, ms. */
const TIME_TO_TRY = 2_000;

/** The answer with all of its body, so that a file that stops halfway is as slow as one that never starts. */
async function received(response: Response): Promise<Response> {
  return response.body ? new Response(await response.blob(), response) : response;
}

/**
 * `fetch` that sends the request once more, past the browser's cache, after a dropped connection or a status in
 * {@link TRY_AGAIN}, or beside the first one when that is slow: the first good answer counts, and the other request is
 * stopped. A missing file, a second failure or an aborted request is the answer.
 */
export function fetchRetrying(url: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<Response> {
  const { signal } = init;
  const started = Date.now();
  const requests: AbortController[] = [];
  let open = 0;
  let refused: Response | undefined;
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void): void => {
      clearTimeout(slow);
      clearTimeout(limit);
      signal?.removeEventListener('abort', stop);
      settle();
      for (const request of requests) request.abort();
    };
    const stop = (): void => {
      for (const request of requests) request.abort(signal!.reason);
    };
    const failed = (settle: () => void): void => {
      open -= 1;
      if (!signal?.aborted && requests.length === 1 && Date.now() - started <= TIME_LIMIT - TIME_TO_TRY) send('reload');
      else if (open === 0) finish(settle);
    };
    const send = (cache: RequestCache | undefined): void => {
      const request = new AbortController();
      requests.push(request);
      open += 1;
      if (signal?.aborted) request.abort(signal.reason);
      fetcher(url, { ...init, ...(cache ? { cache } : {}), signal: request.signal })
        .then(received)
        .then(
          (response) => {
            if (!TRY_AGAIN.has(response.status) || signal?.aborted) return finish(() => resolve(response));
            refused = response;
            failed(() => resolve(response));
          },
          (error: unknown) => failed(() => (refused && !signal?.aborted ? resolve(refused) : reject(error))),
        );
    };
    const slow = setTimeout(() => requests.length === 1 && send('no-store'), SLOW_AFTER);
    const limit = setTimeout(() => finish(() => reject(new DOMException('The file took too long to arrive.', 'TimeoutError'))), TIME_LIMIT);
    signal?.addEventListener('abort', stop, { once: true });
    send(undefined);
  });
}

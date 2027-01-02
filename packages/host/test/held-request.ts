/**
 * Requests of a client that can leave. A `Request` hears the signal it was made with only while something holds it:
 * once Node collects it, an abort no longer reaches `request.signal`, even for a stream that still listens there. The
 * server holds the request until it has answered; a fixture that hands it over and returns must hold it itself.
 */

const held = new WeakMap<AbortSignal, Request[]>();

/** `new Request(url, init)`, held for as long as its `init.signal` is. */
export function heldRequest(url: string | URL, init: RequestInit = {}): Request {
  const request = new Request(url, init);
  if (init.signal) held.set(init.signal, [...(held.get(init.signal) ?? []), request]);
  return request;
}

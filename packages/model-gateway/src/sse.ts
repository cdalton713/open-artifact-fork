/** A server-sent events reader over a fetch body, as the OpenAI- and Gemini-compatible streams send them. */

import { readSse as readSseEvents } from '@openartifactsai/protocol';

/** One event: its `event:` name (absent: a plain message) and its `data:` lines joined. */
export interface SseMessage {
  event?: string;
  data: string;
}

/**
 * The events of `body`, in order. `onChunk` runs on every chunk read (the idle timer). Ends when the body does; a body
 * that breaks mid-stream throws what the read threw. Stopping early cancels the body.
 *
 * An event the body ended in the middle of is dropped, as EventSource does; a complete one waiting for its blank line
 * is kept (some servers end without it).
 */
export async function* readSse(body: ReadableStream<Uint8Array>, onChunk?: () => void): AsyncGenerator<SseMessage> {
  for await (const { event, data } of readSseEvents(body, { atEnd: 'complete', onChunk })) yield event === undefined ? { data } : { event, data };
}

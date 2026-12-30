/**
 * Failures as the page sees them, and how a provider's failure becomes one.
 *
 * | Provider says                         | The page gets      |
 * | ------------------------------------- | ------------------ |
 * | 401 / 403, a key the endpoint refuses | `session_expired`  |
 * | 429                                   | `rate_limited`     |
 * | the context is too long, 413          | `prompt_too_large` |
 * | 400 / 422 otherwise                   | `invalid_request`  |
 * | 404 (usually: no such model)          | `upstream_error`, flagged {@link SampleFailure.modelNotFound} |
 * | 5xx, unreachable, a broken stream     | `upstream_error`   |
 */

import type { SampleError, SampleErrorCode } from '@openartifactsai/protocol';

/** A `sample` call's failure: what the page rejects with, plus what the gateway needs to decide. */
export class SampleFailure extends Error {
  readonly code: SampleErrorCode;
  /** What had streamed before the failure (the loop sets it; never on `refused`). */
  text?: string;
  /** The HTTP status the provider answered, when there was one. */
  readonly status?: number;
  /** The provider said the model does not exist: a page-named model falls back to its tier. */
  readonly modelNotFound?: boolean;
  /**
   * What the source said in its own words (a command line's standard error, a path): for the daemon's log and the
   * usage record's `detail` only. Never in {@link toJSON}, never sent to the page.
   */
  readonly detail?: string;

  constructor(code: SampleErrorCode, message: string, extra: { text?: string; status?: number; modelNotFound?: boolean; detail?: string } = {}) {
    super(message);
    this.name = 'SampleFailure';
    this.code = code;
    if (extra.text !== undefined) this.text = extra.text;
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.modelNotFound) this.modelNotFound = true;
    if (extra.detail) this.detail = extra.detail;
  }

  /** The wire form ({@link SampleError}). */
  toJSON(): SampleError {
    return { code: this.code, message: this.message, ...(this.text ? { text: this.text } : {}) };
  }
}

/** What stands for a key in a message: never the key, nor a piece of it. */
export const KEY_MASK = '[key]';

/** The shortest piece of a key that is taken out of a message (shorter ones are too common to mean the key). */
export const KEY_PIECE_MIN = 6;

/**
 * `text` with the key taken out: the whole key, and any piece of 6 or more characters from its start or its end (an
 * endpoint that echoes the key cut short, or masked in the middle). Text without the key comes back as it was.
 */
export function scrubKey(text: string, key: string | undefined): string {
  if (!key || key.length < KEY_PIECE_MIN || !text) return text;
  let out = text.split(key).join(KEY_MASK);
  for (let n = key.length - 1; n >= KEY_PIECE_MIN; n--) {
    const head = key.slice(0, n);
    const tail = key.slice(key.length - n);
    if (out.includes(head)) out = out.split(head).join(KEY_MASK);
    if (out.includes(tail)) out = out.split(tail).join(KEY_MASK);
  }
  return out;
}

/** A failure with the key taken out of its message and its detail (the same failure when neither held it). */
export function scrubFailure(failure: SampleFailure, key: string | undefined): SampleFailure {
  const message = scrubKey(failure.message, key);
  const detail = failure.detail === undefined ? undefined : scrubKey(failure.detail, key);
  if (message === failure.message && detail === failure.detail) return failure;
  return new SampleFailure(failure.code, message, {
    ...(failure.text !== undefined ? { text: failure.text } : {}),
    ...(failure.status !== undefined ? { status: failure.status } : {}),
    ...(failure.modelNotFound ? { modelNotFound: true } : {}),
    ...(detail ? { detail } : {}),
  });
}

/** What a page and the settings are told when the endpoint refuses the key: fixed words, never the endpoint's own. */
export const KEY_REFUSED_MESSAGE = 'refused the key. Check the key in the model settings.';

/** What they are told when this computer's key store does not give the key: nothing is sent in its place. */
export const KEY_STORE_MESSAGE = "this computer's key store did not give the key. Enter it again in the model settings.";

/** What they are told when the endpoint answers with a redirect, which is never followed (the key would go along). */
export const REDIRECT_MESSAGE = 'answered with a redirect, which Open Artifacts does not follow. Enter the final address of the endpoint in the model settings.';

/** The `fetch` options every request to a model source is sent with: a redirect is never followed. */
export const NO_REDIRECT = { redirect: 'manual' } as const satisfies RequestInit;

/** Whether a response is a redirect that was not followed (`redirect: 'manual'`: a 3xx here, an opaque one in a browser). */
export function isRedirect(response: Pick<Response, 'status' | 'type'>): boolean {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

/** Any thrown value → a {@link SampleFailure} (`upstream_error` unless it already is one). */
export function toSampleFailure(error: unknown): SampleFailure {
  if (error instanceof SampleFailure) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new SampleFailure('upstream_error', message || 'The model source failed.');
}

/** The cancellation every caller rejects with once its signal aborted. */
export function cancelled(text?: string): SampleFailure {
  return new SampleFailure('cancelled', 'The call was cancelled.', text ? { text } : {});
}

const CONTEXT_TOO_LONG = /context(?:[ _-]length| window)|too long|too many tokens|maximum (?:context|input|prompt)|exceeds? the (?:maximum|limit)|prompt is too large|input is too large|token limit/i;
const KEY_REFUSED = /api[ _-]?key|API_KEY_INVALID|unauthenticated|invalid authentication|permission denied/i;
const NO_SUCH_MODEL = /model\b[^.]*\b(?:not found|does not exist|not exist|unknown|is not supported|not available|unavailable)|no such model|unknown model|model_not_found|invalid model/i;

/**
 * The failure a provider's HTTP error answer means. `message` is the provider's own words (from its error body);
 * `label` names the source in the message.
 */
export function failureFromStatus(status: number, message: string, label: string): SampleFailure {
  const said = message ? `${label}: ${message}` : `${label} answered HTTP ${status}.`;
  // A refused key: fixed words (an endpoint's own may repeat the key).
  if (status === 401 || status === 403) return new SampleFailure('session_expired', `${label} ${KEY_REFUSED_MESSAGE}`, { status, ...(message ? { detail: message } : {}) });
  if (status === 429) return new SampleFailure('rate_limited', said, { status });
  if (status === 413) return new SampleFailure('prompt_too_large', said, { status });
  if (status === 404) return new SampleFailure('upstream_error', said, { status, modelNotFound: true });
  if (status === 400 || status === 422) {
    // Gemini answers a bad key with 400 INVALID_ARGUMENT.
    if (KEY_REFUSED.test(message) && /invalid|not valid|missing|expired/i.test(message)) return new SampleFailure('session_expired', `${label} ${KEY_REFUSED_MESSAGE}`, { status, detail: message });
    if (CONTEXT_TOO_LONG.test(message)) return new SampleFailure('prompt_too_large', said, { status });
    if (NO_SUCH_MODEL.test(message)) return new SampleFailure('upstream_error', said, { status, modelNotFound: true });
    return new SampleFailure('invalid_request', said, { status });
  }
  return new SampleFailure('upstream_error', said, { status });
}

/** The message in a provider's error body (`{error: {message}}`, `{error: "…"}`, `{message}`, or the text itself). */
export function errorMessageOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed; // Gemini may answer an array
    const value = first as { error?: unknown; message?: unknown } | null;
    if (value && typeof value.error === 'object' && value.error !== null) {
      const error = value.error as { message?: unknown; status?: unknown; details?: unknown };
      const reason = Array.isArray(error.details) ? error.details.map((d) => (d as { reason?: unknown })?.reason).find((r) => typeof r === 'string') : undefined;
      const parts = [typeof error.message === 'string' ? error.message : '', typeof reason === 'string' ? `(${reason})` : ''];
      const text = parts.filter(Boolean).join(' ');
      if (text) return text;
    }
    if (value && typeof value.error === 'string') return value.error;
    if (value && typeof value.message === 'string') return value.message;
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 500);
}

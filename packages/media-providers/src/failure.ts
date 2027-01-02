/**
 * Failures as a command source reports them (`{"error": {code, message}}`), how a vendor's HTTP answer becomes one, and
 * the key taken out of every message.
 *
 * | Vendor says                        | The command answers |
 * | ---------------------------------- | ------------------- |
 * | 401 / 403, a key it refuses        | `session_expired`, in fixed words (never the vendor's own) |
 * | 401 / 403 about the account's plan | `session_expired`, in the vendor's words (they say so) |
 * | 402 (the plan or the balance)      | `session_expired`, in the vendor's words |
 * | a task that failed (`failureFromTask`) | `refused` (sensitive, safety, policy, recitation, blocklist), `rate_limited` (quota), else `upstream_error` |
 * | 429                                | `rate_limited`      |
 * | 400 / 413 / 422                    | `invalid_request` (a blocked prompt or content: `refused`, in the vendor's words; a bad key: `session_expired`) |
 * | 404                                | `upstream_error`    |
 * | 5xx, a redirect, unreachable       | `upstream_error`    |
 */

import type { MediaErrorCode } from '@openartifactsai/protocol';

/** A media call's failure: a code of `MEDIA_ERROR_CODES` and developer-facing words. */
export class MediaFailure extends Error {
  readonly code: MediaErrorCode;
  /** The HTTP status the vendor answered, when there was one. */
  readonly status?: number;

  constructor(code: MediaErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'MediaFailure';
    this.code = code;
    if (status !== undefined) this.status = status;
  }

  /** A refused key, a request the source cannot do, or a stopped run: the same for every line, so a call stops there. */
  get stopsAll(): boolean {
    return this.code === 'session_expired' || this.code === 'unsupported' || this.code === 'cancelled';
  }

  toJSON(): { code: MediaErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }
}

/** What stands for a key in a message: never the key, nor a piece of it. */
export const KEY_MASK = '[key]';

/** The shortest piece of a key that is taken out of a message (shorter ones are too common to mean the key). */
export const KEY_PIECE_MIN = 6;

/**
 * `text` with the key taken out: the whole key, and any piece of 6 or more characters from its start or its end (a
 * vendor that echoes the key cut short, or masked in the middle). Text without the key comes back as it was.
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

/** Every string in a JSON value with the key taken out (a new value; the given one is left as it was). */
export function scrubDeep<T>(value: T, key: string | undefined): T {
  if (!key || key.length < KEY_PIECE_MIN) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrubKey(v, key);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, walk(inner)]));
    return v;
  };
  return walk(value) as T;
}

/** What a vendor that refuses the key is said to do: fixed words, never the vendor's own (they may repeat the key). */
export const KEY_REFUSED_MESSAGE = 'refused the key. Check the key of this source in Settings → Models.';

/** The failure when no key is set for a vendor that needs one. */
export function missingKey(label: string): MediaFailure {
  return new MediaFailure('session_expired', `${label}: no key is set for this source. Add the key in Settings → Models.`);
}

/** The message and code in a vendor's error body (`{error: {message, code}}`, `{detail: …}`, `{message}`, or the text). */
export function errorInfoOf(body: string): { message: string; code?: string } {
  const clip = (text: string): string => text.trim().slice(0, 500);
  try {
    const parsed = JSON.parse(body) as unknown;
    const first = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | null;
    if (first && typeof first === 'object') {
      const error = first.error;
      if (error && typeof error === 'object') {
        const e = error as Record<string, unknown>;
        const code = typeof e.code === 'string' ? e.code : typeof e.status === 'string' ? e.status : typeof e.type === 'string' ? e.type : undefined;
        if (typeof e.message === 'string' && e.message) return { message: clip(e.message), ...(code ? { code } : {}) };
      }
      if (typeof error === 'string' && error) return { message: clip(error) };
      const detail = first.detail;
      if (typeof detail === 'string' && detail) return { message: clip(detail) };
      if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
        const d = detail as Record<string, unknown>;
        const code = typeof d.status === 'string' ? d.status : typeof d.code === 'string' ? d.code : undefined;
        if (typeof d.message === 'string' && d.message) return { message: clip(d.message), ...(code ? { code } : {}) };
      }
      if (Array.isArray(detail)) {
        const said = detail.map((d) => (d && typeof d === 'object' ? (d as Record<string, unknown>).msg : undefined)).filter((m): m is string => typeof m === 'string');
        if (said.length) return { message: clip(said.join('; ')) };
      }
      if (typeof first.message === 'string' && first.message) return { message: clip(first.message) };
    }
  } catch {
    // not JSON
  }
  return { message: clip(body) };
}

const KEY_INVALID = /api[ _-]?key|API_KEY_INVALID|unauthenticated|invalid authentication/i;
/**
 * A code that says the vendor declined the content, not the request's shape: OpenAI's `moderation_blocked`, Gemini's
 * generation blocked codes (`safety`, `prohibited_content`, `recitation`, `blocklist`, `content_blocked`), ElevenLabs'
 * `bad_prompt` (a prompt with copyrighted or harmful material), Ark's `…SensitiveContentDetected`.
 */
const BLOCKED = /moderation|content[ _-]?policy|safety|blocked|sensitive|prohibited[ _-]?content|recitation|blocklist|bad[ _-]?prompt/i;
/** A refusal about the account's plan (a feature for paid plans), not the key. */
const PLAN = /\bpaid\b|subscription|subscribe|upgrade|payment[ _-]?required|\bplans?\b/i;

/**
 * The failure a vendor's HTTP error answer means. `body` is the answer's text; `label` names the source in the message.
 */
export function failureFromStatus(status: number, body: string, label: string): MediaFailure {
  const { message, code } = errorInfoOf(body);
  const said = message ? `${label}: ${message}` : `${label} answered HTTP ${status}.`;
  // A feature the account's plan lacks (ElevenLabs' Music API is for paid plans): the vendor's words, which say so.
  const aboutPlan = !!message && PLAN.test(`${code ?? ''} ${message}`) && !KEY_INVALID.test(message);
  if ((status === 401 || status === 403) && aboutPlan) return new MediaFailure('session_expired', said, status);
  // Payment Required: what the account pays for, never the key (ElevenLabs answers its Music API for a free plan so).
  if (status === 402) return new MediaFailure('session_expired', said, status);
  // A refused key: fixed words (a vendor's own may repeat the key).
  if (status === 401 || status === 403) return new MediaFailure('session_expired', `${label} ${KEY_REFUSED_MESSAGE}`, status);
  if (status === 429) return new MediaFailure('rate_limited', said, status);
  if (status === 400 || status === 413 || status === 422) {
    // Gemini answers a bad key with 400 INVALID_ARGUMENT, "API key not valid".
    if (KEY_INVALID.test(message) && /invalid|not valid|missing|expired/i.test(message)) return new MediaFailure('session_expired', `${label} ${KEY_REFUSED_MESSAGE}`, status);
    if ((code && BLOCKED.test(code)) || /safety system|content policy/i.test(message)) return new MediaFailure('refused', said, status);
    return new MediaFailure('invalid_request', said, status);
  }
  if (status === 404) return new MediaFailure('upstream_error', `${said}${message ? '' : ' Check the model and the address.'}`, status);
  return new MediaFailure('upstream_error', said, status);
}

/** The failure a run that was stopped ends with. */
export function cancelledFailure(label: string): MediaFailure {
  return new MediaFailure('cancelled', `${label}: the run was stopped.`);
}

const TASK_REFUSED = /sensitive|safety|unsafe|policy|moderation|blocked|recitation|blocklist/i;
const TASK_LIMITED = /quota|rate[ _.-]?limit|too many requests|throttl/i;

/**
 * The failure a vendor's task that ended badly means, from its error code and message: a prompt or picture it declined
 * (content, safety, policy, sensitive, recitation, a blocklist) is `refused`, a quota or rate limit `rate_limited`, anything else `upstream_error`.
 */
export function failureFromTask(code: string | undefined, message: string | undefined, label: string, fallback: string): MediaFailure {
  const said = message?.trim() ? `${label}: ${message.trim().slice(0, 500)}${code ? ` (${code})` : ''}` : `${label}: ${fallback}${code ? ` (${code})` : ''}`;
  if ((code && (TASK_REFUSED.test(code) || /content/i.test(code))) || (message && TASK_REFUSED.test(message))) return new MediaFailure('refused', said);
  if ((code && TASK_LIMITED.test(code)) || (message && TASK_LIMITED.test(message))) return new MediaFailure('rate_limited', said);
  return new MediaFailure('upstream_error', said);
}

/** Any thrown value → a {@link MediaFailure} (`upstream_error` unless it already is one). */
export function toMediaFailure(error: unknown, label: string): MediaFailure {
  if (error instanceof MediaFailure) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new MediaFailure('upstream_error', message ? `${label}: ${message}` : `${label} failed.`);
}

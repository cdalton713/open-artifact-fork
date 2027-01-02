/** Takes every secret and token the send service has seen out of what it says, logs and answers. */

import { KEY_MASK, scrubKey } from '@openartifactsai/model-gateway';

/** The shortest secret taken out: a shorter one is part of too many words. */
const SHORTEST = 4;
/** {@link scrubKey} leaves a key shorter than this alone. */
const SHORT = 6;
/** How many are remembered; the ones learned or used last stay. */
const MOST = 400;

export class SendScrubber {
  readonly #secrets = new Set<string>();

  learn(secret: string | undefined): void {
    if (!secret || secret.length < SHORTEST) return;
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      this.#secrets.delete(form);
      this.#secrets.add(form);
    }
    for (const oldest of this.#secrets) {
      if (this.#secrets.size <= MOST) break;
      this.#secrets.delete(oldest);
    }
  }

  text(text: string): string {
    let out = text;
    // The longest first: a short secret inside a long one would leave the rest of it.
    for (const secret of [...this.#secrets].sort((a, b) => b.length - a.length)) {
      out = secret.length < SHORT ? out.split(secret).join(KEY_MASK) : scrubKey(out, secret);
    }
    return out;
  }

  /**
   * Whether a whole secret is in `text`. For an address, which {@link text} would break: many a key starts with its
   * service's name, and so does the address of what was made there.
   */
  holds(text: string): boolean {
    return [...this.#secrets].some((secret) => text.includes(secret));
  }

  /** Every text in a JSON value. */
  value<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value), (_, field: unknown) => (typeof field === 'string' ? this.text(field) : field)) as T);
  }
}

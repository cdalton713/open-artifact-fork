/**
 * Names nobody can guess that are the same after the daemon started again: a page's address on its type server
 * (`OpenRequest.page`) and an app's hold on an open view (`harness-embed.ts`). Each is a keyed hash of what it stands
 * for, so nothing about a page or a view needs to be written down to know it again. The key is made once per home and
 * kept in a file only the person can read; whoever can read it can already read the daemon's own token beside it.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { files, readJson, writeJson } from './paths.ts';

let held: { file: string; key: Buffer } | null = null;

/** The home's key, made and kept on first use. One that cannot be kept lasts as long as this process. */
function homeKey(): Buffer {
  const file = files.homeKey();
  if (held?.file === file) return held.key;
  const kept = readJson<{ key?: unknown } | null>(file, null)?.key;
  let key: Buffer;
  if (typeof kept === 'string' && /^[0-9a-f]{64}$/.test(kept)) key = Buffer.from(kept, 'hex');
  else {
    key = randomBytes(32);
    try {
      writeJson(file, { key: key.toString('hex') }, 0o600);
    } catch {
      // A home that cannot be written: names last as long as this process, as they did before there was a key.
    }
  }
  held = { file, key };
  return key;
}

/** The name of `parts` for one use of the key (`purpose`): 32 hex digits. */
export function lastingName(purpose: 'page' | 'view', parts: readonly unknown[]): string {
  return createHmac('sha256', homeKey()).update(JSON.stringify([purpose, ...parts])).digest('hex').slice(0, 32);
}

/** Whether `name` is the {@link lastingName} of `parts`. */
export function isLastingName(name: string, purpose: 'page' | 'view', parts: readonly unknown[]): boolean {
  const own = Buffer.from(lastingName(purpose, parts));
  const given = Buffer.from(name);
  return given.length === own.length && timingSafeEqual(given, own);
}

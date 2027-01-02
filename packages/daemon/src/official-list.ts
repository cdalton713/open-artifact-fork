/**
 * The official marketplace's signed list on this computer (protocol `marketplace-signature.ts`): whether a list was
 * signed with one of the keys this version knows, and what the newest one said. `marketplaces.ts` reads the official
 * list only through {@link checkSignedList}.
 *
 * What the newest verified list said is kept in `<home>/official-templates.json`, apart from the marketplaces' caches
 * (which go when a marketplace is removed or added again): its number, so an older list put in its place is refused, and
 * the withdrawn versions, so a type installed from one stays off without the network ({@link withdrawnType}).
 */

import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  OFFICIAL_KEYS,
  OFFICIAL_MARKETPLACE,
  SIGNED_LIST_CONTEXT,
  listDigestText,
  parseSignedList,
  parseSignedPayload,
  type InstalledTypesIndex,
  type MarketplaceSource,
  type OfficialKey,
  type SignedListPayload,
  type WithdrawnTemplate,
} from '@openartifactsai/protocol';
import { onceAPass } from './one-pass.ts';
import { files, readJson, writeJson } from './paths.ts';

/**
 * The keys whose signature counts here: {@link OFFICIAL_KEYS}, or the JSON list in `OPEN_ARTIFACTS_OFFICIAL_KEYS` (the
 * text itself, or a file), for a mirror that signs its own list and for tests. An empty list turns the check off. One
 * that cannot be read is an error, never "no check".
 */
export function officialKeys(): readonly OfficialKey[] {
  const given = process.env.OPEN_ARTIFACTS_OFFICIAL_KEYS?.trim();
  if (!given) return OFFICIAL_KEYS;
  let value: unknown;
  try {
    value = JSON.parse(given.startsWith('[') ? given : readFileSync(given, 'utf8'));
  } catch (error) {
    throw new Error(`OPEN_ARTIFACTS_OFFICIAL_KEYS is not a list of keys: ${(error as Error).message}`);
  }
  const isKey = (k: Partial<OfficialKey> | null): k is OfficialKey => !!k && typeof k.id === 'string' && (k.alg === 'p256' || k.alg === 'ed25519') && typeof k.publicKey === 'string';
  if (!Array.isArray(value) || !value.every(isKey)) throw new Error('OPEN_ARTIFACTS_OFFICIAL_KEYS is not a list of { id, alg, publicKey }.');
  return value;
}

/** Whether the official list must be signed here. A list of keys that cannot be read means yes (and no list passes). */
export function officialListSigned(): boolean {
  try {
    return officialKeys().length > 0;
  } catch {
    return true;
  }
}

/** Whether `source` is the official repository's list, whatever the marketplace is called here and whatever its ref. */
export function isOfficialSource(source: MarketplaceSource): boolean {
  const official = OFFICIAL_MARKETPLACE.source as Extract<MarketplaceSource, { source: 'github' }>;
  return source.source === 'github' && source.repo.toLowerCase() === official.repo && (source.path ?? '') === (official.path ?? '');
}

/** sha256 of a list as its signature names it: of the JSON itself, not of how a file spaces it. */
export const listDigest = (value: unknown): string => createHash('sha256').update(listDigestText(value)).digest('hex');

/** Whether `sig` is `key`'s signature of the signed text whose payload is `payload`. */
export function signatureHolds(key: OfficialKey, payload: string, sig: string): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
    const text = Buffer.from(SIGNED_LIST_CONTEXT + payload);
    const bytes = Buffer.from(sig, 'base64');
    if (key.alg === 'ed25519') return publicKey.asymmetricKeyType === 'ed25519' && verify(null, text, publicKey, bytes);
    return publicKey.asymmetricKeyType === 'ec' && publicKey.asymmetricKeyDetails?.namedCurve === 'prime256v1' && verify('sha256', text, { key: publicKey, dsaEncoding: 'der' }, bytes);
  } catch {
    return false;
  }
}

/**
 * The payload of `value` (`marketplace.signed.json`, parsed), once a key of `keys` signed it. Throws an `Error` whose
 * message says what is wrong with it.
 */
export function checkSignedList(value: unknown, keys: readonly OfficialKey[] = officialKeys()): { payload: SignedListPayload; key: string } {
  const signed = parseSignedList(value);
  if (!signed) throw new Error('it is not a signed list this version reads');
  const by = signed.signatures.find((s) => keys.some((k) => k.id === s.key && signatureHolds(k, signed.payload, s.sig)));
  if (!by) throw new Error('none of the keys this version knows signed it');
  return { payload: parseSignedPayload(signed.payload), key: by.key };
}

/** What the newest verified list said, and what the person was told of its withdrawn versions. */
export interface OfficialState {
  /** The key that signed it. */
  key: string;
  sequence: number;
  signedAt: string;
  commit: string;
  withdrawn: WithdrawnTemplate[];
  /** By digest: withdrawn versions found here, and when; `put away` by the person since. */
  found: Record<string, { id: string; name: string; at: string; dismissed?: string }>;
}

const NOTHING: OfficialState = Object.freeze({ key: '', sequence: 0, signedAt: '', commit: '', withdrawn: [], found: {} }) as OfficialState;

/**
 * Whether a key of this id counts here now: one that was lost or stolen is taken out of {@link OFFICIAL_KEYS} by a
 * release. Yes while the keys cannot be read: what is kept is not thrown away for that.
 */
export function isOfficialKey(id: unknown): boolean {
  try {
    return officialKeys().some((k) => k.id === id);
  } catch {
    return true;
  }
}

/**
 * What is kept in `official-templates.json`; nothing seen yet when there is none, or while lists need no signature. Of a
 * list signed with a key that counts no more only what the person was told stays: whoever had the key chose its number,
 * and a high one would keep every later list out.
 */
export function officialState(): OfficialState {
  if (!officialListSigned()) return NOTHING;
  const kept = readJson<Partial<OfficialState> | null>(files.officialTemplates(), null);
  if (!kept || typeof kept !== 'object' || !Number.isSafeInteger(kept.sequence)) return NOTHING;
  const found = kept.found && typeof kept.found === 'object' ? kept.found : {};
  if (!isOfficialKey(kept.key)) return { ...NOTHING, found };
  return {
    key: String(kept.key ?? ''),
    sequence: kept.sequence!,
    signedAt: String(kept.signedAt ?? ''),
    commit: String(kept.commit ?? ''),
    withdrawn: Array.isArray(kept.withdrawn) ? kept.withdrawn.filter((w) => !!w && typeof w === 'object' && typeof w.digest === 'string' && typeof w.uid === 'string') : [],
    found,
  };
}

/**
 * Keeps what a verified list said, signed with `key`. Null, or why it is not kept: a newer one was read meanwhile (two
 * reads at once). What was told of a version that is withdrawn no more is forgotten, so it is told if it is again.
 */
export function keepSignedList(payload: SignedListPayload, key: string): string | null {
  const old = olderThanSeen(payload);
  if (old) return old;
  const found = Object.fromEntries(Object.entries(officialState().found).filter(([digest]) => payload.withdrawn.some((w) => w.digest === digest)));
  writeJson(files.officialTemplates(), { key, sequence: payload.sequence, signedAt: payload.signedAt, commit: payload.commit, withdrawn: payload.withdrawn, found } satisfies OfficialState);
  return null;
}

/** Changes what is kept of the withdrawn versions found here. */
export function keepFound(change: (found: OfficialState['found']) => void): void {
  const state = officialState();
  if (!state.sequence) return;
  const found = structuredClone(state.found);
  change(found);
  writeJson(files.officialTemplates(), { ...state, found } satisfies OfficialState);
}

/** Why `payload` is refused as an old list, or null: this computer has seen a newer one. */
export function olderThanSeen(payload: Pick<SignedListPayload, 'sequence' | 'signedAt'>): string | null {
  const seen = officialState();
  return payload.sequence < seen.sequence ? `it is an old list (number ${payload.sequence}, signed ${payload.signedAt}); number ${seen.sequence} was read here before` : null;
}

/** The withdrawal of a version of `uid` with this content digest, or null. */
export function withdrawnVersion(uid: string | null | undefined, digest: string | null | undefined, state: Pick<OfficialState, 'withdrawn'> = officialState()): WithdrawnTemplate | null {
  if (!uid || !digest) return null;
  return state.withdrawn.find((w) => w.uid === uid && w.digest === digest) ?? null;
}

/**
 * The installed types that are a withdrawn version, by id: whatever each was installed from (the marketplace, a file, the
 * repository's folder), and also when its files were changed here since: it is the version it was installed as.
 */
export function withdrawnTypes(): Map<string, WithdrawnTemplate> {
  return onceAPass(WITHDRAWN, 'installed', () => {
    const state = officialState();
    if (!state.withdrawn.length) return new Map<string, WithdrawnTemplate>();
    const installed = readJson<InstalledTypesIndex | null>(files.typesIndex(), null)?.types ?? {};
    return new Map(Object.entries(installed).flatMap(([type, entry]) => {
      const w = withdrawnVersion(entry?.uid, entry?.digest, state);
      return w ? [[type, w] as const] : [];
    }));
  });
}
const WITHDRAWN = {};

/** Why a withdrawn type is not used: a sentence for the person or the agent. */
export const withdrawnSentence = (w: WithdrawnTemplate, id: string = w.slug): string =>
  `The template ${id} ${w.version} was withdrawn by Open Artifacts and is not used here: ${w.reason}${w.url ? ` More at ${w.url}` : ''}`;

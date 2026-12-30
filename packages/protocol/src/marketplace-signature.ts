/**
 * The signature of the official marketplace's list: what a maintainer signed with a key that is on no server, so that
 * whoever gets into the repository, its CI or the website cannot put a template on anyone's computer.
 *
 * `marketplace.signed.json` ({@link SignedList}) is beside `marketplace.json` in the official repository. It holds a text,
 * the {@link SignedListPayload}, and signatures of that text. The payload names the commit whose list is meant, the
 * digests of `marketplace.json` and `marketplace.lock.json` at that commit, a number that only grows, and the versions
 * that were withdrawn ({@link WithdrawnTemplate}). The lock names every file by its sha256, so the one signature covers
 * every file of every template.
 *
 * A computer takes the list only when one of {@link OFFICIAL_KEYS} signed it and its number is not below the highest it
 * has seen (`official-list.ts` in the daemon). What is pushed to the repository after that commit changes nothing for
 * anyone until it is signed. `scripts/sign-templates.mjs` makes the keys and the signatures.
 *
 * Platform neutral: no Node or DOM APIs. The signatures are checked where there is cryptography.
 */

import { OFFICIAL_MARKETPLACE } from './marketplace.ts';

/** The signed file's name, beside the index. */
export const SIGNED_LIST_FILE = 'marketplace.signed.json';

/** What every signed text starts with (followed by the payload): a signature made for this is good for nothing else. */
export const SIGNED_LIST_CONTEXT = 'open-artifacts official templates v1\n';

/** Limits on the signed file. */
export const SIGNED_LIST_LIMITS = Object.freeze({
  bytes: 512 * 1024,
  signatures: 8,
  withdrawn: 500,
  reason: 500,
});

/**
 * A key whose signature counts. `p256`: ECDSA over SHA-256, the signature in DER (what a Mac's Secure Enclave and most
 * hardware keys make). `ed25519`: Ed25519. `publicKey` is the SubjectPublicKeyInfo in base64 DER.
 */
export interface OfficialKey {
  /** Its name, as the signature names it: `[a-z0-9-]`. */
  id: string;
  alg: 'p256' | 'ed25519';
  publicKey: string;
}

/**
 * The keys whose signature counts, any one of them: the one in use, one that takes over from it, and one kept offline
 * for when the first is lost. A key is taken out here to end its use; computers follow with the next version.
 *
 * While the list is empty, the official list is read as any other marketplace's: nothing is checked, and versions
 * cannot be withdrawn. Sign the published list with a key before a release adds it here (`docs/references/official-templates.md`).
 */
export const OFFICIAL_KEYS: readonly OfficialKey[] = Object.freeze([]);

/** `marketplace.signed.json`. */
export interface SignedList {
  schema: 1;
  /** {@link SignedListPayload} as JSON text: the text itself is signed (after {@link SIGNED_LIST_CONTEXT}), not a way to write it. */
  payload: string;
  signatures: Array<{ key: string; sig: string }>;
}

/** One version of a template that must not be used any more. */
export interface WithdrawnTemplate {
  uid: string;
  slug: string;
  version: string;
  /** Its content digest, as the lock gives it: a copy on a computer is this version when it was installed with this digest. */
  digest: string;
  /** ISO time it was withdrawn. */
  at: string;
  /** What is wrong with it and what someone who used it does now, in a sentence or two; by language in `reasons`. */
  reason: string;
  reasons?: Record<string, string>;
  /** An `https://` page that says more. */
  url?: string;
}

/** What is signed. */
export interface SignedListPayload {
  schema: 1;
  /** {@link OFFICIAL_MARKETPLACE}'s name and repository. */
  marketplace: string;
  repo: string;
  /** Grows by each signing: a list with a lower number than one seen before is an old one, and is refused. */
  sequence: number;
  signedAt: string;
  /** The commit of the repository the index, the lock and every file are read at. */
  commit: string;
  /** sha256 of {@link listDigestText} of `marketplace.json` and of `marketplace.lock.json` at that commit. */
  index: string;
  lock: string;
  withdrawn: WithdrawnTemplate[];
}

/** A list's text as its digest is taken: parsed and written again, so that a copy of the same JSON elsewhere agrees. */
export const listDigestText = (value: unknown): string => JSON.stringify(value);

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const KEY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
// eslint-disable-next-line no-control-regex
const oneLine = (value: string): string => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

/** The signed file read, or null when it is not one. Nothing of it is trusted before a signature was checked. */
export function parseSignedList(value: unknown): SignedList | null {
  if (!isObject(value) || value.schema !== 1 || typeof value.payload !== 'string' || !Array.isArray(value.signatures)) return null;
  if (value.signatures.length > SIGNED_LIST_LIMITS.signatures) return null;
  const signatures: SignedList['signatures'] = [];
  for (const item of value.signatures) {
    if (!isObject(item) || typeof item.key !== 'string' || !KEY_ID.test(item.key) || typeof item.sig !== 'string' || item.sig.length > 400 || !BASE64.test(item.sig)) return null;
    signatures.push({ key: item.key, sig: item.sig });
  }
  return { schema: 1, payload: value.payload, signatures };
}

function withdrawnOf(value: unknown): WithdrawnTemplate | null {
  if (!isObject(value)) return null;
  const { uid, slug, version, digest, at, reason, reasons, url } = value;
  if (typeof uid !== 'string' || !uid || uid.length > 64 || typeof slug !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(slug)) return null;
  if (typeof version !== 'string' || !version || version.length > 64 || typeof digest !== 'string' || !HEX64.test(digest) || !isTime(at)) return null;
  if (typeof reason !== 'string' || !oneLine(reason)) return null;
  const words: Record<string, string> = {};
  if (isObject(reasons)) {
    for (const [lang, text] of Object.entries(reasons)) if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang) && typeof text === 'string' && oneLine(text)) words[lang] = oneLine(text).slice(0, SIGNED_LIST_LIMITS.reason);
  }
  return {
    uid,
    slug,
    version,
    digest,
    at,
    reason: oneLine(reason).slice(0, SIGNED_LIST_LIMITS.reason),
    ...(Object.keys(words).length ? { reasons: words } : {}),
    ...(typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(url) && url.length <= 500 ? { url } : {}),
  };
}

/**
 * The payload of a signed file, checked: it is the official marketplace's, and complete. Throws an `Error` that says what
 * is wrong. A withdrawal that cannot be read fails the whole: one left out unseen would leave a bad version in use.
 */
export function parseSignedPayload(text: string): SignedListPayload {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('its payload is not JSON');
  }
  if (!isObject(value) || value.schema !== 1) throw new Error('its payload is not one this version reads ("schema": 1)');
  const { repo } = OFFICIAL_MARKETPLACE.source as { repo: string };
  if (value.marketplace !== OFFICIAL_MARKETPLACE.name || value.repo !== repo) throw new Error(`it is the list of ${String(value.marketplace)} (${String(value.repo)}), not of ${OFFICIAL_MARKETPLACE.name} (${repo})`);
  const { sequence, signedAt, commit, index, lock, withdrawn } = value;
  if (!Number.isSafeInteger(sequence) || (sequence as number) < 1) throw new Error('its "sequence" is not a number from 1');
  if (!isTime(signedAt)) throw new Error('its "signedAt" is not a time');
  if (typeof commit !== 'string' || !COMMIT.test(commit)) throw new Error('its "commit" is not a commit');
  if (typeof index !== 'string' || !HEX64.test(index) || typeof lock !== 'string' || !HEX64.test(lock)) throw new Error('its digests are not sha256');
  if (!Array.isArray(withdrawn) || withdrawn.length > SIGNED_LIST_LIMITS.withdrawn) throw new Error('its "withdrawn" is not a list this version reads');
  const versions = withdrawn.map(withdrawnOf);
  if (versions.some((w) => !w)) throw new Error('one of its withdrawn versions cannot be read');
  return { schema: 1, marketplace: OFFICIAL_MARKETPLACE.name, repo, sequence: sequence as number, signedAt, commit, index, lock, withdrawn: versions as WithdrawnTemplate[] };
}

/** The words of a withdrawal in `lang` (`zh-CN` falls back to `zh`, then to `reason`). */
export function withdrawnReason(w: Pick<WithdrawnTemplate, 'reason' | 'reasons'>, lang?: string | null): string {
  if (!lang || !w.reasons) return w.reason;
  const want = lang.toLowerCase();
  const found = Object.keys(w.reasons).find((l) => l.toLowerCase() === want) ?? Object.keys(w.reasons).find((l) => l.toLowerCase().split('-')[0] === want.split('-')[0]);
  return found ? w.reasons[found]! : w.reason;
}

// ---- what the Library API answers -----------------------------------------------------------------------------------

/** A withdrawn version that is, or was, on this computer (`GET /api/open-artifacts.marketplaces.withdrawn`). */
export interface WithdrawnNotice {
  /** The installed type's id. */
  id: string;
  uid: string;
  slug: string;
  name: string;
  version: string;
  digest: string;
  /** When it was withdrawn, and when this computer found out. */
  at: string;
  foundAt: string;
  reason: string;
  reasons?: Record<string, string>;
  url?: string;
  /**
   * `replaced`: a safe version took its place (`to`). `off`: it is still in its folder, and is not used for anything new;
   * `newer` says there is a safe version the person can put in (their own changes, or what it asks for, held it back).
   * `gone`: it was uninstalled.
   */
  state: 'replaced' | 'off' | 'gone';
  to?: string;
  newer?: string;
  /** The artifacts made with it here, the ones worked on last first; at most 50. `count`: all of them. */
  artifacts: Array<{ id: string; title: string; updatedAt: string }>;
  count: number;
}

/** `GET /api/open-artifacts.marketplaces.withdrawn`: those the person did not put away yet. */
export interface WithdrawnResponse {
  withdrawn: WithdrawnNotice[];
}

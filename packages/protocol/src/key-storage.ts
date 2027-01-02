/**
 * Where the keys a person enters are kept on their computer (`models.json`'s model and media sources, `send.json`'s
 * targets): the operating system's own key store, or the file itself (mode 0600). A site keeps none: there a key stays
 * in the person's browser.
 */

/** `system`: this computer's key store, the file naming the key. `file`: the key in the file, which only the person can read. */
export type KeyStorage = 'system' | 'file';
/** Every {@link KeyStorage}. */
export const KEY_STORAGES: readonly KeyStorage[] = Object.freeze(['system', 'file']);

/** An operating system's key store: the macOS keychain, the Secret Service of a Linux desktop, Windows data protection. */
export type KeyStoreName = 'keychain' | 'secret-service' | 'dpapi';

/** Where keys go now, as the settings show it. */
export interface KeyStorageView {
  storage: KeyStorage;
  /** With `system`: which store. */
  store?: KeyStoreName;
  /** Why some key is not where it should be: the store could not be used, so a key is (or stays) in the file. */
  problem?: string;
}

/**
 * A key kept in this computer's key store, as the file names it: `oskey:<id>`, a key the store has under that id, or
 * `dpapi:<base64>`, the key itself encrypted for the person's Windows account. A long key's last four characters follow
 * after `#`, so that a list need not open the store. It stands for a key and is never sent as one.
 */
const KEY_REFERENCE = /^(oskey|dpapi):([A-Za-z0-9+/=_-]+)(?:#(.{4}))?$/;

/** Whether a kept key is a reference to the key store (one in a form this version cannot read included). */
export const isKeyReference = (text: string): boolean => /^(?:oskey|dpapi):/.test(text);

/** A reference's parts, or null for anything else. */
export function parseKeyReference(text: string): { scheme: 'oskey' | 'dpapi'; body: string; hint?: string } | null {
  const match = KEY_REFERENCE.exec(text);
  return match ? { scheme: match[1] as 'oskey' | 'dpapi', body: match[2]!, ...(match[3] ? { hint: match[3] } : {}) } : null;
}

/** The last four characters of a kept key, for lists: only of one long enough that they leave most of it unsaid. */
export function keyHintOf(text: string): string | undefined {
  if (isKeyReference(text)) return parseKeyReference(text)?.hint;
  return text.length >= 12 ? text.slice(-4) : undefined;
}

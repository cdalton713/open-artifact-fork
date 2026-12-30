/** Where the keys a person enters are kept on their computer, in words: beside each key field, and under the sources. */
import type { KeyStorageView, KeyStoreName } from '@openartifactsai/protocol';
import type { SettingsKey } from '../words.ts';

const STORE_WORDS: Readonly<Record<KeyStoreName, SettingsKey>> = Object.freeze({
  keychain: 'keyKeptKeychain',
  'secret-service': 'keyKeptSecretService',
  dpapi: 'keyKeptWindows',
});

/**
 * Where a key entered now goes: the computer's key store, or the file (also from a daemon that does not say). While the
 * store has a problem this may be either, so only the computer is named.
 */
export function keyKeptWords(keys: KeyStorageView | undefined): SettingsKey {
  if (!keys || keys.storage === 'file' || !keys.store) return 'keyKeptFile';
  return keys.problem ? 'keyKeptHere' : STORE_WORDS[keys.store];
}

/** Sentences one after another, the empty ones left out: a space between them, except after a full-width full stop. */
export const sentences = (...parts: readonly string[]): string => parts.filter(Boolean).reduce((all, part) => (!all || /[。！？]$/.test(all) ? all + part : `${all} ${part}`), '');

/** What went wrong with the key store, or null: `none`, this computer has none that can be used, so keys go into the file; `failed`, it did not take or give some key. */
export function keyStoreTrouble(keys: KeyStorageView | undefined): { state: 'none' | 'failed'; problem: string } | null {
  if (!keys?.problem) return null;
  return { state: keys.storage === 'system' && !keys.store ? 'none' : 'failed', problem: keys.problem };
}

/** Whether a view's key was entered as it is, and so is kept here (one from an environment variable is not). */
export const keyIsKept = (view: { hasKey?: boolean; keyEnv?: unknown }): boolean => !!view.hasKey && !view.keyEnv;

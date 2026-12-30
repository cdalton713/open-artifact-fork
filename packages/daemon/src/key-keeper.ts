/**
 * Keeps the keys a person entered (`models.json`'s model and media sources, `send.json`'s targets) in this computer's
 * key store ({@link SecretStore}), the file naming each by a reference in the same field ({@link isKeyReference}), or in
 * the file itself: the setting `keyStorage`. Only a key as typed is moved: `${NAME}` stays the environment's.
 *
 * A write goes through {@link KeyKeeper.change}: the keys in it are put into the store and read back first, then what
 * is to be written is made again from the file as it is and written in one go, so a change made meanwhile is not lost,
 * and a new key is not written down in between. A key the store does not take stays in the file (mode 0600).
 *
 * The store is asked for a key once; from then on it is in memory. Which ids are ours is written down before they are
 * used (`key-store.json`), so a key no file names any more is taken out of the store, after a crash too.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename } from 'node:path';
import { isKeyReference, keyHintOf, parseKeyReference, type KeyStorage, type KeyStorageView, type KeyStoreName } from '@openartifactsai/protocol';
import { isSharedHome } from '@openartifactsai/harness-kit/legacy';
import { modelsFile } from './models/config.ts';
import { files, openArtifactsHome, readJson, samePath, writeJson } from './paths.ts';
import { SecretStoreError, systemSecretStore, type SecretStore } from './secret-store.ts';
import { loadSettings } from './settings.ts';

/** A file with keys in it. */
export interface KeyFile {
  path: string;
  kind: 'models' | 'send';
}

/** {@link KeyKeeper}'s options. */
export interface KeyKeeperOptions {
  /** Where keys go, read at each write. Default: always the file. */
  storage?: () => KeyStorage;
  /** The key store, or why there is none. Default: the system's, found when it is first needed. */
  store?: () => SecretStore | { missing: string };
  /** The files {@link KeyKeeper.settle} goes over. */
  files?: () => KeyFile[];
  /** A line for the daemon's log. Never has a key in it. */
  log?: (line: string) => void;
  now?: () => number;
}

/** How long a store that failed is left alone, ms. */
const RETRY_MS = 30_000;
/** The longest reference a file may hold (its entries are checked as they are read). */
const REFERENCE_MAX = 4_000;

/** The stores in a sentence. */
export const KEY_STORE_WORDS: Readonly<Record<KeyStoreName, string>> = Object.freeze({
  keychain: "this computer's keychain",
  'secret-service': "this computer's key store (Secret Service)",
  dpapi: 'Windows data protection (encrypted in the file for this account)',
});

/** Where keys go when the person did not say: the key store for their own Open Artifacts home, the file for any other. */
export function defaultKeyStorage(home = openArtifactsHome()): KeyStorage {
  if (!isSharedHome(home)) return 'file';
  try {
    // A `HOME` that is not the account's (a test, a sandbox) makes a "default" home the person never sees.
    return samePath(homedir(), userInfo().homedir) ? 'system' : 'file';
  } catch {
    return 'file';
  }
}

/** Where keys go now: the setting, else {@link defaultKeyStorage}. */
export const keyStorageNow = (): KeyStorage => loadSettings().keyStorage ?? defaultKeyStorage();

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One key in a file's object. */
interface Slot {
  /** Where it is, for the store's own list: `models.json my-llm`. */
  label: string;
  text: string;
  put(text: string): void;
}

/** The keys in a file's object, unusable entries' included: `put` changes the object. */
function slotsOf(kind: KeyFile['kind'], value: unknown): Slot[] {
  const slots: Slot[] = [];
  const add = (holder: Record<string, unknown>, field: string, label: string): void => {
    const text = holder[field];
    if (typeof text === 'string' && text) slots.push({ label: label.replace(/[^\w .:/()-]+/g, '_').slice(0, 120), text, put: (next) => (holder[field] = next) });
  };
  const each = (map: unknown, use: (name: string, entry: Record<string, unknown>) => void): void => {
    if (isRecord(map)) for (const [name, entry] of Object.entries(map)) if (isRecord(entry)) use(name, entry);
  };
  if (!isRecord(value)) return slots;
  if (kind === 'models') {
    each(value.providers, (name, entry) => add(entry, 'apiKey', `model source ${name}`));
    if (isRecord(value.media)) each(value.media.sources, (name, entry) => add(entry, 'apiKey', `media source ${name}`));
  } else {
    each(value.targets, (name, entry) => {
      if (isRecord(entry.secrets)) for (const secret of Object.keys(entry.secrets)) add(entry.secrets, secret, `send target ${name} (${secret})`);
    });
  }
  return slots;
}

/** The files of this home with keys in them. */
export const keyFiles = (): KeyFile[] => [
  { path: modelsFile(), kind: 'models' },
  { path: files.send(), kind: 'send' },
];

/** How many keys a file holds as typed. */
export const typedKeys = (file: KeyFile): number => slotsOf(file.kind, readJson<unknown>(file.path, null)).filter(({ text }) => typed(file.kind, text)).length;

/** Whether a text is a key as typed: neither a reference nor read from the environment (a target's only when all of it is). */
const typed = (kind: KeyFile['kind'], text: string): boolean => !isKeyReference(text) && !(kind === 'send' ? /^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}$/ : /\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/).test(text);

interface Known {
  secret?: string;
  /** The store did not give it: when, and why. */
  failed?: { at: number; why: string };
  reading?: Promise<void>;
}

/** `key-store.json`: the ids in the store that are this home's, and the file each is for. */
type Ledger = Record<string, { file: string }>;
const ledgerFile = (): string => files.keyStore();

export class KeyKeeper {
  readonly #o: KeyKeeperOptions;
  #store: SecretStore | { missing: string } | undefined;
  /** By reference, without the hint. */
  readonly #known = new Map<string, Known>();
  /** Why the last write of a file could not put every key where it goes. */
  readonly #problems = new Map<string, string>();
  /** The store failed: when, and why. */
  #failed: { at: number; why: string } | null = null;
  /** Ids put into the store whose file is not written yet. */
  readonly #making = new Set<string>();
  #sweeping: Promise<void> = Promise.resolve();
  #settling: Promise<void> = Promise.resolve();

  constructor(options: KeyKeeperOptions = {}) {
    this.#o = options;
  }

  /** The keeper of this home, as its settings say. */
  static ofHome(options: Pick<KeyKeeperOptions, 'log'> = {}): KeyKeeper {
    return new KeyKeeper({ ...options, files: keyFiles, storage: keyStorageNow });
  }

  get storage(): KeyStorage {
    return this.#o.storage?.() ?? 'file';
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  #theStore(): SecretStore | { missing: string } {
    return (this.#store ??= this.#o.store ? this.#o.store() : systemSecretStore());
  }

  /** Where the keys of a file go now, for the settings and `doctor`. Asks the store for nothing. */
  view(file: KeyFile): KeyStorageView {
    const storage = this.storage;
    let problem = this.#problems.get(file.path);
    for (const { text } of problem ? [] : slotsOf(file.kind, readJson<unknown>(file.path, null))) {
      const failed = isKeyReference(text) ? this.#known.get(bare(text))?.failed : undefined;
      if (failed) problem = `a key could not be read: ${failed.why}`;
    }
    if (storage === 'file') return { storage, ...(problem ? { problem } : {}) };
    const store = this.#theStore();
    return 'missing' in store ? { storage, problem: store.missing } : { storage, store: store.name, ...(problem ? { problem } : {}) };
  }

  // ---- reading ------------------------------------------------------------------------------------------------------

  /** The key a kept text stands for; the reference itself while it is not read, or when the store does not give it. */
  reveal(text: string): string {
    return isKeyReference(text) ? (this.#known.get(bare(text))?.secret ?? text) : text;
  }

  /** Whether the store was asked for a kept key and did not give it (one not asked for yet has not failed). */
  failed(text: string | undefined): boolean {
    if (!text || !isKeyReference(text)) return false;
    const known = this.#known.get(bare(text));
    return known?.secret === undefined && known?.failed !== undefined;
  }

  /** Reads the references among `texts` from the store (each once; one that failed again after a while). Never throws. */
  async load(texts: Iterable<string | undefined>): Promise<void> {
    const references = new Set<string>();
    for (const text of texts) if (text && isKeyReference(text)) references.add(bare(text));
    await Promise.all([...references].map((reference) => this.#read(reference)));
  }

  #read(reference: string): Promise<void> {
    const known = this.#known.get(reference) ?? {};
    this.#known.set(reference, known);
    if (known.secret !== undefined || (known.failed && this.#now() - known.failed.at < RETRY_MS)) return Promise.resolve();
    known.reading ??= (async () => {
      try {
        const store = this.#theStore();
        if ('missing' in store) throw new SecretStoreError(store.missing);
        if (reference.startsWith('dpapi:') !== (store.name === 'dpapi') || !parseKeyReference(reference)) throw new SecretStoreError('it is of another computer');
        known.secret = await store.get(reference);
        delete known.failed;
      } catch (error) {
        known.failed = { at: this.#now(), why: whyOf(error) };
        this.#log(`a key could not be read from the key store: ${known.failed.why}`);
      } finally {
        delete known.reading;
      }
    })();
    return known.reading;
  }

  // ---- writing ------------------------------------------------------------------------------------------------------

  /**
   * Writes a file: `build` makes its whole object from the file as it is now, and is run again after each wait. What it
   * throws is thrown, and nothing is written then. `first` runs right before the write, in the same go. With nothing to
   * move this ends before it first waits.
   */
  async change<T>(file: KeyFile, build: () => { value: unknown; answer: T; first?: () => void }): Promise<T> {
    return (await this.#write(file, build, true))!.answer;
  }

  async #write<T>(file: KeyFile, build: () => { value: unknown; answer: T; first?: () => void } | null, always: boolean): Promise<{ answer: T } | null> {
    // What stands in for each key: undefined when it stays as it is.
    const moved = new Map<string, string | undefined>();
    const made: string[] = [];
    let why: string | undefined;
    try {
      for (;;) {
        const built = build();
        if (!built) return null;
        const system = this.storage === 'system';
        const value: unknown = JSON.parse(JSON.stringify(built.value));
        const slots = slotsOf(file.kind, value).filter(({ text }) => (system ? typed(file.kind, text) : isKeyReference(text)));
        const next = slots.find((slot) => !moved.has(slotKey(slot)));
        if (next) {
          const outcome = system ? await this.#seal(file, next, made) : await this.#open(next.text);
          why = outcome.why ?? why;
          moved.set(slotKey(next), outcome.text);
          continue;
        }
        const before = new Set(slotsOf(file.kind, readJson<unknown>(file.path, null)).map(slotKey));
        let count = 0;
        for (const slot of slots) {
          const text = moved.get(slotKey(slot));
          if (text === undefined) continue;
          if (before.has(slotKey(slot))) count++;
          slot.put(text);
        }
        if (always || slots.some((slot) => moved.get(slotKey(slot)) !== undefined)) {
          built.first?.();
          writeJson(file.path, value, 0o600);
        }
        if (slots.length && why) this.#problems.set(file.path, why);
        else this.#problems.delete(file.path);
        if (count) this.#log(`audit: moved ${count} ${count === 1 ? 'key' : 'keys'} of ${basename(file.path)} ${system ? `to ${this.#storeWords()}` : 'back into the file'}`);
        if (slots.length > count && why) this.#log(`${basename(file.path)}: ${system ? 'a key stays in the file' : 'a key stays in the key store'}: ${why}`);
        return { answer: built.answer };
      }
    } finally {
      for (const id of made) this.#making.delete(id);
      this.#sweep();
    }
  }

  /** Puts a key into the store, reads it back and answers its reference, or why it stays in the file. */
  async #seal(file: KeyFile, slot: Slot, made: string[]): Promise<{ text?: string; why?: string }> {
    const store = this.#theStore();
    if ('missing' in store) return { why: store.missing };
    if (this.#failed && this.#now() - this.#failed.at < RETRY_MS) return { why: this.#failed.why };
    const id = randomBytes(16).toString('hex');
    try {
      if (store.keeps) {
        this.#making.add(id);
        made.push(id);
        const ledger = this.#ledger();
        writeJson(ledgerFile(), { ...ledger, [id]: { file: file.path } }, 0o600);
      }
      const reference = await store.put(id, slot.text, `Open Artifacts: ${slot.label}`);
      if ((await store.get(reference)) !== slot.text) throw new SecretStoreError('it gave back something else than was put in');
      const hint = keyHintOf(slot.text);
      const text = hint && !/[\r\n]/.test(hint) ? `${reference}#${hint}` : reference;
      if (text.length > REFERENCE_MAX) throw new SecretStoreError('the key is too long for it', { ofSecret: true });
      this.#known.set(reference, { secret: slot.text });
      this.#failed = null;
      return { text };
    } catch (error) {
      const why = whyOf(error);
      if (!(error instanceof SecretStoreError && error.ofSecret)) this.#failed = { at: this.#now(), why };
      return { why };
    }
  }

  /** The key of a reference, to be written into the file again. */
  async #open(reference: string): Promise<{ text?: string; why?: string }> {
    await this.load([reference]);
    const text = this.reveal(reference);
    return isKeyReference(text) ? { why: 'the key store did not give it' } : { text };
  }

  /**
   * Puts every key of this home where the setting says, reads the ones kept in the store, and takes out of the store
   * what no file names. At the daemon's start, and once the setting changed.
   */
  settle(): Promise<void> {
    this.#settling = this.#settling.then(async () => {
      this.#failed = null;
      for (const file of this.#o.files?.() ?? []) {
        try {
          await this.#write(file, () => (existsSync(file.path) ? { value: readJson<unknown>(file.path, null), answer: null } : null), false);
          for (const { text } of slotsOf(file.kind, readJson<unknown>(file.path, null))) await this.load([text]);
        } catch (error) {
          this.#log(`${basename(file.path)}: its keys were left as they are (${(error as NodeJS.ErrnoException)?.code ?? whyOf(error)})`);
        }
      }
      await this.#sweeping;
    });
    return this.#settling;
  }

  // ---- what the store holds -----------------------------------------------------------------------------------------

  #ledger(): Ledger {
    const read = readJson<unknown>(ledgerFile(), {});
    return isRecord(read) ? (Object.fromEntries(Object.entries(read).filter(([, entry]) => isRecord(entry) && typeof entry.file === 'string')) as Ledger) : {};
  }

  /** Takes the ids no file names out of the store. A file that is gone or broken may come back: its keys stay. */
  #sweep(): void {
    this.#sweeping = this.#sweeping.then(async () => {
      if (!existsSync(ledgerFile())) return;
      const texts = new Map<string, string | null>();
      const textOf = (file: string): string | null => {
        if (!texts.has(file)) texts.set(file, readWhole(file));
        return texts.get(file)!;
      };
      for (const [id, { file }] of Object.entries(this.#ledger())) {
        if (this.#making.has(id)) continue;
        const text = textOf(file);
        if (text === null || text.includes(id)) continue;
        const store = this.#theStore();
        if ('missing' in store || !store.keeps) return;
        try {
          await store.remove(id);
        } catch (error) {
          this.#log(`a key that is not used any more is still in the key store: ${whyOf(error)}`);
          return;
        }
        this.#known.delete(`oskey:${id}`);
        const { [id]: _gone, ...rest } = this.#ledger();
        writeJson(ledgerFile(), rest, 0o600);
      }
    }).catch((error: unknown) => this.#log(`the key store's list could not be written (${(error as NodeJS.ErrnoException)?.code ?? 'unknown'})`));
  }

  /** Once what was begun is done (tests). */
  async idle(): Promise<void> {
    await this.#settling;
    await this.#sweeping;
  }

  #storeWords(): string {
    const store = this.#theStore();
    return 'missing' in store ? 'the key store' : KEY_STORE_WORDS[store.name];
  }

  #log(line: string): void {
    this.#o.log?.(line);
  }
}

const slotKey = (slot: Pick<Slot, 'label' | 'text'>): string => `${slot.label}\n${slot.text}`;
/** A reference without the key's last characters. */
const bare = (reference: string): string => reference.split('#', 1)[0]!;
/** Why a store failed: its own words only, as another error's could hold what was sent. */
const whyOf = (error: unknown): string => (error instanceof SecretStoreError ? error.message : 'it could not be used');

/** A JSON file's text; null when it is missing or broken. */
function readWhole(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8');
    JSON.parse(text);
    return text;
  } catch {
    return null;
  }
}

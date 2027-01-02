/**
 * Loading, autosave and changes made elsewhere, the shared part. An editor
 * keeps its project as an index file plus item files under `project/`; this
 * module owns the mechanics around them:
 *
 * - Load: the listing, the named files and every item file ({@link readProject}).
 * - Save: a debounced save after each local change, one at a time (a change
 *   during a save saves again after it), one publish batch with `ifMatch` on
 *   every file. A conflict reads the files that lost the race and lets the
 *   editor merge, then retries (a bounded number of times). Offline: backoff.
 * - Remote changes: pushed by the host, read and handed to the editor. A file
 *   held by a text edit waits until the edit ends.
 * - Catching up: when the host's change stream starts again (`resync`), the
 *   changes it carried while it was down are lost; the listing is compared with
 *   what this tab holds and the difference is merged like a pushed change.
 *
 * What a batch holds, what a save marks saved and how a change is merged
 * are the editor's ({@link ProjectSyncOptions}).
 */

import { isArtifactError, type ArtifactCapability, type ConflictPath, type PublishBatch } from '@openartifactsai/runtime';
import { createLoadReader, createRereads, isAccessRefused, readWithin, REREAD_POLICY, type LoadReaderOptions, type Timers } from './read-retries.ts';

/** The save states the engine sets (an editor's badge may know more). */
export type ProjectSaveState = 'saved' | 'dirty' | 'saving' | 'offline' | 'readonly';

/** How the editor takes one changed file (see {@link ProjectSyncOptions.remote}). */
export interface RemoteFile {
  /** The hash this tab holds; a change to the same hash is skipped (unless forced). `undefined`: never skipped. */
  hash: string | null | undefined;
  /** Read before and after a download. Use a getter when typing can start or end in between. */
  held?: boolean;
  /** For a short non-interruptible edit (e.g. character composition), even on conflict. */
  waitForInput?(): boolean;
  /**
   * Takes their version (`text` null only for a confirmed deletion). `'again'` turns down a text that may be out of
   * date: the file is read again after {@link DOUBT_WAIT_MS}, up to {@link DOUBT_READS} times when a save lost a race
   * to it and once otherwise. The last reading is `settled`: it is what the file holds.
   */
  apply(text: string | null, hash: string | null, settled?: boolean): void | 'again';
}

/** What {@link createProjectSync} drives. `Sent` is what one batch sent; `Run` is one pass of remote changes. */
export interface ProjectSyncOptions<Sent, Run> {
  /** The artifact capability (read when used, so it may come from a session set up later). */
  artifact(): Pick<ArtifactCapability, 'readText' | 'publish' | 'onChange'> & Partial<Pick<ArtifactCapability, 'list'>>;
  /** Delay between the last change and the save, ms. */
  saveDelay: number;
  /** Conflict retries per save (default 4). */
  maxRetries?: number;

  readOnly(): boolean;
  /** True when something has not reached the server. */
  isDirty(): boolean;
  save(): string;
  setSave(save: ProjectSaveState): void;

  /** Builds the next batch. */
  collect(): { batch: PublishBatch; sent: Sent };
  /** The batch went through; `hashes` as the host returned them (artifact paths). */
  acknowledge(sent: Sent, hashes: Record<string, string | null>): void;
  /** The batch was empty (nothing to publish). */
  unsent?(sent: Sent): void;
  /** Everything is saved (after the badge says so). */
  saved?(): void;
  /** The host refused the write (`not_writer`): go read-only and tell the person. */
  lostWriteAccess(): void;
  /** Report the latest save error. An invalid batch can wait for a new edit or a manual retry. */
  saveProblem?(error: unknown): 'pause' | 'retry';
  /**
   * Progress of an incoming change. An unreadable file keeps its last good version. `retrying`: it failed and is read
   * again by itself ({@link rereads}).
   */
  reading?(path: string, state: 'pending' | 'failed' | 'retrying' | 'done', error?: unknown): void;
  /**
   * Read a changed file that could not be read again, by the waits of `REREAD_POLICY`, and count a read that takes
   * too long as failed. Catching up then merges the files it could read without waiting for the rest. Off: a failed
   * read waits for the next change, and catching up merges everything or nothing.
   */
  rereads?: boolean;

  /** Remote changes, one pass at a time: `begin`, `file` per changed path (`undefined`: ignored), `end`. */
  remote: {
    begin(): Run;
    file(path: string, hash: string | null, run: Run): RemoteFile | undefined;
    end(run: Run): void;
    /** A change that was waiting on input has been undone elsewhere. */
    withdrawn?(path: string): void;
  };
  /**
   * The artifact paths this tab holds files for. Catching up treats one the
   * listing no longer has as deleted (without it, deletions wait for the next push).
   */
  known?(): Iterable<string>;

  /** Calls `changed` after each local change (the store's revision moved). */
  watchChanges(changed: () => void): void | (() => void);
  /** Calls `ended` when a text edit ends. */
  watchTextEdit(ended: () => void): void | (() => void);
  /** Before a flush on unload with unsaved work. */
  beforeUnload?(): void;
  /** Non-publishable edits that still require recovery if the page closes. */
  warnOnClose?(): boolean;

  /** Timers and the clock (tests inject fakes). */
  timers?: Timers & { now?(): number };
  /** Where `beforeunload` is listened to (default `window`; none in node). */
  window?: (Pick<Window, 'addEventListener'> & Partial<Pick<Window, 'removeEventListener'>>) | null;
}

/** A running sync (see {@link createProjectSync}). */
export interface ProjectSync {
  /** Listens to remote changes, local changes, text edits and unload. Call once, after loading. */
  start(): void;
  /** Ignore any outstanding reads and unsubscribe when the editor closes. */
  stop(): void;
  /** Schedules a save (default: the save delay). */
  schedule(delay?: number): void;
  /** Saves now (coalescing with a save already running). */
  flush(): Promise<void>;
  /**
   * Resolves once nothing is left unsaved: waits for a save already running,
   * then saves what is still dirty. Stops early when offline or read-only.
   */
  settle(): Promise<void>;
  /** Retries a failed save now, resetting the backoff. */
  retryNow(): void;
  /** Applies changes made elsewhere (path → new hash, `null`: deleted). `force` re-reads even known hashes and ignores text edits. */
  applyRemote(changes: Record<string, string | null>, options?: RemoteOptions): Promise<void>;
  /**
   * Merges what changed while this tab heard nothing: compares the listing with
   * the hashes it holds, reads every changed file, then merges them as pushed
   * changes. Saves wait meanwhile, so a save that has written but not returned
   * is never taken for someone else's change. A failed listing or read leaves
   * the project as it is. Runs by itself when the change stream starts again.
   */
  catchUp(): Promise<void>;
}

/** How {@link ProjectSync.applyRemote} reads. */
export interface RemoteOptions {
  /** Re-read even known hashes and ignore text edits. */
  force?: boolean;
  /** Texts already read, by path (read again otherwise). */
  contents?: ReadonlyMap<string, string>;
}

/** First offline retry delay, ms (doubles up to {@link OFFLINE_MAX_MS}). */
export const OFFLINE_FIRST_MS = 2_000;
/** Longest offline retry delay, ms. */
export const OFFLINE_MAX_MS = 30_000;
/** Wait before a text that may be out of date is read again, ms. */
export const DOUBT_WAIT_MS = 1_000;
/** Times it is read again after a save that lost a race. */
export const DOUBT_READS = 3;

/** Creates the save and remote-change engine of one project. */
export function createProjectSync<Sent, Run>(options: ProjectSyncOptions<Sent, Run>): ProjectSync {
  const maxRetries = options.maxRetries ?? 4;
  const timers = options.timers ?? { set: (run: () => void, ms: number) => setTimeout(run, ms), clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  let timer: unknown = null;
  let running = false;
  let again = false;
  /** The save in progress, if any. */
  let current: Promise<void> | null = null;
  let offlineDelay = OFFLINE_FIRST_MS;
  /** Paths whose remote change waits for a text edit to end. */
  const deferred = new Map<string, string | null>();
  /** A catch-up is running (saves wait for it); `catchUpAgain`: another was asked for meanwhile. */
  let catching: Promise<void> | null = null;
  let catchUpAgain = false;
  // Mark the whole notification on arrival. A later one supersedes it even while
  // reading an earlier file in the same batch.
  const incoming = new Map<string, symbol>();
  /** The page is being closed: nothing can wait. */
  let leaving = false;
  let stopped = false;
  const disconnect: (() => void)[] = [];
  const transfers = new Map<string, { hash: string; body: Promise<string> }>();
  const now = (): number => timers.now?.() ?? Date.now();
  /** The hash each file that could not be read had when it was announced. */
  const unread = new Map<string, string | null>();
  const rereads = options.rereads
    ? createRereads({
        timers,
        online: () => globalThis.navigator?.onLine !== false,
        read: (paths) => hear(Object.fromEntries(paths.map((path) => [path, unread.get(path) ?? null]))),
        abandoned: (paths, error) => paths.forEach((path) => options.reading?.(path, 'failed', error)),
      })
    : undefined;

  /**
   * Reads one file. `undefined`: it failed, which is told and, with `rereads`, tried again later. The failure of a
   * read whose `turn` has passed is of no interest.
   */
  async function readChanged(path: string, hash: string, turn?: symbol): Promise<string | undefined> {
    const started = now();
    try {
      const pending = transfers.get(path);
      if (pending?.hash === hash) return await pending.body;
      const body = limited(options.artifact().readText(path));
      transfers.set(path, { hash, body });
      try {
        return await body;
      } finally {
        if (transfers.get(path)?.body === body) transfers.delete(path);
      }
    } catch (error) {
      if (stopped || (!turn && catchUpAgain)) return undefined;
      if (turn) {
        if (incoming.get(path) !== turn) return undefined;
        incoming.delete(path);
      }
      unread.set(path, hash);
      const retry = rereads?.failed(path, error, now() - started);
      options.reading?.(path, retry ? 'retrying' : 'failed', error);
      return undefined;
    }
  }

  function limited<T>(reading: Promise<T>): Promise<T> {
    return rereads ? readWithin(reading, REREAD_POLICY.slowMs, timers) : reading;
  }

  function doneReading(path: string): void {
    unread.delete(path);
    rereads?.settled(path);
    options.reading?.(path, 'done');
  }

  function schedule(delay = options.saveDelay): void {
    if (stopped || options.readOnly()) return;
    if (options.isDirty()) options.setSave(options.save() === 'offline' ? 'offline' : 'dirty');
    if (timer !== null) timers.clear(timer);
    timer = timers.set(() => {
      timer = null;
      void flush();
    }, delay);
  }

  function flush(): Promise<void> {
    if (running || catching) {
      again = true;
      return Promise.resolve();
    }
    const run = saveNow();
    current = run;
    const done = () => {
      if (current === run) current = null;
    };
    run.then(done, done);
    return run;
  }

  async function settle(): Promise<void> {
    for (let round = 0; round <= maxRetries; round++) {
      if (catching) {
        await catching;
        continue;
      }
      if (current) {
        await current.catch(() => undefined);
        continue;
      }
      if (options.readOnly() || !options.isDirty()) return;
      await flush();
      if (options.save() === 'offline') return;
    }
  }

  async function saveNow(): Promise<void> {
    running = true;
    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (options.readOnly()) return;
        const { batch, sent } = options.collect();
        if (Object.keys(batch).length === 0) {
          options.unsent?.(sent);
          break;
        }
        options.setSave('saving');
        try {
          const result = await options.artifact().publish(batch);
          // The contents of a read already under way may predate this write.
          for (const path of Object.keys(result.hashes)) {
            transfers.delete(path);
            incoming.delete(path);
            deferred.delete(path);
            if (unread.has(path)) doneReading(path);
          }
          options.acknowledge(sent, result.hashes);
          offlineDelay = OFFLINE_FIRST_MS;
          break;
        } catch (error) {
          if (isArtifactError(error, 'conflict') && attempt < maxRetries) {
            await resolveConflicts(error.paths ?? []);
            continue;
          }
          if (isArtifactError(error, 'not_writer')) {
            options.lostWriteAccess();
            return;
          }
          // Nothing is left to save (undone, or saved by another way meanwhile): no retry to wait for.
          if (!options.isDirty()) break;
          // Offline or host error: keep the edits and retry with backoff.
          options.setSave('offline');
          if (options.saveProblem?.(error) === 'pause') return;
          offlineDelay = Math.min(offlineDelay * 2, OFFLINE_MAX_MS);
          schedule(offlineDelay);
          return;
        }
      }
    } finally {
      running = false;
    }
    const dirty = options.isDirty();
    if (again || dirty) {
      again = false;
      schedule(dirty ? options.saveDelay : 0);
    } else {
      options.setSave('saved');
      options.saved?.();
    }
  }

  /** Reads the files that lost a race and merges ours on top. */
  async function resolveConflicts(paths: readonly ConflictPath[]): Promise<void> {
    const changes: Record<string, string | null> = {};
    for (const conflict of paths) changes[conflict.path] = conflict.actual;
    await applyRemote(changes, { force: true });
  }

  async function applyRemote(changes: Record<string, string | null>, { force = false, contents }: RemoteOptions = {}): Promise<void> {
    if (stopped) return;
    const run = options.remote.begin();
    const turn = Symbol();
    const doubted = new Map<string, RemoteFile>();
    // Finishing a text edit must not replay an older deletion while an earlier
    // file in this batch is still downloading.
    const pendingInput = new Set<string>();
    for (const path of Object.keys(changes)) {
      incoming.set(path, turn);
      if (deferred.delete(path)) pendingInput.add(path);
    }
    for (const [path, hash] of Object.entries(changes)) {
      if (incoming.get(path) !== turn) continue;
      const file = options.remote.file(path, hash, run);
      if (!file || (!force && hash === file.hash)) {
        if (pendingInput.has(path)) options.remote.withdrawn?.(path);
        incoming.delete(path);
        doneReading(path);
        continue;
      }
      if ((!force && file.held) || file.waitForInput?.()) {
        deferred.set(path, hash);
        incoming.delete(path);
        doneReading(path);
        continue;
      }
      if (hash === null && pendingInput.has(path)) options.remote.withdrawn?.(path);
      options.reading?.(path, 'pending');
      const text = hash === null ? null : contents?.get(path) ?? (await readChanged(path, hash, turn));
      if (text !== undefined && handOver(path, hash, file, turn, text, force) === 'again') doubted.set(path, file);
    }
    for (let left = force ? DOUBT_READS : 1; doubted.size > 0 && left > 0; left--) {
      await new Promise<void>((resolve) => timers.set(resolve, hurried() ? 0 : DOUBT_WAIT_MS));
      for (const [path, file] of doubted) {
        if (incoming.get(path) !== turn) {
          doubted.delete(path);
          continue;
        }
        const hash = changes[path]!;
        const text = hash === null ? null : await readChanged(path, hash, turn);
        if (text === undefined || handOver(path, hash, file, turn, text, force, left === 1) !== 'again') doubted.delete(path);
      }
    }
    if (!stopped) options.remote.end(run);
  }

  /** Hands one file over, unless a later announcement took its place. */
  function handOver(path: string, hash: string | null, file: RemoteFile, turn: symbol, text: string | null, force: boolean, settled = false): void | 'again' {
    if (incoming.get(path) !== turn) return;
    incoming.delete(path);
    if ((!force && file.held) || file.waitForInput?.()) {
      deferred.set(path, hash);
    } else if (file.apply(text, hash, settled) === 'again' && !settled) {
      if (!incoming.has(path)) incoming.set(path, turn);
      return 'again';
    }
    doneReading(path);
  }

  /** Nobody is looking, or the page is about to go. */
  function hurried(): boolean {
    return leaving || globalThis.document?.visibilityState === 'hidden';
  }

  /** Takes changes the host announced (or a file that was unreadable then). */
  function hear(changes: Record<string, string | null>): void {
    if (stopped) return;
    // A change can follow our write before its acknowledgement gets here.
    // Merge against the acknowledged base, reading the latest hashes once.
    if ((current || catching) && options.artifact().list) void catchUp();
    else void applyRemote(changes);
  }

  function catchUp(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (catching) {
      catchUpAgain = true;
      return catching;
    }
    const run = (async () => {
      try {
        do {
          catchUpAgain = false;
          await catchUpOnce();
        } while (catchUpAgain && !stopped);
      } finally {
        catching = null;
        // Saves asked for meanwhile waited for this.
        if (again || options.isDirty()) {
          again = false;
          schedule(0);
        }
      }
    })();
    catching = run;
    return run;
  }

  async function catchUpOnce(): Promise<void> {
    // A save that has written but not returned still holds the old hashes here: wait it out.
    while (current) await current.catch(() => undefined);
    const artifact = options.artifact();
    if (!artifact.list) return;
    const probe = options.remote.begin();
    /** The hash this tab holds for a path (`undefined`: unknown), or `false` when the editor ignores the path. */
    const held = (path: string, hash: string | null): string | null | undefined | false => {
      const file = options.remote.file(path, hash, probe);
      return file ? file.hash : false;
    };
    let listing: Awaited<ReturnType<NonNullable<typeof artifact.list>>>;
    try {
      options.reading?.('', 'pending');
      listing = await limited(artifact.list());
    } catch (error) {
      options.reading?.('', 'failed', error);
      return; // Still unreachable: the next start of the stream tries again.
    }
    const changes: Record<string, string | null> = {};
    if (stopped || catchUpAgain) return;
    // This is a complete, newer snapshot. An older push must not change
    // the held version while we fetch the files, even when the latest
    // version matches the one we already have. Keep compatible downloads.
    const waiting = new Set(deferred.keys());
    for (const path of incoming.keys()) doneReading(path);
    incoming.clear();
    deferred.clear();
    const before = new Map<string, string | null | undefined>();
    for (const path of new Set([...Object.keys(listing), ...(options.known?.() ?? [])])) {
      const hash = listing[path]?.sha256 ?? null;
      const ours = held(path, hash);
      // Ignored paths, files held at this hash, and absent files never had.
      if (ours === false || ours === hash || (hash === null && (ours === null || ours === undefined))) continue;
      changes[path] = hash;
      before.set(path, ours);
    }
    for (const path of waiting) if (!Object.hasOwn(changes, path)) options.remote.withdrawn?.(path);
    if (rereads) for (const path of [...unread.keys()]) if (!(path in changes)) doneReading(path);
    if (!Object.keys(changes).length) {
      options.reading?.('', 'done');
      return;
    }
    const contents = new Map<string, string>();
    if (rereads) {
      await Promise.all(
        Object.entries(changes).map(async ([path, hash]) => {
          const text = hash === null ? undefined : await readChanged(path, hash);
          if (text !== undefined) contents.set(path, text);
          else if (hash !== null) delete changes[path];
        }),
      );
    } else {
      // Read everything first: a failed read must leave the project as it is.
      try {
        for (const [path, hash] of Object.entries(changes)) if (hash !== null) contents.set(path, await artifact.readText(path));
      } catch (error) {
        options.reading?.('', 'failed', error);
        return;
      }
    }
    if (stopped || catchUpAgain) return;
    // A pushed change that landed while reading is newer than what was read.
    for (const path of Object.keys(changes)) if (held(path, changes[path]!) !== before.get(path)) delete changes[path];
    await applyRemote(changes, { contents });
    options.reading?.('', 'done');
  }

  function start(): void {
    const artifact = options.artifact();
    const unlisten = artifact.onChange((event) => {
      for (const path of Object.keys(event.changes)) rereads?.renew(path);
      if (event.resync) void catchUp();
      else hear(event.changes);
    });
    disconnect.push(unlisten);
    const unwatch = options.watchChanges(() => schedule());
    if (unwatch) disconnect.push(unwatch);
    // Merge deferred remote changes once a text edit ends.
    const endEdits = options.watchTextEdit(() => {
      if (!deferred.size) return;
      const changes = Object.fromEntries(deferred);
      deferred.clear();
      void applyRemote(changes);
    });
    if (endEdits) disconnect.push(endEdits);
    const target = options.window === undefined ? globalThis.window : options.window;
    const closing = (event: BeforeUnloadEvent) => {
      if (!stopped && (options.warnOnClose?.() || options.isDirty())) {
        options.beforeUnload?.();
        leaving = true;
        void flush().finally(() => (leaving = false));
        event.preventDefault();
      }
    };
    target?.addEventListener('beforeunload', closing);
    if (target) disconnect.push(() => target.removeEventListener?.('beforeunload', closing));
  }

  return {
    start,
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      for (const off of disconnect.splice(0)) off();
      incoming.clear();
      transfers.clear();
      deferred.clear();
      for (const path of unread.keys()) rereads?.settled(path);
      unread.clear();
    },
    schedule,
    flush,
    settle,
    retryNow() {
      offlineDelay = OFFLINE_FIRST_MS;
      schedule(0);
    },
    applyRemote,
    catchUp,
  };
}

/** What {@link readProject} read. */
export interface ProjectFiles {
  title: string;
  /** Each named file, `null` when absent. */
  files: Record<string, { text: string; hash: string } | null>;
  /** Each item file by its key. */
  items: Record<string, { text: string; hash: string }>;
}

/** Files a load read, kept by path for the next try of the load (see {@link ReadProjectOptions.kept}). */
export type KeptReads = Map<string, { text: string; hash: string }>;

/** How {@link readProject} reads. */
export interface ReadProjectOptions extends LoadReaderOptions {
  /**
   * Files read by an earlier try of this load. One the listing still has at
   * the same hash is not read again; what this try reads is added, and all is
   * forgotten once a load succeeds. A try that is refused access while some
   * were kept forgets them and reads everything once more.
   */
  kept?: KeptReads;
}

/**
 * Reads the title, the listing, the named `files` and every item file (a path
 * `item` maps to a key; `undefined`: not an item). Reads run 64 at a time; one
 * the server fails is tried again after a wait (see `read-retries.ts`). Rejects
 * when a read fails for good.
 */
export async function readProject(
  artifact: Pick<ArtifactCapability, 'title' | 'list' | 'readText'>,
  spec: { files: readonly string[]; item(path: string): string | null | undefined },
  options: ReadProjectOptions = {},
): Promise<ProjectFiles> {
  const keptAny = (options.kept?.size ?? 0) > 0;
  try {
    return await readProjectOnce(artifact, spec, options);
  } catch (error) {
    if (!keptAny || !isAccessRefused(error)) throw error;
    options.kept!.clear();
    return readProjectOnce(artifact, spec, options);
  }
}

async function readProjectOnce(
  artifact: Pick<ArtifactCapability, 'title' | 'list' | 'readText'>,
  spec: { files: readonly string[]; item(path: string): string | null | undefined },
  { kept, ...reading }: ReadProjectOptions,
): Promise<ProjectFiles> {
  const reader = createLoadReader(reading);
  const ending = (error: unknown): never => {
    throw reader.end(error);
  };
  const readFile = async (path: string, hash: string): Promise<{ text: string; hash: string }> => {
    const held = kept?.get(path);
    if (held && held.hash === hash) return held;
    const file = { text: await reader.run(path, () => artifact.readText(path)), hash };
    kept?.set(path, file);
    return file;
  };
  const [title, listing] = await Promise.all([reader.run('title', () => artifact.title()), reader.run('listing', () => artifact.list())]).catch(ending);
  const items: ProjectFiles['items'] = {};
  const reads = Object.entries(listing).flatMap(([path, entry]) => {
    const key = spec.item(path);
    if (key === undefined || key === null) return [];
    return [
      (async () => {
        items[key] = await readFile(path, entry.sha256);
      })(),
    ];
  });
  const named = spec.files.map(async (path) => {
    const entry = listing[path];
    return [path, entry ? await readFile(path, entry.sha256) : null] as const;
  });
  const [read] = await Promise.all([Promise.all(named), ...reads]).catch(ending);
  kept?.clear();
  return { title, files: Object.fromEntries(read), items };
}

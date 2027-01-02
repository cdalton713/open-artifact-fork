/**
 * Saves what an import brings in. A write the server turned down for now is
 * made again after a pause, over what the deck holds by then: a slide someone
 * wrote meanwhile stays as it is.
 */

import { DECK_PATH, serializeDeckIndex, slideIdFromPath, type DeckIndex } from '@openartifactsai/slides-core';
import { sha256Hex } from '@openartifactsai/live-store/doc-hash';
import { isArtifactError, type PublishBatch } from '@openartifactsai/runtime';
import { autoRetry, saveProblem } from '../services/save-state.ts';

/** The pause before each further try, ms: four tries in all. */
export const RETRY_PAUSES: readonly number[] = [1000, 2000, 4000];

export interface Retrying {
  wait(ms: number): Promise<void>;
  /** The deck can no longer be written, so the last failure stands. */
  stopped(): boolean;
}

/** Makes a write until it goes through, a further try can't help, or the tries run out. `again`: an earlier try failed. */
export async function withRetries<T>(write: (again: boolean) => Promise<T>, { wait, stopped }: Retrying): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await write(tries > 0);
    } catch (error) {
      const pause = RETRY_PAUSES[tries];
      if (pause === undefined || !isArtifactError(error) || !autoRetry(saveProblem(error))) throw error;
      await wait(pause);
      if (stopped()) throw error;
    }
  }
}

export interface PageFile {
  path: string;
  content: string;
}

/** The deck as a batch of an import finds and changes it. */
export interface ImportTarget {
  /** Saves what the person changed meanwhile, so that the batch goes over it. */
  settle(): Promise<void>;
  list(): Promise<Readonly<Record<string, { sha256: string }>>>;
  publish(batch: PublishBatch): Promise<{ hashes: Record<string, string | null> }>;
  /** The outline to save over the one this page knows, and that one's hash. Throws when the import can't go on. */
  outline(): { index: DeckIndex; hash: string | null };
  /** Takes in the outline on disk; one this page knows is not read again. */
  readOutline(hash: string | null): Promise<void>;
  /** The deck had no slides when the import began: one that turns up before the first batch is in ends it. */
  first: boolean;
}

export interface StoredBatch {
  hashes: Record<string, string | null>;
  contents: Map<string, string>;
  /** Paths someone else had written; their files were left alone. */
  alreadyThere: string[];
}

const encoder = new TextEncoder();
const hashOf = (text: string): string => sha256Hex(encoder.encode(text));

/** Saves the outline and some pages together. */
export async function storeBatch(target: ImportTarget, pages: readonly PageFile[], retrying: Retrying): Promise<StoredBatch> {
  const stored: StoredBatch = { hashes: {}, contents: new Map(), alreadyThere: [] };
  let left = pages;
  let sent = '';

  /** Settles what a failed try left on disk; true when it had gone through and only its answer was lost. */
  const lookAgain = async (): Promise<boolean> => {
    const files = await target.list();
    left = left.filter(({ path, content }) => {
      const hash = files[path]?.sha256;
      if (hash === undefined) return true;
      if (hash === hashOf(content)) {
        stored.hashes[path] = hash;
        stored.contents.set(path, content);
      } else stored.alreadyThere.push(path);
      return false;
    });
    if (target.first && Object.keys(files).some((path) => slideIdFromPath(path) && !stored.contents.has(path))) {
      throw new Error('The deck is no longer empty.');
    }
    const outlineHash = files[DECK_PATH]?.sha256 ?? null;
    if (left.length === 0 && outlineHash === hashOf(sent)) {
      stored.hashes[DECK_PATH] = outlineHash;
      stored.contents.set(DECK_PATH, sent);
      return true;
    }
    await target.readOutline(outlineHash);
    return false;
  };

  return withRetries(async (again) => {
    await target.settle();
    if (again && await lookAgain()) return stored;
    const { index, hash } = target.outline();
    const listed = new Set(index.order);
    // A slide taken out of the outline meanwhile isn't wanted any more.
    left = left.filter(({ path }) => {
      const id = slideIdFromPath(path);
      return !id || listed.has(id);
    });
    sent = serializeDeckIndex(index);
    const batch: PublishBatch = { [DECK_PATH]: { content: sent, ifMatch: hash } };
    for (const { path, content } of left) batch[path] = { content, ifMatch: null };
    const { hashes } = await target.publish(batch);
    Object.assign(stored.hashes, hashes);
    for (const [path, file] of Object.entries(batch)) if (file) stored.contents.set(path, file.content);
    return stored;
  }, retrying);
}

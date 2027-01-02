/** Others' offline edits that reach a tab long after they were made, when the person wrote in it since. */
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { create } from 'zustand';
import { nameOfPerson } from '../app/people.ts';

/** When some edits were made, and when they were saved (ms). */
export interface LateEdits {
  madeAt: number;
  savedAt: number;
}

/** The latest of each person's, by their id. */
export const useLateEdits = create<{ by: Readonly<Record<string, LateEdits>> }>(() => ({ by: {} }));

const LONG_AGO_MS = 60 * 60_000;
const SAME_SAVE_MS = 15_000;

/** Whether edits made at `madeAt` are told of: made long ago, and before the person last wrote here (`wroteAt`; 0: never). */
export const worthTelling = (madeAt: number, wroteAt: number, now: number): boolean => madeAt <= Math.min(wroteAt, now - LONG_AGO_MS);

/** The version that holds someone else's edits made offline from `madeAt` on, and their name when it is known. */
export function lateVersion(versions: readonly DocVersion[], madeAt: number, me: string | undefined): { version: DocVersion; name?: string } | null {
  const version = versions.find(version => version.typedOffline?.[0] === madeAt);
  if (!version || !version.user || version.user === me) return null;
  const name = version.name ?? nameOfPerson(version.user);
  return { version, ...(name ? { name } : {}) };
}

/** When a suggestion was made: with the edits it was saved with, when those came late. */
export function suggestedAt(by: string, at: string, late: Readonly<Record<string, LateEdits>>): string {
  const edits = late[by];
  return edits && Math.abs(Date.parse(at) - edits.savedAt) <= SAME_SAVE_MS ? new Date(edits.madeAt).toISOString() : at;
}

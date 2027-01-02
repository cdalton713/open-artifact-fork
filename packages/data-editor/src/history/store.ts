/**
 * Version history of the dashboard, from the host's `history` capability:
 * the panel's open state and listing, the version opened in it (an earlier
 * one is shown on the page with today's data), restores, and the notes
 * people write on versions and the names they give them.
 *
 * In a Shell, the Shell draws the History button (the page reports
 * `history: true` and answers `{cmd:'history'}`).
 */

import { create } from 'zustand';
import { announce, readVersionFiles, wireVersionHistory } from '@openartifactsai/editor-kit';
import type { HistoryCapability, HistoryVersion } from '@openartifactsai/runtime';
import { composeDashboardDocuments, getCollectionPath, parseDashboardContent, type UnknownRecord } from '@openartifactsai/data-core';
import { maybeSession } from '../services/session.ts';
import { onShellCommand, setShellReport } from '../services/shell.ts';
import { setShownVersion } from '../state/shown.ts';
import { useDocument } from '../state/document.ts';
import {
  OPENING_VERSION_MESSAGE,
  RESTORE_FAILED_MESSAGE,
  RESTORE_GONE_MESSAGE,
  RESTORE_NOT_ALLOWED_MESSAGE,
  SHOWING_CURRENT_MESSAGE,
  storePathOf,
  viewingVersionMessage,
} from './describe.ts';
import { sameDashboard } from './rows.ts';

interface VersionHistoryState {
  /** The host keeps a history of this dashboard. */
  available: boolean;
  /** The panel is open. */
  open: boolean;
  /** Every kept version, newest first (`null` until read). */
  versions: readonly HistoryVersion[] | null;
  /** The listing could not be read. */
  failed: boolean;
  /** This viewer may restore (owner or editor). */
  canRestore: boolean;
  /** The version open in the panel. */
  opened: number | null;
  /** The shared draft's own page is open in the panel. */
  draftOpened: boolean;
  /** The earlier version shown on the page (or being opened): when it was made, its name, and whether it holds what the artifact holds now. */
  shown: { n: number; at: number; name: string; loading: boolean; same: boolean } | null;
  restoring: boolean;
  /** The bar over the page has room for Restore; without it, Restore sits in the selected row. */
  restoreInBar: boolean;
  /** The row whose name is being typed. */
  renaming: number | null;
  /** The row a restore is asking about. */
  confirming: number | null;
  /** The selected row lists its changes; kept in this browser once turned off. */
  showChanges: boolean;
  /** Note text typed and not saved yet, by version: kept while the list redraws or the panel closes and opens again. */
  typedNotes: ReadonlyMap<number, string>;
}

const INITIAL: VersionHistoryState = {
  available: false,
  open: false,
  versions: null,
  failed: false,
  canRestore: false,
  opened: null,
  draftOpened: false,
  shown: null,
  restoring: false,
  restoreInBar: false,
  renaming: null,
  confirming: null,
  showChanges: true,
  typedNotes: new Map(),
};

const SHOW_CHANGES_KEY = 'open-artifacts:data:history-changes';

function readShowChanges(): boolean {
  try {
    return globalThis.localStorage?.getItem(SHOW_CHANGES_KEY) !== 'off';
  } catch {
    return true;
  }
}

export const useVersionHistory = create<VersionHistoryState>()(() => ({ ...INITIAL, showChanges: readShowChanges() }));

export function setShowChanges(showChanges: boolean): void {
  useVersionHistory.setState({ showChanges });
  try {
    if (showChanges) globalThis.localStorage?.removeItem(SHOW_CHANGES_KEY);
    else globalThis.localStorage?.setItem(SHOW_CHANGES_KEY, 'off');
  } catch {
    // Kept for this visit only.
  }
}

/** How many documents a preview reads at once. */
const READ_WORKERS = 12;

/** Bumped per preview and listing request, so a slow answer never replaces a newer one. */
let previewRequest = 0;
let listRequest = 0;

export function historyCapability(): HistoryCapability | null {
  return maybeSession()?.history ?? null;
}

function isDashboardDocument(historyPath: string): boolean {
  const path = storePathOf(historyPath);
  if (path === null) return false;
  const collection = getCollectionPath(path);
  return collection === 'dash' || collection === 'datasets' || collection === 'files';
}

/** Reads version `n`'s dashboard documents, by store path. */
export async function readVersionDocuments(history: Pick<HistoryCapability, 'files' | 'read'>, n: number): Promise<Map<string, UnknownRecord>> {
  const texts = await readVersionFiles(history, n, (paths) => paths.filter(isDashboardDocument), READ_WORKERS);
  const documents = new Map<string, UnknownRecord>();
  for (const [historyPath, text] of texts) {
    const path = storePathOf(historyPath);
    if (path === null) continue;
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) documents.set(path, value as UnknownRecord);
    } catch {
      continue;
    }
  }
  return documents;
}

export async function reloadVersions(): Promise<void> {
  const history = historyCapability();
  if (history === null) return;
  const id = ++listRequest;
  try {
    const listing = await history.list();
    if (id !== listRequest) return;
    useVersionHistory.setState({ versions: listing.versions, failed: false });
    const { opened } = useVersionHistory.getState();
    if (opened !== null && !listing.versions.some((version) => version.n === opened)) openVersion(null);
  } catch {
    if (id === listRequest) useVersionHistory.setState({ failed: useVersionHistory.getState().versions === null });
  }
}

/** Opens or closes the panel (closing goes back to the latest version). */
export function toggleVersionHistory(open?: boolean): void {
  const state = useVersionHistory.getState();
  if (!state.available) return;
  const next = open ?? !state.open;
  if (next === state.open) return;
  if (next) {
    useVersionHistory.setState({ open: true, failed: false });
    void reloadVersions();
  } else {
    openVersion(null);
    useVersionHistory.setState({ open: false });
  }
}

/** Shows the page as it is now. */
function backToLatest(): void {
  previewRequest++;
  useVersionHistory.setState({ shown: null });
  setShownVersion(null);
}

/** Leaves the earlier version the viewer was looking at, and says so. */
export function returnToCurrent(): void {
  const was = useVersionHistory.getState().shown;
  openVersion(null);
  if (was !== null) announce(SHOWING_CURRENT_MESSAGE);
}

/** Selects version `n` (`null`: none): an earlier version is put on the page (its page and queries, with today's data). */
export function openVersion(n: number | null): void {
  const { versions, shown } = useVersionHistory.getState();
  useVersionHistory.setState({ opened: n, draftOpened: false, renaming: null });
  const version = n === null ? undefined : versions?.find((item) => item.n === n);
  if (version === undefined || version.current === true) {
    backToLatest();
    if (version !== undefined && shown !== null) announce(SHOWING_CURRENT_MESSAGE);
    return;
  }
  void showVersion(version);
}

/** Opens the shared draft's page in the panel (`false`: back to the list); the page shows the artifact as it is now. */
export function openDraftPage(open: boolean): void {
  openVersion(null);
  if (open) useVersionHistory.setState({ draftOpened: true });
}

async function showVersion(version: HistoryVersion): Promise<void> {
  const history = historyCapability();
  if (history === null) return;
  const id = ++previewRequest;
  const at = Date.parse(version.at);
  const opening = { n: version.n, at, name: version.name ?? '', loading: true, same: false };
  useVersionHistory.setState({ shown: opening });
  setShownVersion(null);
  announce(OPENING_VERSION_MESSAGE);
  try {
    const documents = await readVersionDocuments(history, version.n);
    if (id !== previewRequest) return;
    const content = parseDashboardContent(composeDashboardDocuments(documents).content);
    useVersionHistory.setState({ shown: { ...opening, loading: false, same: sameDashboard(documents, useDocument.getState().documents) } });
    setShownVersion({ n: version.n, content });
    announce(viewingVersionMessage(at));
  } catch {
    if (id === previewRequest) backToLatest();
  }
}

function restoreProblem(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'not_writer') return RESTORE_NOT_ALLOWED_MESSAGE;
  if (code === 'not_found') return RESTORE_GONE_MESSAGE;
  return RESTORE_FAILED_MESSAGE;
}

/** How a restore went: why it did not happen, or the version it made (`null`: nothing had to change). */
export type RestoreOutcome = { problem: string } | { problem: null; version: number | null };

/** Brings version `n` back for everyone and reads the listing again; one restore runs at a time. */
export async function restoreVersionNow(n: number): Promise<RestoreOutcome> {
  const history = historyCapability();
  const state = useVersionHistory.getState();
  if (history === null || state.restoring) return { problem: RESTORE_FAILED_MESSAGE };
  if (!state.canRestore) return { problem: RESTORE_NOT_ALLOWED_MESSAGE };
  useVersionHistory.setState({ restoring: true });
  try {
    const result = await history.restore(n);
    void reloadVersions();
    return { problem: null, version: result.version };
  } catch (error) {
    return { problem: restoreProblem(error) };
  } finally {
    useVersionHistory.setState({ restoring: false });
  }
}

/** Keeps what was typed in version `n`'s note field, or forgets it (`null`) when the field closes. */
export function keepTypedNote(n: number, text: string | null): void {
  const typed = new Map(useVersionHistory.getState().typedNotes);
  if (text === null) typed.delete(n);
  else typed.set(n, text);
  useVersionHistory.setState({ typedNotes: typed });
}

/**
 * Sets the note on version `n` (`""` removes it). Once saved, the listing shows it at once; false when it was not
 * saved.
 */
export async function setVersionNote(n: number, note: string): Promise<boolean> {
  const history = historyCapability();
  if (history === null) return false;
  try {
    await history.note(n, note);
  } catch {
    return false;
  }
  const { versions } = useVersionHistory.getState();
  if (versions !== null)
    useVersionHistory.setState({
      versions: versions.map((version) => {
        if (version.n !== n) return version;
        const { note: _old, ...rest } = version;
        return note === '' ? rest : { ...rest, note };
      }),
    });
  return true;
}

/** Names version `n` (`""` takes its name away); the listing shows it once saved, false when it was not. */
export async function setVersionName(n: number, name: string): Promise<boolean> {
  const history = historyCapability();
  if (history === null) return false;
  try {
    await history.rename(n, name);
  } catch {
    return false;
  }
  const { versions, shown } = useVersionHistory.getState();
  if (versions !== null)
    useVersionHistory.setState({
      versions: versions.map((version) => {
        if (version.n !== n) return version;
        const { name: _old, ...rest } = version;
        return name === '' ? rest : { ...rest, name };
      }),
    });
  if (shown?.n === n) useVersionHistory.setState({ shown: { ...shown, name } });
  return true;
}

/**
 * Finds the history, reports it to the Shell, answers its `history`
 * command and follows new versions. Returns a stop function.
 */
export function startVersionHistory(): () => void {
  const history = historyCapability();
  if (history === null) return () => {};
  useVersionHistory.setState({ available: true });
  const stopWiring = wireVersionHistory({
    history,
    roleMayRestore: maybeSession()?.canRestore ?? false,
    report: setShellReport,
    onCommand: onShellCommand,
    toggle: () => toggleVersionHistory(),
    setCanRestore: (canRestore) => useVersionHistory.setState({ canRestore }),
  });
  const stopChanges = history.onChange(() => {
    if (useVersionHistory.getState().open) void reloadVersions();
    else useVersionHistory.setState({ versions: null });
  });
  return () => {
    stopWiring();
    stopChanges();
    previewRequest++;
    listRequest++;
    setShownVersion(null);
    useVersionHistory.setState({ ...INITIAL, showChanges: readShowChanges() });
  };
}

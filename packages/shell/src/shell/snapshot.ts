/**
 * The snapshot view: the Shell showing a read-only snapshot of an artifact to anyone with a link
 * ({@link ShellBoot.snapshot}). The boot carries the static part of the bar (the home link, when the snapshot was
 * updated); the page that mounts the Shell adds its actions here with {@link setSnapshotActions}: at most one main
 * action (a labelled button that can report progress and failure) and the rows of the menu the title opens (links,
 * actions and separators, under the line that says when the snapshot was updated).
 *
 * Only that page can set them: they are data and callbacks in this module, never a message a framed editor or an
 * artifact could send. Pure apart from its small store, so it runs under `node --test`.
 */

import type { ReactNode } from 'react';
import type { ShellBoot, ShellSnapshot } from '@openartifactsai/protocol';
import { create } from 'zustand';
import { ago } from '../lib/format.ts';
import { locale, translate, localeOf, type MessageKey } from '../lib/i18n.ts';

/** What the main action's handler can do while it runs. */
export interface SnapshotActionRun {
  /** Shows `text` in the button while the action runs (e.g. "Copying 3 of 12…"); ignored once it has ended. */
  progress(text: string): void;
}

/** The snapshot view's main action: a button with a label and an icon, at the right of the bar. */
export interface SnapshotMainAction {
  /** The button's label, already translated (e.g. "Make a copy"). On a narrow bar it is the button's accessible name. */
  label: string;
  /** The button's icon (a lucide icon element, about 16 px); alone on a narrow bar. */
  icon: ReactNode;
  /**
   * Runs on a press. The button is busy until it settles (a second press does nothing meanwhile), then idle again;
   * when it throws or rejects, the button shows the failure (the error's message, else the Shell's "Didn't work — try
   * again") and a press runs it again.
   */
  run(action: SnapshotActionRun): void | Promise<void>;
}

/** A row of the menu the snapshot view's title opens: a link (opened in a new tab), an action, or a separator. */
export type SnapshotMenuItem =
  | { label: string; icon?: ReactNode; href: string }
  | { label: string; icon?: ReactNode; run(): void }
  | { separator: true };

/** What the embedding page adds to the snapshot view's bar ({@link setSnapshotActions}). */
export interface SnapshotActions {
  /** The main action; absent or null: none. */
  main?: SnapshotMainAction | null;
  /**
   * The title menu's rows, in order, under the line that says when the snapshot was updated; empty or absent: only
   * that line (and no menu at all without it). A link whose address is not safe is left out, and so is a separator
   * at the start, at the end or next to another.
   */
  menu?: readonly SnapshotMenuItem[];
}

/** Where the main action stands. */
export type SnapshotRunState =
  | { phase: 'idle' }
  | { phase: 'busy'; text: string | null }
  | { phase: 'failed'; message: string | null };

/** What moves the main action from one state to the next. */
export type SnapshotRunEvent =
  | { type: 'start' }
  | { type: 'progress'; text: string }
  | { type: 'done' }
  | { type: 'fail'; message: string | null }
  | { type: 'reset' };

export const SNAPSHOT_IDLE: SnapshotRunState = { phase: 'idle' };

/**
 * The main action's state machine: a press starts it from idle or failed (never while busy); progress shows only
 * while busy; it ends idle or failed. `reset` (new actions) goes back to idle from anywhere.
 */
export function nextRunState(state: SnapshotRunState, event: SnapshotRunEvent): SnapshotRunState {
  switch (event.type) {
    case 'reset':
      return SNAPSHOT_IDLE;
    case 'start':
      return state.phase === 'busy' ? state : { phase: 'busy', text: null };
    case 'progress': {
      if (state.phase !== 'busy') return state;
      const text = event.text.trim();
      return { phase: 'busy', text: text || null };
    }
    case 'done':
      return state.phase === 'busy' ? SNAPSHOT_IDLE : state;
    case 'fail':
      return state.phase === 'busy' ? { phase: 'failed', message: event.message?.trim() || null } : state;
  }
}

/** The text a busy or failed main action shows, else its label. */
export function runText(state: SnapshotRunState, label: string, lang: string = locale): string {
  const words = (key: MessageKey) => translate(localeOf(lang), key);
  if (state.phase === 'busy') return state.text ?? words('snapshotBusy');
  if (state.phase === 'failed') return state.message ?? words('snapshotFailed');
  return label;
}

/** The message of what a handler threw: an error's or a string's own words, else nothing. */
export function failureOf(error: unknown): string | null {
  if (typeof error === 'string') return error.trim() || null;
  if (error instanceof Error) return error.message.trim() || null;
  return null;
}

// ---- addresses -----------------------------------------------------------------------------------------------------

/** An address the bar may link to or load: a path on this origin, or an `https:`/`http:` URL. */
export function safeAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.startsWith('/')) return !value.startsWith('//') && !value.includes('\\');
  return /^https?:\/\//i.test(value);
}

/** A label of a sensible length, trimmed, or null. */
function labelOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 && text.length <= 120 ? text : null;
}

/** What {@link snapshotOf} read of each boot's `snapshot`: the same answer each time, as a store selector needs. */
const read = new WeakMap<object, ShellSnapshot>();

/**
 * The snapshot view a boot asks for, with only what the bar may draw (labelled, safe addresses); null when none. The
 * same object for the same `snapshot`, so components may select it from the store.
 */
export function snapshotOf(boot: Pick<ShellBoot, 'snapshot'> | null | undefined): ShellSnapshot | null {
  const raw = boot?.snapshot as unknown;
  if (!raw || typeof raw !== 'object') return null;
  let kept = read.get(raw);
  if (!kept) read.set(raw, (kept = sanitized(raw)));
  return kept;
}

function sanitized(raw: object): ShellSnapshot {
  const { brand, updatedAt } = raw as { brand?: unknown; updatedAt?: unknown };
  const out: ShellSnapshot = {};
  if (brand && typeof brand === 'object') {
    const { label, href, logoUrl } = brand as { label?: unknown; href?: unknown; logoUrl?: unknown };
    const text = labelOf(label);
    if (text && safeAddress(href)) out.brand = { label: text, href, ...(safeAddress(logoUrl) ? { logoUrl } : {}) };
  }
  if (typeof updatedAt === 'string' && Number.isFinite(Date.parse(updatedAt))) out.updatedAt = updatedAt;
  return out;
}

/**
 * A boot as the Shell keeps it: a snapshot view is a viewer's with no daemon behind it (`typeServer: { role:
 * 'viewer' }`, whatever it said), so nothing it does reaches a daemon or offers what only a writer can.
 */
export function bootAsKept(boot: ShellBoot): ShellBoot {
  if (!snapshotOf(boot)) return boot;
  return { ...boot, typeServer: { role: 'viewer' } };
}

/**
 * The menu rows the bar draws: labelled, a link only to a safe address, and a separator only between two rows (none
 * at the start, at the end or next to another).
 */
export function menuRows(menu: readonly SnapshotMenuItem[] | undefined): SnapshotMenuItem[] {
  const rows: SnapshotMenuItem[] = [];
  let separate = false;
  for (const item of menu ?? []) {
    if (!item || typeof item !== 'object') continue;
    if ('separator' in item && item.separator === true) {
      separate = rows.length > 0;
      continue;
    }
    const label = labelOf((item as { label?: unknown }).label);
    if (!label) continue;
    let row: SnapshotMenuItem | null = null;
    if ('href' in item) {
      if (safeAddress(item.href)) row = { label, icon: item.icon, href: item.href };
    } else if ('run' in item && typeof item.run === 'function') row = { label, icon: item.icon, run: item.run };
    if (!row) continue;
    if (separate) rows.push({ separator: true });
    separate = false;
    rows.push(row);
  }
  return rows;
}

/** Whether a row is a separator. */
export function isSeparator(item: SnapshotMenuItem): item is { separator: true } {
  return 'separator' in item && item.separator === true;
}

// ---- when it was updated -------------------------------------------------------------------------------------------

/** "Updated 27 minutes ago" ("Updated just now", "Updated yesterday", then a date); empty for no or a bad time. */
export function updatedText(iso: string | null | undefined, now: number = Date.now(), lang: string = locale): string {
  const when = ago(iso, now, lang);
  return when ? translate(localeOf(lang), 'updated', { when }) : '';
}

/** The full date and time of `iso`, for the updated text's title; empty for a bad time. */
export function updatedTitle(iso: string | null | undefined, lang: string = locale): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return '';
  return new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeStyle: 'short' }).format(new Date(at));
}

/** How long until the updated text may read differently: every 15 s in its first hour, then every 5 minutes. */
export function updatedRefreshMs(iso: string | null | undefined, now: number = Date.now()): number {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return 5 * 60_000;
  return now - at < 3_600_000 ? 15_000 : 5 * 60_000;
}

// ---- the actions' store --------------------------------------------------------------------------------------------

interface SnapshotStore {
  main: SnapshotMainAction | null;
  menu: SnapshotMenuItem[];
  run: SnapshotRunState;
}

/** The snapshot view's actions and the main action's state. */
export const useSnapshot = create<SnapshotStore>()(() => ({ main: null, menu: [], run: SNAPSHOT_IDLE }));

/** Counts runs: what a run that was replaced (new actions) reports is dropped. */
let generation = 0;

/**
 * Sets what the snapshot view's bar offers beyond its boot: the main action and the title menu's rows. Called by the page
 * that mounts the Shell, before or after it renders; called again, it replaces both (a main action that was running
 * is let go, and the button is idle). No effect on a bar that is not a snapshot view.
 */
export function setSnapshotActions(actions: SnapshotActions): void {
  generation += 1;
  const main = actions.main && labelOf(actions.main.label) && typeof actions.main.run === 'function'
    ? { ...actions.main, label: labelOf(actions.main.label)! } : null;
  useSnapshot.setState({ main, menu: menuRows(actions.menu), run: SNAPSHOT_IDLE });
}

/** Presses the main action: runs it unless it is running, and follows it to idle or failed. */
export async function runSnapshotMain(): Promise<void> {
  const { main, run } = useSnapshot.getState();
  if (!main || run.phase === 'busy') return;
  const mine = ++generation;
  const step = (event: SnapshotRunEvent) => {
    if (mine === generation) useSnapshot.setState((state) => ({ run: nextRunState(state.run, event) }));
  };
  step({ type: 'start' });
  try {
    await main.run({ progress: (text) => step({ type: 'progress', text: String(text) }) });
    step({ type: 'done' });
  } catch (error) {
    step({ type: 'fail', message: failureOf(error) });
  }
}

import { stashFresh, storedJson } from '@openartifactsai/editor-kit';
import { ID_PATTERN } from '@openartifactsai/slides-core';

type Files = Record<string, string | null>;

export interface Recovery {
  at: number;
  slides: Files;
  bases?: Files;
  index?: string;
  outlineBase?: string | null;
}

export interface StoredCopy {
  key: string;
  value: Recovery;
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fields = (v: unknown): v is Files => record(v) && Object.entries(v).every(([id, text]) =>
  ID_PATTERN.test(id) && !Object.hasOwn(Object.prototype, id) && (text === null || typeof text === 'string'));

export function parseRecovery(value: unknown): Recovery | null {
  if (!record(value) || typeof value.at !== 'number' || !Number.isFinite(value.at) || !fields(value.slides)) return null;
  if (value.v !== undefined && value.v !== 1) return null;
  if (value.bases !== undefined && !fields(value.bases)) return null;
  if (value.index !== undefined && typeof value.index !== 'string') return null;
  if (value.outlineBase !== undefined && value.outlineBase !== null && typeof value.outlineBase !== 'string') return null;
  return value as unknown as Recovery;
}

/** The copies found at opening: what to offer of them now, and what stays of them for the visit after. */
export interface FoundCopies {
  /** Null when nothing in them is news. */
  offer: Recovery | null;
  /** Under the key of the copy they came from: earlier versions of slides offered in a newer one. */
  later: StoredCopy[];
}

/** What the deck holds already, which needs no offer. */
export interface Known {
  slide(id: string, text: string | null): boolean;
  index(text: string): boolean;
}

/** Several closed tabs may have edited different slides. Take each file's most recent copy, including deletions. */
export function combineCopies(copies: readonly StoredCopy[], known: Known = { slide: () => false, index: () => false }): FoundCopies {
  const offer: Recovery = { at: 0, slides: {}, bases: {} };
  const later: StoredCopy[] = [];
  let outlineDone = false;
  for (const { key, value } of [...copies].sort((a, b) => b.value.at - a.value.at)) {
    const earlier: Files = {};
    const news = Object.entries(value.slides).filter(([id, text]) => {
      if (known.slide(id, text)) return false;
      if (!Object.hasOwn(offer.slides, id)) return true;
      if (text !== null && text !== offer.slides[id]) earlier[id] = text;
      return false;
    });
    for (const [id, text] of news) {
      offer.slides[id] = text;
      if (value.bases && Object.hasOwn(value.bases, id)) offer.bases![id] = value.bases[id]!;
    }
    // An earlier outline holds no work of its own: the newest one is offered or none.
    const outline = !outlineDone && value.index !== undefined;
    if (outline) {
      outlineDone = true;
      if (!known.index(value.index!)) Object.assign(offer, { index: value.index, outlineBase: value.outlineBase });
    }
    if (news.length || (outline && offer.index !== undefined)) offer.at ||= value.at;
    if (Object.keys(earlier).length) {
      const bases = Object.fromEntries(Object.entries(value.bases ?? {}).filter(([id]) => Object.hasOwn(earlier, id)));
      later.push({ key, value: { at: value.at, slides: earlier, bases } });
    }
  }
  return { offer: offer.at ? offer : null, later };
}

export function recoveryPrefix(artifact: string, viewer: string): string {
  return `open-artifacts-slides:drafts:${encodeURIComponent(artifact)}:${encodeURIComponent(viewer)}:`;
}

const store = (key: string) => storedJson<Recovery & { v?: 1 }>(key, parseRecovery);

/** Clears what was answered and keeps `later`. Never discard a newer write that appeared after the restore prompt. */
export function forgetCopies(copies: readonly StoredCopy[], later: readonly StoredCopy[] = []): void {
  for (const { key, value } of copies) {
    const slot = store(key);
    if (JSON.stringify(slot.read()) !== JSON.stringify(value)) continue;
    slot.write(later.find((copy) => copy.key === key)?.value ?? null);
  }
}

/** One recovery slot per open tab. A Web Lock ends automatically when that tab closes. */
export class RecoverySlots {
  private readonly prefix: string;
  private readonly legacy?: string;
  readonly own: string;
  private release?: () => void;

  constructor(artifact: string, viewer: string, tab: string, previous?: string) {
    this.prefix = recoveryPrefix(artifact, viewer);
    this.legacy = previous;
    this.own = this.prefix + tab;
  }

  claim(): void {
    if (this.release) return;
    try {
      if (!navigator.locks) return;
      const lifetime = new Promise<void>(end => { this.release = end; });
      void navigator.locks.request(this.own, () => lifetime).catch(() => {});
    } catch { /* Sandboxed frames may lack Web Locks. */ }
  }

  close(): void {
    this.release?.();
    this.release = undefined;
  }

  write(value: Recovery | null): boolean {
    const slot = store(this.own);
    if (!value) { slot.clear(); return true; }
    const copy = { ...value, v: 1 as const };
    slot.write(copy);
    // Quota and privacy settings may disable storage at any time.
    return JSON.stringify(slot.read()) === JSON.stringify(copy);
  }

  async abandoned(now = Date.now()): Promise<StoredCopy[]> {
    const live = new Set<string>([this.own]);
    try {
      const locks = await navigator.locks?.query();
      for (const held of locks?.held ?? []) if (held.name) live.add(held.name);
    } catch { /* The local copy is still usable when the lock query is unavailable. */ }
    const keys = new Set<string>();
    if (this.legacy) keys.add(this.legacy);
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(this.prefix) && !live.has(key)) keys.add(key);
      }
    } catch { return []; }
    const found: StoredCopy[] = [];
    for (const key of keys) {
      const slot = store(key);
      const value = slot.read();
      if (!value) continue;
      if (stashFresh(value.at, now)) found.push({ key, value });
      else if (value.at < now) slot.clear();
    }
    return found;
  }
}

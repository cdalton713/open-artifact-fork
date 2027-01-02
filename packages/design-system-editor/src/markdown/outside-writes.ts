/**
 * Writes someone else makes to a file while it is being edited here. An editor
 * that does not redraw while focused would save over them; each is kept with
 * the text it replaced and merged, line by line, into every later save.
 */

import { mergeLines } from '@openartifactsai/editor-kit';
import { parseMarkdown } from './markdown.ts';

/** A file's text cut where its top-level blocks start; `leading` is what comes before the first. */
export function sourceBlocks(source: string): { leading: string; blocks: string[] } {
  const starts: number[] = [];
  parseMarkdown(source, starts);
  const lines = source.split(/\r?\n/);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const slice = (start: number, end: number): string =>
    start >= end ? '' : lines.slice(start, end).join(newline) + (end < lines.length ? newline : '');
  return {
    leading: slice(0, starts[0] ?? lines.length),
    blocks: starts.map((start, at) => slice(start, starts[at + 1] ?? lines.length)),
  };
}

/**
 * Where the block at `at` of `before` is in `after`, when a caret in it can stay there while `after` is drawn: its
 * source, blank lines aside, is the same in both and in each only once. Otherwise null.
 */
export function keptBlock(before: readonly string[], after: readonly string[], at: number): number | null {
  const source = before[at]?.trimEnd();
  if (source === undefined) return null;
  const same = (block: string): boolean => block.trimEnd() === source;
  if (before.filter(same).length !== 1 || after.filter(same).length !== 1) return null;
  return after.findIndex(same);
}

/** How many of this editor's own saves are recognised when they come back from the store. */
const OWN_SAVES_KEPT = 8;

/** One write from elsewhere: the stored text before it, and after. */
interface Write {
  before: string;
  after: string;
}

/** What to save for the typed text. */
export interface OutsideSave {
  text: string;
  /** A write touched the lines being typed: it was left out (the typed text wins). */
  clashed: boolean;
}

export class OutsideWrites {
  private stored: string;
  private ownSaves: string[] = [];
  private writes: Write[] = [];

  constructor(stored: string) {
    this.stored = stored;
  }

  /** Starts over from the stored text: editing began or ended. */
  reset(stored: string): void {
    this.stored = stored;
    this.ownSaves = [];
    this.writes = [];
  }

  /** Whether a write from elsewhere is still to be merged into the next save. */
  get pending(): boolean {
    return this.writes.length > 0;
  }

  /** The store now holds `text`. While `editing`, a text that is not one of this editor's saves is a write from elsewhere. */
  seen(text: string, editing: boolean): void {
    if (text === this.stored) return;
    if (editing && !this.ownSaves.includes(text)) this.writes.push({ before: this.stored, after: text });
    this.stored = text;
  }

  /** The text to save for `typed`: the writes from elsewhere merged in. A write that clashes is dropped from then on. */
  save(typed: string): OutsideSave {
    let text = typed;
    const before = this.writes.length;
    this.writes = this.writes.filter((write) => {
      const merged = mergeLines(write.before, text, write.after);
      if (merged !== null) text = merged;
      return merged !== null;
    });
    this.ownSaves = [text, ...this.ownSaves].slice(0, OWN_SAVES_KEPT);
    this.stored = text;
    return { text, clashed: this.writes.length < before };
  }
}

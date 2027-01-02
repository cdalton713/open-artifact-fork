/** A code block's source without the changes still suggested for it: what its drawing is made from. */
import type { Node as PMNode } from 'prosemirror-model';
import type { Span } from './diagram-source.ts';

/** The suggestion marks that change which characters the source has. */
const CHANGES: ReadonlySet<string> = new Set(['suggestIns', 'suggestDel']);

/** Whether some of the source is waiting as a suggested insertion or deletion. */
export function sourcePending(node: PMNode): boolean {
  let pending = false;
  node.forEach(child => {
    pending ||= child.marks.some(mark => CHANGES.has(mark.type.name));
  });
  return pending;
}

export interface SourceRun {
  text: string;
  change: 'ins' | 'del' | null;
}

/** The source in runs, each with the change it waits as. */
export function sourceRuns(node: PMNode): SourceRun[] {
  const runs: SourceRun[] = [];
  node.forEach(child => {
    const text = child.text ?? '';
    const change = child.marks.some(mark => mark.type.name === 'suggestDel') ? 'del' : child.marks.some(mark => mark.type.name === 'suggestIns') ? 'ins' : null;
    const last = runs.at(-1);
    if (last && last.change === change) last.text += text;
    else if (text) runs.push({ text, change });
  });
  return runs;
}

/** The saved version of the source: without what is suggested to go in, and with what is suggested to go. */
export const savedSource = (runs: readonly SourceRun[]): string => runs.map(run => (run.change === 'ins' ? '' : run.text)).join('');

/** The place in the whole source of a place in its saved version. */
export function placeInSource(runs: readonly SourceRun[], place: number): number {
  let left = place;
  let at = 0;
  for (const run of runs) {
    if (run.change !== 'ins') {
      if (left < run.text.length) return at + left;
      left -= run.text.length;
    }
    at += run.text.length;
  }
  return at;
}

/** A source as its drawing reads it, in its saved version, and its places in the whole source. */
export class DrawnSource {
  readonly text: string;
  readonly whole: string;
  /** Some of the source is only suggested, so places in the two differ. */
  readonly apart: boolean;
  private readonly runs: readonly SourceRun[];

  constructor(node: PMNode) {
    this.runs = sourceRuns(node);
    this.whole = node.textContent;
    this.apart = this.runs.some(run => run.change === 'ins');
    this.text = this.apart ? savedSource(this.runs) : this.whole;
  }

  /** The place in the whole source of a stretch of the drawn one. */
  inWhole({ from, to }: Span): Span {
    if (!this.apart) return { from, to };
    const start = placeInSource(this.runs, from);
    return { from: start, to: to > from ? placeInSource(this.runs, to - 1) + 1 : start };
  }
}

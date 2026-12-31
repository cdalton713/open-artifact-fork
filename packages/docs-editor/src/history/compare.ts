/**
 * What changed between two versions of a tab, as one doc and a list of changes. The doc is the newer version with what
 * it added marked, what it dropped put back in place, words whose formatting changed marked as such, and blocks that
 * moved drawn where they went with a small "Moved" note where they were. Each change has an id and a summary in the
 * words the history uses ("Text replaced", "Bold added", "Heading 2 added", "Moved"); the marks ride on `suggest`, under
 * keys {@link Comparison.parts} names, which the preview turns into its own highlighting, so nothing here is a real
 * suggestion.
 *
 * Blocks are matched by id (versions and restores keep them). A text block's words are compared by their content,
 * since a block written whole gets new character ids. Blocks between matched ones are paired up by what
 * they say (`pairing.ts`), so a reworded paragraph reads as its changed words, not as a deleted and an added one; a
 * text written anew reads as the old one replaced by the new; one list, table, quote, code block or embed dropped where
 * one of another kind went in reads as replaced by it. A block both versions hold in another order is a move.
 */
import { type Block, type DocState, type Inline, type Marks, isAtom, isContents, isContentsLanguage, isText } from '@openartifactsai/docs-core';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { uiSense } from '../i18n/sense.ts';
import { clauses, ownColorWord, valueWord } from '../suggest/summary.ts';
import { pairBlocks, writtenAnew } from './pairing.ts';
import { type Token, UNSPACED, diffSequences, isSpace, tokensOf } from './tokens.ts';

export type ChangeOp = 'ins' | 'del';

/** What a change did: added, deleted, replaced (words), formatting, a block's kind or settings, or a move. */
export type ChangeKind = 'ins' | 'del' | 'replace' | 'fmt' | 'chg' | 'move';

/** One change, in document order. */
export interface VersionChange {
  /** Marked on the drawn version as `data-change-id`. */
  id: string;
  kind: ChangeKind;
  summary: string;
}

/** How a marked part is drawn: added, dropped, reformatted, a block changed, a block moved here, or moved from here. */
export type ChangeLook = 'ins' | 'del' | 'fmt' | 'chg' | 'move' | 'moved';

/** A marked part of a change (the key is the `suggest.id` it rides on). */
export interface ChangePart {
  change: string;
  look: ChangeLook;
  summary: string;
  /** The part says more than its change does ("Replaced by the table below"): its words are drawn on it. */
  noted?: true;
}

export interface Comparison extends DocState {
  changes: VersionChange[];
  parts: Record<string, ChangePart>;
}

/** Change ids and part keys start with this (a real suggestion id can't hold a colon). */
export const CHANGE_PREFIX = 'vh:';

/** `before` → `after`: the doc to draw and its changes, in document order. */
export function compareVersions(before: DocState, after: DocState): Comparison {
  const held = idsIn(before.blocks);
  const changes = new Changes(new Set([...idsIn(after.blocks)].filter(id => held.has(id))));
  const blocks = mergeBlocks(before.blocks, after.blocks, changes);
  return { rev: after.rev, blocks, changes: changes.list, parts: changes.parts };
}

function idsIn(blocks: readonly Block[], ids = new Set<string>()): Set<string> {
  for (const block of blocks) {
    ids.add(block.id);
    if (block.children) idsIn(block.children, ids);
  }
  return ids;
}

/** True when the comparison shows any change. */
export const hasChanges = (comparison: Comparison): boolean => comparison.changes.length > 0;

/** "1 change", "3 changes". */
export const changeCountLabel = (count: number): string => (count === 1 ? uiText('1 change') : uiFormat`${count} changes`);

/** The next change to show, stepping `dir` from `active` (-1: none shown yet), wrapping at either end. */
export function stepChange(active: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (dir === 1) return (active + 1) % count;
  return active <= 0 ? count - 1 : active - 1;
}

// ---- collecting changes --------------------------------------------------------------------------------------------

const MOVED = uiText('Moved');
/** Changes one after another in one summary. */
const several = (items: readonly string[]): string => items.reduce((line, next) => uiFormat`${line}; ${next}`);

class Changes {
  readonly list: VersionChange[] = [];
  readonly parts: Record<string, ChangePart> = {};
  private seq = 0;
  /** Moves being compared inside: what changes within them is summed up in the move. */
  private within: Array<{ id: string; summaries: string[] }> = [];
  private moves = new Map<string, { id: string; own: VersionChange | null }>();
  /** The ids of the blocks both versions have. */
  readonly known: ReadonlySet<string>;

  constructor(known: ReadonlySet<string>) {
    this.known = known;
  }

  change(kind: ChangeKind, summary: string): string {
    const outer = this.within[this.within.length - 1];
    if (outer) {
      outer.summaries.push(summary);
      return outer.id;
    }
    const id = `${CHANGE_PREFIX}${this.list.length + 1}`;
    this.list.push({ id, kind, summary });
    return id;
  }

  part(change: string, look: ChangeLook, summary: string, noted = false): string {
    const key = `${change}.${++this.seq}`;
    this.parts[key] = { change, look, summary, ...(noted ? { noted: true as const } : {}) };
    return key;
  }

  /** The change of the move of block `id` (one for where it went and where it was). */
  move(blockId: string): string {
    const known = this.moves.get(blockId);
    if (known) return known.id;
    const before = this.list.length;
    const id = this.change('move', MOVED);
    this.moves.set(blockId, { id, own: this.list.length > before ? this.list[this.list.length - 1]! : null });
    return id;
  }

  /** Runs `compare` with every change it finds folded into the move of `blockId`, and words the move with them. */
  inMove<T>(blockId: string, compare: () => T): T {
    const id = this.move(blockId);
    const frame = { id, summaries: [] as string[] };
    this.within.push(frame);
    try {
      return compare();
    } finally {
      this.within.pop();
      const own = this.moves.get(blockId)?.own;
      const inner = [...new Set(frame.summaries)].filter(summary => summary !== MOVED);
      if (own && inner.length) own.summary = uiFormat`Moved; ${several(inner)}`;
    }
  }
}

// ---- blocks --------------------------------------------------------------------------------------------------------

function mergeBlocks(before: readonly Block[], after: readonly Block[], changes: Changes): Block[] {
  const anchors = commonById(before, after);
  const moved = movedBlocks(before, after, anchors);
  const out: Block[] = [];
  /** Where a moved block was, by the old block put there for now: its note is written once both places are known. */
  const ghosts = new Map<Block, string>();
  const landed = new Map<string, Block>();
  let i = 0;
  let j = 0;
  for (const [oi, nj] of [...anchors, [before.length, after.length] as const]) {
    out.push(...mergeRun(before.slice(i, oi), after.slice(j, nj), changes, moved, ghosts, landed));
    if (oi < before.length && nj < after.length) out.push(...matchBlock(before[oi]!, after[nj]!, changes));
    i = oi + 1;
    j = nj + 1;
  }
  if (!ghosts.size) return out;
  return out.map((block, index) => {
    const blockId = ghosts.get(block);
    if (blockId === undefined) return block;
    const there = landed.get(blockId);
    const down = there ? out.indexOf(there) > index : true;
    return ghostOf(block, changes.move(blockId), down, changes);
  });
}

/** The blocks both lists hold out of order (and could be compared in place): old block by id. */
function movedBlocks(before: readonly Block[], after: readonly Block[], anchors: ReadonlyArray<readonly [number, number]>): Map<string, Block> {
  const anchored = new Set(anchors.map(([oi]) => before[oi]!.id));
  const fresh = new Map<string, Block>();
  for (const block of after) if (!fresh.has(block.id)) fresh.set(block.id, block);
  const moved = new Map<string, Block>();
  for (const block of before) {
    const now = fresh.get(block.id);
    if (now && !anchored.has(block.id) && !moved.has(block.id) && comparable(block, now)) moved.set(block.id, block);
  }
  return moved;
}

const comparable = (old: Block, fresh: Block) => (isText(old) && isText(fresh)) || old.type === fresh.type;

/** Blocks between two matched ones: those one block became another in are compared, the rest dropped, added or moved. */
function mergeRun(
  gone: readonly Block[],
  added: readonly Block[],
  changes: Changes,
  moved: ReadonlyMap<string, Block>,
  ghosts: Map<Block, string>,
  landed: Map<string, Block>,
): Block[] {
  const out: Block[] = [];
  let g = 0;
  let a = 0;
  for (const [oi, nj] of [...pairBlocks(gone, added, changes.known), [gone.length, added.length] as const]) {
    const dropped = gone.slice(g, oi);
    const put = added.slice(a, nj);
    const pair = replacedPair(dropped, put, changes.known);
    for (const old of dropped) {
      if (moved.has(old.id)) {
        changes.move(old.id);
        ghosts.set(old, old.id);
        out.push(old);
      } else out.push(old === pair?.old ? replacedBlock(old, 'del', pair, changes) : droppedBlock(old, changes));
    }
    for (const fresh of put) {
      const from = moved.get(fresh.id);
      if (from) {
        const block = movedBlock(from, fresh, changes);
        landed.set(fresh.id, block);
        out.push(block);
      } else out.push(fresh === pair?.fresh ? replacedBlock(fresh, 'ins', pair, changes) : addedBlock(fresh, changes));
    }
    if (oi < gone.length && nj < added.length) out.push(...matchBlock(gone[oi]!, added[nj]!, changes));
    g = oi + 1;
    a = nj + 1;
  }
  return out;
}

/** Blocks of these kinds, one dropped and one of another kind added in the same place, read as one replaced by the other. */
const REPLACEABLE = new Set(['list', 'table', 'blockquote', 'codeBlock', 'embed']);

interface ReplacedPair {
  old: Block;
  fresh: Block;
  /** Its change, once one of the two is drawn. */
  id?: string;
}

/**
 * The one block of those kinds a run dropped and the one it added, when there is exactly one of each and they are of
 * different kinds. Two with the same words (a list made a quote) are left as dropped and added.
 */
function replacedPair(gone: readonly Block[], added: readonly Block[], known: ReadonlySet<string>): ReplacedPair | null {
  const olds = gone.filter(block => REPLACEABLE.has(block.type) && !known.has(block.id));
  const freshes = added.filter(block => REPLACEABLE.has(block.type) && !known.has(block.id));
  if (olds.length !== 1 || freshes.length !== 1) return null;
  const [old, fresh] = [olds[0]!, freshes[0]!];
  if (old.type === fresh.type) return null;
  const words = blockWords(old);
  if (words && words === blockWords(fresh)) return null;
  return { old, fresh };
}

function blockWords(block: Block): string {
  const own = (block.inline ?? []).map(item => (isAtom(item) ? ' ' : item.ch)).join('');
  return [own, ...(block.children ?? []).map(blockWords)].join(' ').replace(/\s+/g, ' ').trim();
}

/** A replaced block's kind, named inside a sentence. */
function blockNoun(block: Block): string {
  if (block.type === 'list') return isToggleList(block) ? uiText('toggle list') : (LIST_NOUNS[typeof block.attrs?.kind === 'string' ? block.attrs.kind : 'bullet']?.() ?? uiText('list'));
  if (block.type === 'codeBlock') return isContentsLanguage(block.attrs?.language) ? uiText('table of contents') : uiText('code block');
  if (block.type === 'table') return uiText('table');
  if (block.type === 'blockquote') return uiText('quote');
  if (block.type === 'embed') return uiText('embed');
  if (block.type === 'paragraph') return uiText('paragraph');
  return uiText('block');
}

/** One of a replaced pair: the change says what replaced what; the dropped one points to the one that replaced it. */
function replacedBlock(block: Block, op: ChangeOp, pair: ReplacedPair, changes: Changes): Block {
  const now = blockNoun(pair.fresh);
  const summary = uiFormat`${nodeLabel(pair.old)} replaced with ${now}`;
  // What a run dropped is drawn before what it added, so the new one is below.
  pair.id ??= changes.change('replace', summary);
  return marked(block, op, changes.part(pair.id, op, op === 'del' ? uiFormat`Replaced by the ${now} below` : summary, op === 'del'));
}

/** A text written anew: struck out whole, with the new one after it, as one change. */
function replacedText(old: Block, fresh: Block, changes: Changes): Block[] {
  const summary = old.type === fresh.type ? uiFormat`${nodeLabel(fresh)} replaced` : uiFormat`${nodeLabel(old)} replaced with ${blockNoun(fresh)}`;
  const id = changes.change('replace', summary);
  return [marked(old, 'del', changes.part(id, 'del', summary)), marked(fresh, 'ins', changes.part(id, 'ins', summary))];
}

function movedBlock(old: Block, fresh: Block, changes: Changes): Block {
  const [block] = changes.inMove(fresh.id, () => (isText(old) && isText(fresh) ? [mergeText(old, fresh, wordDiff(old, fresh), changes)] : matchBlock(old, fresh, changes)));
  const id = changes.move(fresh.id);
  return { ...block!, suggest: { id: changes.part(id, 'move', summaryOf(changes, id)), op: 'ins' } };
}

const summaryOf = (changes: Changes, id: string) => changes.list.find(change => change.id === id)?.summary ?? MOVED;

/** Where a moved block was: a short note pointing to where it went (rows and cells keep their shape, struck through). */
function ghostOf(old: Block, id: string, down: boolean, changes: Changes): Block {
  const key = changes.part(id, 'moved', MOVED);
  if (old.type === 'tableRow' || old.type === 'cell') return marked(old, 'del', key);
  const text = uiFormat`Moved ${down ? '↓' : '↑'}`;
  const note: Block = { id: `${old.id}~moved`, type: 'paragraph', inline: Array.from(text).map((ch, index) => ({ id: `${old.id}~moved.${index}`, ch })) };
  if (old.type === 'listItem') return { id: `${old.id}~item`, type: 'listItem', suggest: { id: key, op: 'del' }, children: [note] };
  return { ...note, suggest: { id: key, op: 'del' } };
}

function matchBlock(old: Block, fresh: Block, changes: Changes): Block[] {
  if (isText(old) && isText(fresh)) {
    const diff = wordDiff(old, fresh);
    return diff.anew ? replacedText(old, fresh, changes) : [mergeText(old, fresh, diff, changes)];
  }
  if (old.children && fresh.children && old.type === fresh.type) {
    const key = blockChange(old, fresh, changes);
    return [{ ...fresh, ...(key ? { suggest: { id: key, op: 'ins' as const } } : {}), children: mergeBlocks(old.children, fresh.children, changes) }];
  }
  if (!old.children && !fresh.children && !old.inline && !fresh.inline && old.type === fresh.type) {
    const key = blockChange(old, fresh, changes);
    return [key ? { ...fresh, suggest: { id: key, op: 'ins' } } : fresh];
  }
  return [droppedBlock(old, changes), addedBlock(fresh, changes)];
}

/** A kept block whose kind or settings changed: the part key of that change, or `null`. */
function blockChange(old: Block, fresh: Block, changes: Changes): string | null {
  const summary = old.type !== fresh.type ? `${nodeLabel(old)} → ${nodeLabel(fresh)}` : attrsSummary(old, fresh);
  if (!summary) return null;
  return changes.part(changes.change('chg', summary), 'chg', summary);
}

function droppedBlock(block: Block, changes: Changes): Block {
  const summary = uiFormat`${nodeLabel(block)} deleted`;
  const id = changes.change('del', summary);
  // A table of contents has no words of its own to strike through: the preview draws a card that says it was taken out.
  if (isContents(block)) return marked(block, 'del', changes.part(id, 'del', CONTENTS_REMOVED));
  return marked(block, 'del', changes.part(id, 'del', summary));
}

export const CONTENTS_REMOVED = uiText('Table of contents removed');
export const CONTENTS_TEXT_CHANGED = uiText('Text inside the table of contents changed — edits below');

function addedBlock(block: Block, changes: Changes): Block {
  const summary = uiFormat`${nodeLabel(block)} added`;
  return marked(block, 'ins', changes.part(changes.change('ins', summary), 'ins', summary));
}

/** A block and everything in it marked as added or dropped. */
function marked(block: Block, op: ChangeOp, key: string): Block {
  return {
    ...block,
    suggest: { id: key, op },
    ...(block.inline ? { inline: block.inline.map(item => tagged(item, key, op)) } : {}),
    ...(block.children ? { children: block.children.map(child => marked(child, op, key)) } : {}),
  };
}

const tagged = <T extends Inline>(item: T, key: string, op: ChangeOp): T => ({ ...item, suggest: { id: key, op } });

// ---- text ----------------------------------------------------------------------------------------------------------

type KeptItem = { op: 'same'; a: number; b: number };
type ItemStep = KeptItem | { op: 'del'; a: number } | { op: 'ins'; b: number };

/** The change at step `k`: it runs on over the kept items it `crosses` to what changed after them. */
function changeAt(steps: readonly ItemStep[], k: number, crosses: (step: KeptItem) => boolean): ItemStep[] {
  let end = k;
  for (let m = k; m < steps.length; m++) {
    const step = steps[m]!;
    if (step.op !== 'same') end = m + 1;
    else if (!crosses(step)) break;
  }
  return steps.slice(k, end);
}

/** A text block's words compared, one step of `diff` after another. */
function mergeText(old: Block, fresh: Block, { steps }: WordDiff, changes: Changes): Block {
  const a = old.inline ?? [];
  const b = fresh.inline ?? [];
  const head = blockChange(old, fresh, changes);
  const listed = changes.list.length;
  const items: Inline[] = [];
  let k = 0;
  while (k < steps.length) {
    const step = steps[k]!;
    if (step.op === 'same') {
      const delta = marksSummary(a[step.a]!.marks, b[step.b]!.marks);
      if (!delta) {
        items.push(b[step.b]!);
        k++;
        continue;
      }
      const key = changes.part(changes.change('fmt', delta), 'fmt', delta);
      for (let next = steps[k]; next?.op === 'same' && marksSummary(a[next.a]!.marks, b[next.b]!.marks) === delta; next = steps[++k]) items.push(tagged(b[next.b]!, key, 'ins'));
      continue;
    }
    const run = changeAt(steps, k, ({ a: x, b: y }) => isSpace(b[y]!) && !marksSummary(a[x]!.marks, b[y]!.marks));
    k += run.length;
    const gone = run.flatMap(item => (item.op === 'del' ? [a[item.a]!] : []));
    const put = run.flatMap(item => (item.op === 'ins' ? [b[item.b]!] : []));
    const kind: ChangeKind = gone.length && put.length ? 'replace' : put.length ? 'ins' : 'del';
    const summary = textSummary(kind, [...gone, ...put]);
    const id = changes.change(kind, summary);
    const delKey = gone.length ? changes.part(id, 'del', summary) : '';
    const insKey = put.length ? changes.part(id, 'ins', summary) : '';
    for (const item of run) items.push(item.op === 'same' ? b[item.b]! : item.op === 'del' ? tagged(a[item.a]!, delKey, 'del') : tagged(b[item.b]!, insKey, 'ins'));
  }
  const firstChange = changes.list.length > listed ? changes.list[listed]!.id : null;
  // Words typed in a table of contents make it code: the block says so over the edits to its text.
  const note = !head && firstChange && fresh.type === 'codeBlock' && isContentsLanguage(fresh.attrs?.language) ? changes.part(firstChange, 'chg', CONTENTS_TEXT_CHANGED, true) : null;
  const key = head ?? note;
  return { ...fresh, ...(key ? { suggest: { id: key, op: 'ins' as const } } : {}), inline: items };
}

/** "Text added", "Text replaced", "Mention deleted", "Image replaced", "Content added". */
export function textSummary(kind: ChangeKind, items: readonly Inline[]): string {
  if (items.some(item => !isAtom(item)) || !items.length) return kind === 'replace' ? uiText('Text replaced') : kind === 'ins' ? uiText('Text added') : uiText('Text deleted');
  const atoms = items.filter(isAtom);
  const one = atoms.every(item => item.atom === atoms[0]!.atom) && atoms.length === (kind === 'replace' ? 2 : 1);
  const what = (one ? ATOM_LABELS[atoms[atoms.length - 1]!.atom]?.() : undefined) ?? uiText('Content');
  return kind === 'replace' ? uiFormat`${what} replaced` : kind === 'ins' ? uiFormat`${what} added` : uiFormat`${what} deleted`;
}

interface WordDiff {
  /** Over the items of both. */
  steps: ItemStep[];
  /** So little is left of the old words that the text was written anew. */
  anew: boolean;
}

/** Two texts compared word by word: the words first, then the spaces between them, which any two texts share. */
function wordDiff(old: Block, fresh: Block): WordDiff {
  const a = old.inline ?? [];
  const b = fresh.inline ?? [];
  const ta = tokensOf(a);
  const tb = tokensOf(b);
  const keys = (tokens: readonly Token[]) => tokens.map(token => token.key);
  const words = (tokens: readonly Token[], items: readonly Inline[]) => tokens.flatMap((token, at) => (isSpace(items[token.from]!) ? [] : [at]));
  const was = words(ta, a);
  const now = words(tb, b);
  const found: ItemStep[] = [];
  const between = (x: number, i: number, y: number, j: number) => {
    const [gone, put] = [ta.slice(x, i), tb.slice(y, j)];
    for (const step of diffSequences(keys(gone), keys(put))) found.push(...itemSteps(step.op === 'ins' ? undefined : gone[step.a], step.op === 'del' ? undefined : put[step.b]));
  };
  let x = 0;
  let y = 0;
  for (const step of diffSequences(keys(was.map(at => ta[at]!)), keys(now.map(at => tb[at]!)))) {
    if (step.op !== 'same') continue;
    const [i, j] = [was[step.a]!, now[step.b]!];
    between(x, i, y, j);
    found.push(...itemSteps(ta[i], tb[j]));
    [x, y] = [i + 1, j + 1];
  }
  between(x, ta.length, y, tb.length);
  const starts: Starts = { a: new Set(ta.map(token => token.from)), b: new Set(tb.map(token => token.from)) };
  const steps = wholeChanges(found, a, b, starts);
  return { steps, anew: isAnew(steps, a, b, starts) };
}

/** Where the words of both texts start. */
interface Starts {
  a: ReadonlySet<number>;
  b: ReadonlySet<number>;
}

/** Whether so little of a text is left that it was written anew, by its words and what is kept of a word. */
function isAnew(steps: readonly ItemStep[], a: readonly Inline[], b: readonly Inline[], starts: Starts): boolean {
  const pieces = steps.filter((step, index) => {
    const starting = step.op !== steps[index - 1]?.op || (step.op !== 'ins' && starts.a.has(step.a)) || (step.op !== 'del' && starts.b.has(step.b));
    return starting && !isSpace(step.op === 'del' ? a[step.a]! : b[step.b]!);
  });
  const without = (op: ItemStep['op']) => pieces.filter(step => step.op !== op).length;
  const kept = pieces.length - without('same');
  return writtenAnew(without('ins'), without('del'), kept);
}

/** The items of a word both texts have, or one of them. */
function itemSteps(was: Token | undefined, now: Token | undefined): ItemStep[] {
  const steps: ItemStep[] = [];
  if (was && now) for (let n = 0; n < was.to - was.from; n++) steps.push({ op: 'same', a: was.from + n, b: now.from + n });
  else if (was) for (let n = was.from; n < was.to; n++) steps.push({ op: 'del', a: n });
  else if (now) for (let n = now.from; n < now.to; n++) steps.push({ op: 'ins', b: n });
  return steps;
}

/**
 * The steps with each change whole: what it took out, then what it put in, the spaces between two changed words with
 * them ("on Friday" → "Monday" is one replacement). What both sides of a change say after all is kept.
 */
function wholeChanges(steps: readonly ItemStep[], a: readonly Inline[], b: readonly Inline[], starts: Starts): ItemStep[] {
  const out: ItemStep[] = [];
  for (let k = 0; k < steps.length; ) {
    if (steps[k]!.op === 'same') {
      out.push(steps[k++]!);
      continue;
    }
    const run = changeAt(steps, k, step => isSpace(b[step.b]!));
    k += run.length;
    const gone = run.flatMap(each => (each.op === 'ins' ? [] : [each.a]));
    const put = run.flatMap(each => (each.op === 'del' ? [] : [each.b]));
    const was = gone.map(at => a[at]!);
    const now = put.map(at => b[at]!);
    if (was.some(isAtom) || now.some(isAtom)) {
      out.push(...aroundAtoms(gone, put, a, b));
      continue;
    }
    const { head, tail } = sharedEnds(was, now, (x, y) => (x === gone.length || starts.a.has(gone[x]!)) && (y === put.length || starts.b.has(put[y]!)));
    const both = (x: number, y: number): ItemStep => ({ op: 'same', a: gone[x]!, b: put[y]! });
    for (let n = 0; n < head; n++) out.push(both(n, n));
    for (const at of gone.slice(head, gone.length - tail)) out.push({ op: 'del', a: at });
    for (const at of put.slice(head, put.length - tail)) out.push({ op: 'ins', b: at });
    for (let n = tail; n > 0; n--) out.push(both(gone.length - n, put.length - n));
  }
  return out;
}

const said = (items: readonly Inline[]) => items.map(item => (isAtom(item) ? '' : item.ch)).join('');

/**
 * How many characters two texts begin and end with alike: spaces they begin with, for spaces alone, and up to where a
 * word starts in both (`edge`) in scripts that leave no space between words, where the text around decides what is a word.
 */
function sharedEnds(was: readonly Inline[], now: readonly Inline[], edge: (x: number, y: number) => boolean): { head: number; tail: number } {
  const spaces = was.every(isSpace) && now.every(isSpace);
  if (!spaces && !UNSPACED.test(said(was))) return { head: 0, tail: 0 };
  const same = (x: number, y: number) => said([was[x]!]) === said([now[y]!]);
  const most = Math.min(was.length, now.length);
  let head = 0;
  while (head < most && same(head, head)) head++;
  if (spaces) return { head, tail: 0 };
  while (head && !edge(head, head)) head--;
  let tail = 0;
  while (tail < most - head && same(was.length - 1 - tail, now.length - 1 - tail)) tail++;
  while (tail && !edge(was.length - tail, now.length - tail)) tail--;
  return { head, tail };
}

/** A change with atoms in it: the words stay when they are the same on both sides. */
function aroundAtoms(gone: readonly number[], put: readonly number[], a: readonly Inline[], b: readonly Inline[]): ItemStep[] {
  const words = said(gone.map(at => a[at]!));
  if (!words || words !== said(put.map(at => b[at]!))) return [...gone.map(at => ({ op: 'del' as const, a: at })), ...put.map(at => ({ op: 'ins' as const, b: at }))];
  const steps: ItemStep[] = [];
  const left = [...put];
  const takeAtoms = () => {
    while (left.length && isAtom(b[left[0]!]!)) steps.push({ op: 'ins', b: left.shift()! });
  };
  for (const at of gone) {
    if (isAtom(a[at]!)) steps.push({ op: 'del', a: at });
    else {
      takeAtoms();
      steps.push({ op: 'same', a: at, b: left.shift()! });
    }
  }
  takeAtoms();
  return steps;
}

// ---- words for changes ---------------------------------------------------------------------------------------------

const ATOM_LABELS: Record<string, () => string> = {
  hardBreak: () => uiText('Line break'),
  mention: () => uiText('Mention'),
  media: () => uiText('Image'),
  date: () => uiText('Date'),
  dropdown: () => uiText('Dropdown'),
  footnote: () => uiText('Footnote'),
};

const BLOCK_LABELS: Record<string, () => string> = {
  listItem: () => uiText('List item'),
  codeBlock: () => uiText('Code block'),
  horizontalRule: () => uiText('Divider'),
  embed: () => uiText('Embed'),
  table: () => uiText('Table'),
  tableRow: () => uiText('Row'),
  cell: () => uiText('Cell'),
  pending: () => uiText('Placeholder'),
  figure: () => uiText('Captioned block'),
  blockquote: () => uiText('Quote'),
};

const LIST_LABELS: Record<string, () => string> = { bullet: () => uiText('Bulleted list'), ordered: () => uiText('Numbered list'), check: () => uiText('Checklist') };
const LIST_NOUNS: Record<string, () => string> = { bullet: () => uiText('bulleted list'), ordered: () => uiText('numbered list'), check: () => uiText('checklist') };

const isToggleList = (block: Pick<Block, 'attrs'> & { children?: Block[] }) =>
  (block.attrs?.kind ?? 'bullet') === 'bullet' && !!block.children?.length && block.children.every(item => item.attrs?.toggle === true);

const headingLabel = (heading: unknown) => (typeof heading === 'number' && heading > 0 ? uiFormat`Heading ${heading}` : uiText('Paragraph'));
const listLabel = (kind: unknown) => LIST_LABELS[typeof kind === 'string' ? kind : 'bullet']?.() ?? uiText('List');

/** "Paragraph", "Heading 2", "Numbered list", "Code block"… */
export function nodeLabel(block: Pick<Block, 'type' | 'attrs'> & { children?: Block[] }): string {
  if (block.type === 'paragraph') return headingLabel(block.attrs?.heading);
  if (block.type === 'list') return isToggleList(block) ? uiText('Toggle list') : listLabel(block.attrs?.kind);
  if (block.type === 'codeBlock' && isContentsLanguage(block.attrs?.language)) return uiText('Table of contents');
  return BLOCK_LABELS[block.type]?.() ?? uiText('Block');
}

const valueKey = (value: unknown) => JSON.stringify(value ?? null);
const orText = (fallback: string) => (value: unknown) => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : fallback);

const alignWord = (value: unknown) => valueWord(value === 'justify' ? 'justified' : typeof value === 'string' && value !== '' ? value : 'none');

const SPACING_KEYS = ['indent', 'lineSpacing', 'spaceBefore', 'spaceAfter'] as const;
type SpacingKey = (typeof SPACING_KEYS)[number];
const inPoints = (value: number) => uiFormat`${value} pt`;
const pointsWord = (value: number | null) => (value === null ? uiText('default') : inPoints(value));
/** A setting's change: what it was and what it is, after the setting's name. */
type SaidChange = (was: string, now: string) => string;
/** A paragraph's spacing as a change says it; `word` takes the value as stored, `null` for none. */
const SPACING: Record<SpacingKey, { said: SaidChange; word: (value: number | null) => string }> = {
  // An indent counts in steps of half an inch (36 pt).
  indent: { said: (a, b) => uiFormat`Indent: ${a} → ${b}`, word: value => (value === null ? uiText('none') : value % 36 === 0 ? String(value / 36) : inPoints(value)) },
  lineSpacing: {
    said: (a, b) => uiFormat`Line spacing: ${a} → ${b}`,
    word: value => (value === null ? uiText('default') : value === 100 ? uiText('single') : value === 200 ? uiText('double') : String(value / 100)),
  },
  spaceBefore: { said: (a, b) => uiFormat`Space before: ${a} → ${b}`, word: pointsWord },
  spaceAfter: { said: (a, b) => uiFormat`Space after: ${a} → ${b}`, word: pointsWord },
};
/** A stored spacing: a whole number, 0 counting as none but for line spacing; anything else `null`. */
function spacingValue(key: SpacingKey, value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) return null;
  return value === 0 && key !== 'lineSpacing' ? null : value;
}

const TABLE_LOOK: Record<'align' | 'borders', { said: SaidChange; unset: () => string; words: Record<string, () => string> }> = {
  align: {
    said: (a, b) => uiFormat`Table alignment: ${a} → ${b}`,
    unset: () => uiText('none'),
    words: { left: () => uiText('left'), center: () => uiText('center'), right: () => uiText('right'), full: () => uiText('full page width') },
  },
  borders: { said: (a, b) => uiFormat`Table borders: ${a} → ${b}`, unset: () => uiText('all'), words: { none: () => uiSense('none', 'borders'), horizontal: () => uiText('row lines only') } },
};
function tableWord(key: keyof typeof TABLE_LOOK, value: unknown): string | null {
  if (value === null || value === undefined) return TABLE_LOOK[key].unset();
  return typeof value === 'string' && Object.hasOwn(TABLE_LOOK[key].words, value) ? TABLE_LOOK[key].words[value]!() : null;
}

/** What changed in a kept block's settings ("Paragraph → Heading 2", "Code language: plain → js"); `null`: nothing. */
export function attrsSummary(old: Pick<Block, 'type' | 'attrs'>, fresh: Pick<Block, 'type' | 'attrs'>): string | null {
  const a = old.attrs ?? {};
  const b = fresh.attrs ?? {};
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(key => valueKey(a[key]) !== valueKey(b[key]));
  if (!keys.length) return null;
  const has = (key: string) => keys.includes(key);
  const items: string[] = [];
  const from = (said: SaidChange, word: (value: unknown) => string, key: string) => {
    if (has(key) && word(a[key]) !== word(b[key])) items.push(said(word(a[key]), word(b[key])));
  };
  const bare: SaidChange = (was, now) => `${was} → ${now}`;
  switch (fresh.type) {
    case 'paragraph':
      from(bare, headingLabel, 'heading');
      from((was, now) => uiFormat`Text alignment: ${was} → ${now}`, alignWord, 'align');
      for (const key of SPACING_KEYS) from(SPACING[key].said, value => SPACING[key].word(spacingValue(key, value)) ?? '', key);
      break;
    case 'table':
      for (const key of ['align', 'borders'] as const) {
        const before = tableWord(key, a[key]);
        const after = tableWord(key, b[key]);
        if (before !== null && after !== null && before !== after) items.push(TABLE_LOOK[key].said(before, after));
      }
      break;
    case 'list':
      from(bare, listLabel, 'kind');
      from((was, now) => uiFormat`Numbering: ${was} → ${now}`, orText('1'), 'numbering');
      from((was, now) => uiFormat`Start: ${was} → ${now}`, orText('1'), 'start');
      break;
    case 'listItem':
      if (has('checked')) items.push(b.checked === true ? uiText('Checked') : b.checked === false ? uiText('Unchecked') : uiText('Checkbox removed'));
      if (has('toggle') && (a.toggle === true) !== (b.toggle === true)) items.push(b.toggle === true ? uiText('Made toggle') : uiText('Made bullet'));
      break;
    case 'cell': {
      if (has('header')) items.push(b.header === true ? uiText('Made header cell') : uiText('Made body cell'));
      const area = (attrs: Record<string, unknown>) => (Number(attrs.colspan) || 1) * (Number(attrs.rowspan) || 1);
      if (has('colspan') || has('rowspan')) items.push(area(b) > area(a) ? uiText('Merged cells') : uiText('Split cells'));
      from((was, now) => uiFormat`Cell background: ${was} → ${now}`, value => valueWord(orText('none')(value)), 'background');
      from((was, now) => uiFormat`Cell alignment: ${was} → ${now}`, value => valueWord(orText('left')(value)), 'align');
      if (has('colwidth')) items.push(uiText('Column resized'));
      break;
    }
    case 'codeBlock':
      // A table of contents is no language of code: the block became one, or stopped being one.
      if (nodeLabel(old) !== nodeLabel(fresh)) items.push(`${nodeLabel(old)} → ${nodeLabel(fresh)}`);
      else from((was, now) => uiFormat`Code language: ${was} → ${now}`, value => (typeof value === 'string' && value !== '' ? value : uiText('plain')), 'language');
      break;
  }
  return items.length ? several(items) : uiFormat`${nodeLabel(fresh)} changed`;
}

const MARK_LABELS: Record<string, () => string> = {
  bold: () => uiText('Bold'),
  italic: () => uiText('Italic'),
  underline: () => uiText('Underline'),
  strike: () => uiText('Strikethrough'),
  code: () => uiText('Code'),
  link: () => uiText('Link'),
  highlight: () => uiText('Highlight'),
  fontSize: () => uiText('Font size'),
  fontFamily: () => uiText('Font'),
  baseline: () => uiText('Superscript or subscript'),
};
/** A colour's name where it starts a change's words. */
const COLOR_NAMES: Record<string, () => string> = {
  grey: () => uiText('Grey'),
  red: () => uiText('Red'),
  orange: () => uiText('Orange'),
  yellow: () => uiText('Yellow'),
  green: () => uiText('Green'),
  teal: () => uiText('Teal'),
  blue: () => uiText('Blue'),
  purple: () => uiText('Purple'),
  pink: () => uiText('Pink'),
  'theme-muted': () => uiText('Theme-muted'),
  'theme-accent-light': () => uiText('Theme-accent-light'),
  'theme-accent': () => uiText('Theme-accent'),
  'theme-accent-dark': () => uiText('Theme-accent-dark'),
  'theme-surface': () => uiText('Theme-surface'),
  'theme-header': () => uiText('Theme-header'),
  'theme-accent-tint': () => uiText('Theme-accent-tint'),
};
const SUMMARY_ORDER = ['bold', 'italic', 'underline', 'strike', 'code', 'link', 'highlight', 'textColor', 'fontSize', 'fontFamily', 'baseline'] as const;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const colorName = (color: string) => (Object.hasOwn(COLOR_NAMES, color) ? COLOR_NAMES[color]!() : (ownColorWord(color) ?? capital(color)));
const highlightColor = (value: unknown) => (typeof value === 'string' && value !== '' ? value : 'yellow');
const textColor = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

/** A link as the change says it: its scheme, host and path, shortened. */
export function shortLink(href: unknown): string | null {
  if (typeof href !== 'string' || !href.trim()) return null;
  const value = href.trim().replace(/\s+/g, ' ');
  const cut = (text: string) => (Array.from(text).length > 40 ? `${Array.from(text).slice(0, 40).join('')}…` : text);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return cut(value.split(/[?#]/)[0]!) || null;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : cut(url.pathname)}`;
  if (url.protocol === 'mailto:' || url.protocol === 'tel:') return `${url.protocol}${cut(url.pathname)}`;
  return url.protocol;
}

const FONT_WORDS: Record<string, string> = {
  sans: uiText('Sans'),
  serif: uiText('Serif'),
  mono: uiText('Mono'),
  arial: 'Arial',
  courier: 'Courier New',
  georgia: 'Georgia',
  helvetica: 'Helvetica',
  times: 'Times New Roman',
  verdana: 'Verdana',
};
const BASELINE_WORDS: Record<string, string> = { super: uiText('Superscript'), sub: uiText('Subscript') };

/** A size in points as the change says it ("10.5"): whole or half points from 1 to 400; else `null`. */
function sizeWord(value: unknown): string | null {
  const points = typeof value === 'string' ? Number(value) : NaN;
  // Only the plain way of writing it counts: "10.5", not "10.50" or "010.5".
  return String(points) === value && points >= 1 && points <= 400 && Number.isInteger(points * 2) ? value : null;
}

/** How a size, font or baseline reads in a change: its own words, or `null` when it has none. */
const TEXT_STYLE_WORDS = {
  fontSize: {
    noun: () => uiText('Font size'),
    word: sizeWord,
    added: (word: string) => uiFormat`Font size ${word} added`,
    removed: (word: string) => uiFormat`Font size ${word} removed`,
    swapped: (a: string, b: string) => uiFormat`Font size ${a} → ${b}`,
  },
  fontFamily: {
    noun: () => uiText('Font'),
    word: (value: unknown) => (typeof value === 'string' ? (FONT_WORDS[value] ?? null) : null),
    added: (word: string) => uiFormat`${word} font added`,
    removed: (word: string) => uiFormat`${word} font removed`,
    swapped: (a: string, b: string) => uiFormat`Font ${a} → ${b}`,
  },
  baseline: {
    noun: () => uiText('Superscript or subscript'),
    word: (value: unknown) => (typeof value === 'string' ? (BASELINE_WORDS[value] ?? null) : null),
    added: (word: string) => uiFormat`${word} added`,
    removed: (word: string) => uiFormat`${word} removed`,
    swapped: (a: string, b: string) => `${a} → ${b}`,
  },
} as const;

function textStyleChange(name: keyof typeof TEXT_STYLE_WORDS, was: unknown, now: unknown): string {
  const words = TEXT_STYLE_WORDS[name];
  const before = words.word(was);
  const after = words.word(now);
  if (was === undefined) return after === null ? uiFormat`${words.noun()} added` : words.added(after);
  if (now === undefined) return before === null ? uiFormat`${words.noun()} removed` : words.removed(before);
  return before === null || after === null || before === after ? uiFormat`${words.noun()} changed` : words.swapped(before, after);
}

/** What changed in a run's formatting ("Bold added", "Link added: https://a.com", "Highlight yellow → green"); `null`: none. */
export function marksSummary(before: Marks | undefined, after: Marks | undefined): string | null {
  const items: string[] = [];
  for (const name of SUMMARY_ORDER) {
    const was = before?.[name];
    const now = after?.[name];
    if ((was ?? undefined) === (now ?? undefined)) continue;
    const label = name === 'code' && (was === 'latex' || now === 'latex') ? uiText('Formula') : (MARK_LABELS[name]?.() ?? capital(name));
    if (name === 'fontSize' || name === 'fontFamily' || name === 'baseline') {
      items.push(textStyleChange(name, was, now));
      continue;
    }
    if (was === undefined) {
      if (name === 'highlight') items.push(uiFormat`${colorName(highlightColor(now))} highlight added`);
      else if (name === 'textColor') items.push(textColor(now) ? uiFormat`${colorName(textColor(now)!)} text color added` : uiText('Text color added'));
      else if (name === 'link') items.push(shortLink(now) ? uiFormat`Link added: ${shortLink(now)}` : uiText('Link added'));
      else items.push(uiFormat`${label} added`);
    } else if (now === undefined) {
      if (name === 'highlight') items.push(uiFormat`${colorName(highlightColor(was))} highlight removed`);
      else if (name === 'textColor') items.push(textColor(was) ? uiFormat`${colorName(textColor(was)!)} text color removed` : uiText('Text color removed'));
      else if (name === 'link') items.push(shortLink(was) ? uiFormat`Link removed: ${shortLink(was)}` : uiText('Link removed'));
      else items.push(uiFormat`${label} removed`);
    } else if (name === 'highlight') items.push(uiFormat`Highlight ${valueWord(highlightColor(was))} → ${valueWord(highlightColor(now))}`);
    else if (name === 'textColor') items.push(textColor(was) && textColor(now) ? uiFormat`Text color ${valueWord(textColor(was)!)} → ${valueWord(textColor(now)!)}` : uiText('Text color changed'));
    else if (name === 'link') {
      const x = shortLink(was);
      const y = shortLink(now);
      items.push(x !== null && y !== null && x !== y ? uiFormat`Link changed: ${x} → ${y}` : uiText('Link changed'));
    } else items.push(uiFormat`${label} changed`);
  }
  return items.length ? clauses(items) : null;
}

// ---- sequences -----------------------------------------------------------------------------------------------------

/** Index pairs of the blocks both lists hold (by id), in order: the longest such run. */
function commonById(before: readonly Block[], after: readonly Block[]): Array<readonly [number, number]> {
  const at = new Map<string, number>();
  before.forEach((block, index) => {
    if (!at.has(block.id)) at.set(block.id, index);
  });
  const pairs: Array<readonly [number, number]> = [];
  const seen = new Set<string>();
  after.forEach((block, index) => {
    const old = at.get(block.id);
    if (old !== undefined && !seen.has(block.id)) {
      seen.add(block.id);
      pairs.push([old, index]);
    }
  });
  return longestIncreasing(pairs);
}

/** The longest run of pairs whose first indexes increase (their second ones already do). */
function longestIncreasing(pairs: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  const tails: number[] = [];
  const back: number[] = new Array<number>(pairs.length).fill(-1);
  pairs.forEach(([value], index) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![0] < value) lo = mid + 1;
      else hi = mid;
    }
    back[index] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = index;
  });
  const out: Array<readonly [number, number]> = [];
  for (let index = tails.length ? tails[tails.length - 1]! : -1; index >= 0; index = back[index]!) out.push(pairs[index]!);
  return out.reverse();
}

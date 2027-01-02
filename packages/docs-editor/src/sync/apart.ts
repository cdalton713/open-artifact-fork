/**
 * What a page wrote while it could not reach the server, laid on the tab as it is when it can again.
 *
 * The page's ops go on the tab one by one, as they do online; what tells the two cases apart is the version both sides
 * started from. With it the two are joined ({@link mergeApart}): words both sides changed stay as the tab has them and
 * the page's go beside them as a suggestion of the person's, for them to choose; what the page deleted and someone else
 * wrote in stays; and words whose place is gone go where the join puts them, or after the table whose cell they were in.
 */
import { type ApartMerge, applyOps, type Block, blockText, type DocState, findBlock, type Inline, isAtom, isText, type LineClash, mergeApart, proposalIds, Refusal, type Session, type SuggestionInfo, subtreeIds, walk, type WordClash } from '@openartifactsai/docs-core';
import { blockToJson, blockToPage, itemOf, itemsToJson } from './page.ts';
import { type Joining, type ToCheck, toCheck } from './to-check.ts';

type Json = Record<string, unknown>;
type ErasedLookup = (id: string) => SuggestionInfo | undefined;

/** The page's ops of one step; `landed`: the tab has what they made already. */
export interface Step {
  ops: readonly Json[];
  landed?: boolean;
}

/** Two versions of one place, as the suggestion that offers the page's names them. */
export interface Clash {
  suggestion: string;
  block: string;
  /** `line`: the block was deleted, and the suggestion brings back what the person wrote in it. */
  kind: 'words' | 'line';
  mine: string;
  theirs: string;
}

/** Words the page deleted that stay, and the block they are in. */
export interface KeptWords {
  block: string;
  text: string;
}

/** Words the page wrote in a cell that is gone, now in a paragraph (`block`) of their own. */
export interface OwnParagraph extends KeptWords {
  /** The block someone else deleted around them, when that can be told. */
  gone: string | null;
}

export interface Rejoined {
  doc: DocState;
  /** For each step, the ops that still go out. */
  steps: Json[][];
  /** What makes the tab the two joined. */
  repair: Json[];
  clashes: Clash[];
  /** Words the page deleted that stay, for someone else wrote in them. */
  kept: KeptWords[];
  aside: OwnParagraph[];
  toCheck: ToCheck[];
  /** The ids of what the page wrote that found no place. */
  unplaced: Set<string>;
}

const chars = (first: string, last = first): Json => ({ kind: 'chars', range: [first, last] });
const blocks = (...ids: string[]): Json => ({ kind: 'blocks', ids });
const said = (items: readonly Inline[]): string => items.map(item => (isAtom(item) ? '' : item.ch)).join('');

/** Runs of a list whose items pass `take`. */
function runsOf<T>(items: readonly T[], take: (item: T) => boolean): T[][] {
  const runs: T[][] = [];
  items.forEach((item, index) => {
    if (!take(item)) return;
    if (index && take(items[index - 1]!)) runs.at(-1)!.push(item);
    else runs.push([item]);
  });
  return runs;
}

class Laying {
  doc: DocState;
  private readonly session: Session;
  private readonly erased: ErasedLookup;

  constructor(doc: DocState, session: Session, erased: ErasedLookup) {
    this.doc = doc;
    this.session = session;
    this.erased = erased;
  }

  /** Makes the ops on the tab; answers false (and makes none of them) when it refuses one. */
  make(ops: readonly Json[]): boolean {
    if (!ops.length) return true;
    try {
      this.doc = applyOps(this.doc, [...ops], this.session, { erased: this.erased }).doc;
      return true;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return false;
    }
  }

  /** The op as the page writes it: with the ids its parts get. */
  put(op: Json, count: number): Json | null {
    const made = { ...op, ids: { from: `${this.session.sess}.${this.session.next}`, count } };
    this.session.next += count;
    return this.make([made]) ? made : null;
  }
}

/** A split at the end of a line goes after what someone else wrote on there, where the join leaves that in the line. */
function splitLater(op: Json, doc: DocState, joined: DocState): Json {
  const { range } = (op.target ?? {}) as { range?: [string, string] };
  if (op.op !== 'split' || op.side !== 'after' || !range) return op;
  const lineWith = (blocks: Block[]): Inline[] => [...walk(blocks)].find(({ block }) => block.inline?.some(({ id }) => id === range[1]))?.block.inline ?? [];
  const stay = new Set(lineWith(joined.blocks).map(({ id }) => id));
  const line = lineWith(doc.blocks);
  let at = line.findIndex(({ id }) => id === range[1]);
  while (at >= 0 && at + 1 < line.length && stay.has(line[at + 1]!.id)) at++;
  return at < 0 || line[at]!.id === range[1] ? op : { ...op, target: chars(line[at]!.id) };
}

/** A delete without what the joined tab keeps, as deletes of what is left; a join of lines that stay apart is none. */
function trimmed(op: Json, doc: DocState, held: ReadonlySet<string>): Json[] {
  const target = op.target as { kind?: string; range?: [string, string]; ids?: string[] } | undefined;
  if (op.op === 'join' && target?.ids?.slice(1).some(id => held.has(id))) return [];
  if (op.op !== 'delete' || op.suggest !== undefined) return [op];
  if (target?.kind === 'chars' && target.range) {
    const [first, last] = target.range;
    for (const { block } of walk(doc.blocks)) {
      const from = block.inline?.findIndex(({ id }) => id === first) ?? -1;
      const to = block.inline?.findIndex(({ id }) => id === last) ?? -1;
      if (from < 0 || to < from) continue;
      const going = block.inline!.slice(from, to + 1);
      if (!going.some(({ id }) => held.has(id))) return [op];
      return runsOf(going, ({ id }) => !held.has(id)).map(run => ({ ...op, target: chars(run[0]!.id, run.at(-1)!.id) }));
    }
    return [op];
  }
  if (target?.kind !== 'blocks' || !target.ids) return [op];
  const isBlankLine = ({ id, inline }: Block): boolean => !held.has(id) && !!inline && !inline.length;
  // The empty line a container was left with stays: it would get another, under an id the page can't foresee.
  const going = ({ id, children = [] }: Block): string[] => (!held.has(id) ? [id] : children.every(isBlankLine) ? [] : children.flatMap(going));
  const ids = target.ids.flatMap(id => {
    const found = findBlock(doc, id);
    return found ? going(found.block) : [id];
  });
  return ids.length === target.ids.length && ids.every((id, index) => id === target.ids![index]) ? [op] : ids.length ? [{ ...op, target: blocks(...ids) }] : [];
}

/**
 * Lays `steps` (what the page did since `base`) on the tab as it is now. `null` when there is no telling what met what:
 * the ops then go on the tab as they do online.
 */
export function rejoin(base: DocState, site: DocState, steps: readonly Step[], session: Session, erased: ErasedLookup, newSuggestion: () => string): Rejoined | null {
  const own = new Laying(base, session, erased);
  if (!steps.every(({ ops }) => own.make(ops))) return null;
  const joined = mergeApart(base, own.doc, site);
  if (!joined) return null;
  const rejected = onTheirOwn(joined.doc, base, site, newSuggestion);
  const held = new Set(joined.doc.blocks.flatMap(subtreeIds));
  const laying = new Laying(site, session, erased);
  // A table or a row the page deleted that stays after all has the site's cells, too.
  const asThere = [...joined.reshaped, ...[...walk(joined.doc.blocks)].flatMap(({ block: { id, type } }) => ((type === 'table' || type === 'tableRow') && !findBlock(own.doc, id) ? [id] : []))];
  const cells = cellsOf(asThere, base, own.doc, site);
  const left = steps.map(({ ops, landed }) => {
    if (landed) return [];
    const going = cells.size ? ops.flatMap(op => outsideCells(op, laying.doc, cells, asThere)) : ops;
    if (!going.some(({ op }) => op === 'delete' || op === 'join' || op === 'split') && laying.make(going)) return [...going];
    return going.flatMap(op => trimmed(splitLater(op, laying.doc, joined.doc), laying.doc, held).filter(part => laying.make([part])));
  });

  const repair: Json[] = [];
  const mend = (op: Json, count = 0): boolean => {
    const made = count ? laying.put(op, count) : laying.make([op]) ? op : null;
    if (made) repair.push(made);
    return !!made;
  };
  settleLines(laying, joined.doc, held, mend);
  settleBlocks(laying, joined.doc, new Set(joined.kept.map(({ id }) => id)), mend);
  settleRows(laying, joined.doc, held, mend);

  const clashes: Clash[] = [];
  const unplaced = new Set<string>();
  const lose = (ids: readonly string[]): void => ids.forEach(id => unplaced.add(id));
  const kept = joined.kept.map(block => ({ block: block.id, text: blockText(block) }));
  for (const clash of joined.words) {
    if (!said(clash.mine).trim() && !clash.mine.some(isAtom)) {
      if (said(clash.site).trim()) kept.push({ block: clash.block, text: said(clash.site) });
      continue;
    }
    const suggestion = newSuggestion();
    if (mend(wordsBeside(clash, suggestion), clash.mine.length)) clashes.push({ suggestion, block: clash.block, kind: 'words', mine: said(clash.mine), theirs: said(clash.site) });
    else lose(clash.mine.map(({ id }) => id));
  }
  for (const clash of joined.lines) {
    if (!blockText(clash.block).trim()) continue;
    const suggestion = newSuggestion();
    if (lineBack(clash, suggestion, own.doc).some(({ op, count }) => mend(op, count))) clashes.push({ suggestion, block: clash.block.id, kind: 'line', mine: blockText(clash.block), theirs: '' });
    else lose(subtreeIds(clash.block));
  }
  const aside: OwnParagraph[] = [];
  const last = new Map<string, string>();
  for (const { table, block, gone } of joined.aside) {
    const after = last.get(table) ?? table;
    const { part, suggest } = unsuggested(block);
    const op = { op: 'insert', target: blocks(after), side: 'after', with: blockSource([part]), ...(suggest ? { suggest: newSuggestion() } : {}) };
    if (!mend(op, subtreeIds(part).length)) {
      lose(subtreeIds(block));
      continue;
    }
    const { siblings, index } = findBlock(laying.doc, after)!;
    last.set(table, siblings[index + 1]!.id);
    aside.push({ block: last.get(table)!, text: blockText(block), gone });
  }
  const stands = new Set(laying.doc.blocks.flatMap(subtreeIds));
  for (const id of held) if (!stands.has(id)) unplaced.add(id);
  lose(unaccounted({ base, mine: own.doc, site, doc: laying.doc }, joined));
  return { doc: laying.doc, steps: left, repair, clashes, kept, aside, toCheck: [...rejected, ...toCheck({ base, mine: own.doc, site, doc: laying.doc })], unplaced };
}

/** What the page wrote that is neither in the tab nor in anything the join tells of. */
export function unaccounted({ base, mine, site, doc }: Joining, { words, lines, aside, matched }: Pick<ApartMerge, 'words' | 'lines' | 'aside' | 'matched'>): string[] {
  const told = new Set([
    ...[base, site, doc].flatMap(version => version.blocks.flatMap(subtreeIds)),
    ...[...lines, ...aside].flatMap(({ block }) => subtreeIds(block)),
    ...words.flatMap(clash => clash.mine.map(({ id }) => id)),
    ...matched,
  ]);
  return [...walk(mine.blocks)].flatMap(({ block }) => (block.inline ?? []).flatMap(item => (told.has(item.id) || (!isAtom(item) && !item.ch.trim()) ? [] : [item.id])));
}

/** What these tables and rows are made of in any of the versions, but for the lines in their cells. */
function cellsOf(grids: readonly string[], ...versions: DocState[]): Set<string> {
  const parts = versions.flatMap(doc => grids.flatMap(id => findBlock(doc, id)?.block.children ?? []));
  return new Set([...walk(parts)].flatMap(({ block }) => (isText(block) ? [] : [block.id])));
}

/** An op without what it does to the cells of `grids`, or to the lines in them as a whole; what it writes in those lines goes on. */
function outsideCells(op: Json, doc: DocState, cells: ReadonlySet<string>, grids: readonly string[]): Json[] {
  const within = (id: string): boolean => cells.has(id) || cells.has(findBlock(doc, id)?.parent?.id ?? '');
  const idsOf = (target: unknown): string[] => (target as { kind?: string; ids?: string[] } | undefined)?.ids ?? [];
  const isInto = ({ target, side }: Json): boolean => idsOf(target).some(id => within(id) || (grids.includes(id) && (side === 'start' || side === 'end')));
  if (op.op === 'split' || op.op === 'join') {
    const [first] = (op.target as { range?: string[] }).range ?? [];
    const lines = first ? [...walk(doc.blocks)].flatMap(({ block }) => (block.inline?.some(({ id }) => id === first) ? [block.id] : [])) : idsOf(op.target);
    return lines.some(within) ? [] : [op];
  }
  if (op.op === 'insert') return (op.with as Json).as !== 'inline' && isInto(op) ? [] : [op];
  const own = idsOf(op.target);
  if (op.op === 'set') return own.some(id => cells.has(id) || grids.includes(id)) ? [] : [op];
  if (op.op === 'move' && isInto(op.to as Json)) return [];
  const left = own.filter(id => !within(id));
  return left.length === own.length ? [op] : left.length ? [{ ...op, target: blocks(...left) }] : [];
}

/** A block without the marks of a suggestion someone was making in it. */
function unsuggested(block: Block): { part: Block; suggest: boolean } {
  let suggest = false;
  const plain = <P extends Block | Inline>(part: P): P => {
    const { suggest: own, ...rest } = part;
    suggest ||= own?.op === 'ins';
    return rest as P;
  };
  return { part: { ...plain(block), ...(block.inline ? { inline: block.inline.map(plain) } : {}) }, suggest };
}

/** Gives what the page added to suggestions decided meanwhile suggestions of their own; answers those of them that were rejected. */
function onTheirOwn(joined: DocState, base: DocState, site: DocState, newSuggestion: () => string): ToCheck[] {
  const marked = (doc: DocState): Array<{ part: Block | Inline; block: string }> =>
    [...walk(doc.blocks)].flatMap(({ block }) => [block, ...(block.inline ?? [])].flatMap(part => (part.suggest ? [{ part, block: block.id }] : [])));
  const open = new Set(proposalIds(site.blocks));
  const was = marked(base).filter(({ part }) => !open.has(part.suggest!.id));
  const there = new Set(site.blocks.flatMap(subtreeIds));
  const own = new Map<string, string>();
  const out: ToCheck[] = [];
  for (const { part, block } of marked(joined)) {
    const suggest = part.suggest!;
    const before = was.filter(({ part: { suggest: had } }) => had!.id === suggest.id && had!.op === 'ins');
    if (there.has(part.id) || suggest.op !== 'ins' || !before.length) continue;
    if (!own.has(suggest.id)) {
      own.set(suggest.id, newSuggestion());
      const text = before.map(({ part: item }) => ('ch' in item ? item.ch : '')).join('');
      if (!before.some(({ part: { id } }) => there.has(id))) out.push({ kind: 'rejected', block, text, suggestion: own.get(suggest.id)!, rejected: suggest.id });
    }
    part.suggest = { ...suggest, id: own.get(suggest.id)! };
  }
  return out;
}

/** Makes each line what the join has there. */
function settleLines(laying: Laying, joined: DocState, held: ReadonlySet<string>, mend: (op: Json, count?: number) => boolean): void {
  const lines = new Map([...walk(laying.doc.blocks)].flatMap(({ block }) => (isText(block) ? [[block.id, block] as const] : [])));
  const stands = new Set(laying.doc.blocks.flatMap(subtreeIds));
  for (const { block: want } of walk(joined.blocks)) {
    const have = lines.get(want.id);
    if (!have || (have.inline!.length === want.inline!.length && have.inline!.every(({ id }, index) => id === want.inline![index]!.id))) continue;
    const missing = runsOf(want.inline!, ({ id }) => !stands.has(id)).flatMap(bySuggestion);
    for (const run of missing) {
      const before = want.inline!.slice(0, want.inline!.indexOf(run[0]!)).reverse().find(({ id }) => have.inline!.some(item => item.id === id) || missing.some(other => other !== run && other.at(-1)!.id === id));
      mend({ op: 'insert', ...(before ? { target: chars(before.id), side: 'after' } : { target: blocks(want.id), side: 'start' }), ids: run.map(({ id }) => id), ...suggested(run, laying.doc, inlineSource) });
    }
    for (const run of runsOf(have.inline!, ({ id }) => !held.has(id))) mend({ op: 'delete', target: chars(run[0]!.id, run.at(-1)!.id) });
  }
}

/** Adds the blocks of the join that found no place; those that stay after all (`kept`) go back where they stood. */
function settleBlocks(laying: Laying, joined: DocState, kept: ReadonlySet<string>, mend: (op: Json) => boolean): void {
  const place = (list: readonly Block[], parent: string | null): void => {
    let after: string | null = null;
    for (const block of list) {
      const known = findBlock(laying.doc, block.id);
      const where = after ? { target: blocks(after), side: 'after' } : { target: parent ? blocks(parent) : { kind: 'root' }, side: 'start' };
      if (!known) mend({ op: 'insert', ...where, ids: subtreeIds(block), ...suggested([block], laying.doc, blockSource) });
      else if (kept.has(block.id) && (known.siblings[known.index - 1]?.id ?? null) !== after) mend({ op: 'move', target: blocks(block.id), to: where });
      if (known) place(block.children ?? [], block.id);
      if (findBlock(laying.doc, block.id)) after = block.id;
    }
  };
  place(joined.blocks, null);
}

/** Gives each row of a table the cells the join has there, in its order. */
function settleRows(laying: Laying, joined: DocState, held: ReadonlySet<string>, mend: (op: Json) => boolean): void {
  for (const { block: want } of walk(joined.blocks)) {
    if (want.type !== 'tableRow') continue;
    const cells = () => findBlock(laying.doc, want.id)?.block.children?.map(({ id }) => id) ?? [];
    const surplus = cells().filter(id => !held.has(id));
    if (surplus.length) mend({ op: 'delete', target: blocks(...surplus) });
    want.children!.forEach(({ id }, index) => {
      const have = cells();
      if (!have.includes(id) || have[index] === id) return;
      mend({ op: 'move', target: blocks(id), to: index ? { target: blocks(want.children![index - 1]!.id), side: 'after' } : { target: blocks(want.id), side: 'start' } });
    });
  }
}

/** A run cut where one suggestion's words end and others begin: an op makes one suggestion. */
function bySuggestion(run: Inline[]): Inline[][] {
  const out: Inline[][] = [];
  for (const item of run) {
    const last = out.at(-1);
    if (last && last[0]!.suggest?.id === item.suggest?.id) last.push(item);
    else out.push([item]);
  }
  return out;
}

/** What an insert carries to put `parts` in: those that start a suggestion name it on the op, not on themselves. */
function suggested<T extends Block | Inline>(parts: readonly T[], doc: DocState, source: (parts: readonly T[]) => Json): Json {
  const suggest = parts[0]!.suggest;
  if (suggest?.op !== 'ins' || proposalIds(doc.blocks).includes(suggest.id)) return { with: source(parts) };
  const plain = <P extends Block | Inline>(part: P): P => {
    const { suggest: own, ...rest } = part;
    const out = (own?.id === suggest.id ? rest : part) as P;
    if (!('type' in out)) return out;
    return { ...out, ...(out.inline ? { inline: out.inline.map(plain) } : {}), ...(out.children ? { children: out.children.map(plain) } : {}) };
  };
  return { with: source(parts.map(plain)), suggest: suggest.id };
}

const inlineSource = (items: readonly Inline[]): Json => ({ as: 'inline', from: { kind: 'inline', content: itemsToJson(items.map(itemOf)) } });
const blockSource = (list: readonly Block[]): Json => ({ as: 'blocks', from: { kind: 'blocks', content: list.map(block => blockToJson(blockToPage(block))) } });

function wordsBeside({ block, mine, site, after }: WordClash, suggest: string): Json {
  if (site.length) return { op: 'replace', target: chars(site[0]!.id, site.at(-1)!.id), with: inlineSource(mine), suggest };
  return { op: 'insert', ...(after ? { target: chars(after), side: 'after' } : { target: blocks(block), side: 'start' }), with: inlineSource(mine), suggest };
}

/** The ways to bring a deleted line back, the nearest to what it was first. */
function lineBack({ block, parent, after }: LineClash, suggest: string, mine: DocState): Array<{ op: Json; count: number }> {
  const at = (list: Block[], [to, side]: [string | null, string | null]): { op: Json; count: number } => ({
    op: { op: 'insert', ...(side ? { target: blocks(side), side: 'after' } : { target: to ? blocks(to) : { kind: 'root' }, side: 'start' }), with: blockSource(list), suggest },
    count: list.flatMap(subtreeIds).length,
  });
  const ways = [at([block], [parent, after])];
  const around = findBlock(mine, block.id)?.parent;
  if (around && !parent) ways.push(at([{ ...around, children: [block] }], [null, after]));
  const lines = [...walk([block])].flatMap(({ block: line }) => (isText(line) && line.inline!.length ? [{ id: line.id, type: 'paragraph' as const, inline: line.inline! }] : []));
  if (lines.length) ways.push(at(lines, [null, after]), at(lines, [null, null]));
  return ways;
}

/**
 * Joins two versions of a tab that were edited apart since they were the same: this computer's copy and the site's.
 *
 * Every block, character and chip has an id that is never given twice, so nothing here compares text. What one side
 * added or changed is kept, what one side deleted goes, and only these are conflicts:
 *
 * - a block one side deleted whole and the other wrote in or changed (`deleted-here`, `deleted-there`);
 * - words both sides took away and put others in their place, different ones (`changed`, field `words`): side by side,
 *   as in a doc two people have open, "120" and "130" for one "100" would read "130120", with nobody there to see it;
 * - the same setting of a block, or the same mark of its words, set to different values (`changed`, with the fields);
 * - a block both sides moved, to different places (`changed`, field `place`);
 * - a table whose columns one side took away while the other filled them in a new row, or one with merged cells whose
 *   grid both changed (`changed`, field `columns`);
 * - a tab the two sides' changes leave in no valid shape ({@link WHOLE_TAB}).
 *
 * How the words are joined. A tab is read as one line of tokens: each text block's start, then its characters. The two
 * lines are joined by id: what a side added stands after the token it stood after there. Then the line is cut into
 * blocks again at the starts that are left. So a paragraph split on one side and typed in on the other, split twice, or
 * joined to the one before while someone wrote in it, comes out as it would have in one doc edited by both.
 *
 * Both sides adding at one place: the site's words come first. Pure: the same three versions give the same result.
 */
import { footnoteAtomKey, footnoteKeyFrom, footnoteKeysIn, noteKeyOf, settleFootnotes } from './footnotes.ts';
import { type Block, type DocState, type Inline, type SuggestionInfo, blockText, clone, docToDisk, isAtom, isContainer, isText, proposalIds, shapeProblems, subtreeIds, walk } from './model.ts';

export type MergeSide = 'mine' | 'site';

export interface TabConflict {
  /** The block it is about, or {@link WHOLE_TAB}: what an answer names. */
  id: string;
  kind: 'changed' | 'deleted-here' | 'deleted-there';
  /** The start of the block's words, as the side that has it holds them. */
  label: string;
  /** For `changed`: `words`, the settings (`attrs.style`), the marks (`marks.highlight`), `place` or `columns`. */
  fields?: string[];
}

export interface TabMerge {
  /** The joined tab. While conflicts are left, it has this computer's version at each. */
  doc: DocState;
  /** Those with no answer. */
  conflicts: TabConflict[];
}

/** Words both sides changed while they were apart, or one side changed and the other took away. */
export interface WordClash {
  block: string;
  /** What each side has there: whole words, with what stayed of them. Empty: that side took them away. */
  mine: Inline[];
  site: Inline[];
  /** The item of the joined tab the place comes after (`null`: it starts the block). */
  after: string | null;
}

/** A block the site deleted and this side wrote in. */
export interface LineClash {
  /** As this side has it. */
  block: Block;
  /** The container of the joined tab it stood in (`null`: the tab itself), and the block there it came after. */
  parent: string | null;
  after: string | null;
}

/** What this side wrote in a cell the joined tab doesn't have. */
export interface Aside {
  /** The table the cell was in. */
  table: string;
  /** The words, as a block of their own. */
  block: Block;
  /** What the site deleted around them, when that can be told. */
  gone: string | null;
}

/** Two versions edited apart by people who come back to one doc: the site's version stands at each clash. */
export interface ApartMerge {
  doc: DocState;
  words: WordClash[];
  lines: LineClash[];
  /** The blocks this side deleted and the site wrote in, as they stay. */
  kept: Block[];
  aside: Aside[];
  /** The tables both sides gave other cells that can't be joined: their cells are the site's. */
  reshaped: string[];
  /** What this side wrote where the site wrote the same: the site's stands for both. */
  matched: string[];
}

/** The conflict of a tab that can only be taken whole from one side. */
export const WHOLE_TAB = '';

const ROOT = '';
const LABEL_MAX = 60;

interface Entry {
  id: string;
  /** The block without its content, or the character or chip. */
  self: Record<string, unknown>;
  item: boolean;
  text: boolean;
  parent: string;
}

/** One version, by id. */
interface Version {
  doc: DocState;
  entries: Map<string, Entry>;
  /** Each container's blocks (`''`: the tab's), and each text block's items. */
  children: Map<string, string[]>;
  /** The tokens: text block starts and items, in reading order. */
  flow: string[];
}

function versionOf(doc: DocState): Version {
  const entries: Version['entries'] = new Map();
  const children: Version['children'] = new Map([[ROOT, doc.blocks.map((block) => block.id)]]);
  const flow: string[] = [];
  for (const { block, parent } of walk(doc.blocks)) {
    const { inline, children: blocks, ...self } = block;
    entries.set(block.id, { id: block.id, self: self as unknown as Record<string, unknown>, item: false, text: isText(block), parent: parent?.id ?? ROOT });
    children.set(block.id, (inline ?? blocks ?? []).map((part) => part.id));
    if (!isText(block)) continue;
    flow.push(block.id);
    for (const item of inline ?? []) {
      entries.set(item.id, { id: item.id, self: item as unknown as Record<string, unknown>, item: true, text: false, parent: block.id });
      flow.push(item.id);
    }
  }
  return { doc, entries, children, flow };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Equal values, whatever order their keys stand in; a key that is `undefined` is one that is not there. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  if (!isRecord(a) || !isRecord(b)) return false;
  for (const key of Object.keys(a)) if (a[key] !== undefined && !sameValue(a[key], b[key])) return false;
  for (const key of Object.keys(b)) if (b[key] !== undefined && a[key] === undefined) return false;
  return true;
}

/** Joins two values field by field; `differ` is told of each field both set differently, and says whose stays. */
export function joinFields(base: unknown, mine: unknown, site: unknown, differ: (path: string) => MergeSide, path = ''): unknown {
  if (sameValue(mine, site) || sameValue(base, mine)) return site;
  if (sameValue(base, site)) return mine;
  if (isRecord(mine) && isRecord(site) && (base === undefined || isRecord(base))) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(site), ...Object.keys(mine)])) {
      const value = joinFields(base?.[key], mine[key], site[key], differ, path ? `${path}.${key}` : key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  // One side added its first marks or settings: the other had none to compare with field by field.
  if (path && ((isRecord(mine) && site === undefined) || (isRecord(site) && mine === undefined)) && isRecord(base)) {
    const joined = joinFields(base, mine ?? {}, site ?? {}, differ, path) as Record<string, unknown>;
    return Object.keys(joined).length ? joined : undefined;
  }
  return differ(path) === 'mine' ? mine : site;
}

/** Of `after`, those outside a longest run that stands in `before`'s order: what was moved. */
export function movedIn(before: readonly string[], after: readonly string[]): Set<string> {
  const at = new Map(before.map((id, index) => [id, index] as const));
  const known = after.filter((id) => at.has(id));
  const order = known.map((id) => at.get(id)!);
  const tails: number[] = [];
  const previous: number[] = [];
  order.forEach((value, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (order[tails[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    previous[index] = low ? tails[low - 1]! : -1;
    tails[low] = index;
  });
  const kept = new Set<number>();
  for (let index = tails.length ? tails[tails.length - 1]! : -1; index >= 0; index = previous[index]!) kept.add(index);
  return new Set(known.filter((_, index) => !kept.has(index)));
}

/**
 * A side's line with what it deleted still in it, so that what the other side wrote next to those words keeps its
 * place. They stand before what followed them: words typed in their stead come first.
 */
function withDeleted(base: readonly string[], line: readonly string[], moved: ReadonlySet<string>): string[] {
  const has = new Set(line);
  const stays = (id: string | undefined): id is string => id !== undefined && has.has(id) && !moved.has(id);
  const before = new Map<string, string[]>();
  const after = new Map<string, string[]>();
  const last: string[] = [];
  for (let index = 0; index < base.length; index++) {
    if (has.has(base[index]!)) continue;
    const previous = base[index - 1];
    const gone: string[] = [];
    while (index < base.length && !has.has(base[index]!)) gone.push(base[index++]!);
    const next = base[index];
    if (stays(next) || (next !== undefined && !stays(previous))) before.set(next, gone);
    else if (previous !== undefined) after.set(previous, gone);
    else last.push(...gone);
  }
  return [...line.flatMap((id) => [...(before.get(id) ?? []), id, ...(after.get(id) ?? [])]), ...last];
}

/** A list that takes insertions after a member in constant time. */
class Line {
  private readonly after = new Map<string, string | undefined>();
  constructor(ids: readonly string[]) {
    let last = ROOT;
    this.after.set(ROOT, undefined);
    for (const id of ids) {
      this.after.set(last, id);
      last = id;
    }
    this.after.set(last, this.after.get(last));
  }
  has(id: string): boolean {
    return this.after.has(id);
  }
  next(id: string): string | undefined {
    return this.after.get(id);
  }
  insert(id: string, before: string): void {
    this.after.set(id, this.after.get(before));
    this.after.set(before, id);
  }
  list(): string[] {
    const out: string[] = [];
    for (let id = this.after.get(ROOT); id !== undefined; id = this.after.get(id)) out.push(id);
    return out;
  }
}

const labelOf = (block: Block | undefined): string => {
  const text = block ? blockText(block).replace(/\uFFFC/g, '').replace(/\s+/g, ' ').trim() : '';
  const chars = Array.from(text);
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('').trimEnd()}…` : text;
};
const blockIn = (doc: DocState, id: string): Block | undefined => {
  for (const { block } of walk(doc.blocks)) if (block.id === id) return block;
  return undefined;
};
/** A tab's content without its revision. */
const contentOf = (doc: DocState): unknown => ({ ...docToDisk(doc), rev: 0 });
const wholeTab = (mine: DocState, site: DocState, rev: number, answers: ReadonlyMap<string, MergeSide>): TabMerge => {
  const answer = answers.get(WHOLE_TAB);
  const taken = answer === 'site' ? site : mine;
  return { doc: { ...clone(taken), rev }, conflicts: answer ? [] : [{ id: WHOLE_TAB, kind: 'changed', label: '' }] };
};

/**
 * `base` is the tab both sides had (`null`: none is known). The result's `rev` is above both sides' when it is neither's
 * content; a side's own content keeps that side's `rev`, or takes the next one when the other side's is as high.
 */
export function mergeTab(base: DocState | null, mine: DocState, site: DocState, answers: ReadonlyMap<string, MergeSide> = new Map()): TabMerge {
  const above = Math.max(mine.rev, site.rev) + 1;
  if (sameValue(contentOf(mine), contentOf(site))) return { doc: clone(mine.rev > site.rev ? mine : site), conflicts: [] };
  if (base && sameValue(contentOf(base), contentOf(mine))) return { doc: clone(site), conflicts: [] };
  if (base && sameValue(contentOf(base), contentOf(site))) return { doc: mine.rev > site.rev ? clone(mine) : { ...clone(mine), rev: above }, conflicts: [] };
  // Without a base, what one side lacks may be deleted or never have been there: no telling, so a person decides.
  if (!base) return wholeTab(mine, site, above, answers);
  const tables = takeWholeTables(base, mine, site, answers);
  const joined = tables && new TabJoin(tables.base, tables.mine, tables.site, answers, tables.conflicts).run();
  if (!joined) return wholeTab(mine, site, above, answers);
  return { doc: { ...joined.doc, rev: above }, conflicts: joined.conflicts };
}

/**
 * Joins what one page wrote while it could not reach the doc (`mine`) with the doc as it is now (`site`). The join is
 * {@link mergeTab}'s; the difference is that whole words are compared, so "1200" and "150" for one "100" is a clash,
 * and that nobody is asked: the site's version stands and each clash says what this side has. `null`: the tab can't be
 * joined.
 */
export function mergeApart(base: DocState, mine: DocState, site: DocState): ApartMerge | null {
  const whole = (doc: DocState): ApartMerge => ({ doc: clone(doc), words: [], lines: [], kept: [], aside: [], reshaped: [], matched: [] });
  if (sameValue(contentOf(mine), contentOf(site)) || sameValue(contentOf(base), contentOf(mine))) return whole(site);
  if (sameValue(contentOf(base), contentOf(site))) return whole(mine);
  return new ApartJoin({ base, mine, site }).runApart();
}

type Versions = Record<'base' | MergeSide, DocState>;

/** Whether every row of a table has the same number of cells, none of them merged. */
const isRegular = (table: Block): boolean =>
  new Set(table.children!.map((row) => row.children!.length)).size <= 1 &&
  table.children!.every((row) => row.children!.every(({ attrs }) => (Number(attrs?.colspan) || 1) === 1 && (Number(attrs?.rowspan) || 1) === 1));

/** The cells of the rows both versions have, with what they span. */
const gridOf = (table: Block, other: Block): unknown[] => {
  const rows = new Set(other.children!.map((row) => row.id));
  return table.children!.filter((row) => rows.has(row.id)).map((row) => [row.id, row.children!.map((cell) => [cell.id, Number(cell.attrs?.colspan) || 1, Number(cell.attrs?.rowspan) || 1])]);
};

/** Whether two versions of a table have other cells than it had, in a way that can't be told column by column. */
function gridsClash(was: Block, here: Block, there: Block): boolean {
  if (sameValue(was, here) || sameValue(was, there) || sameValue(here, there)) return false;
  const has = (table: Block, row: Block) => table.children!.some(({ id }) => id === row.id);
  if ([was, here, there].every(isRegular) && was.children!.some((row) => has(here, row) && has(there, row))) return false;
  return ![here, there].every((table) => sameValue(gridOf(table, was), gridOf(was, table)));
}

/** The base and the `other` side with this version of a table. `null` when words the other side wrote would have no place. */
function withTable(versions: Versions, table: Block, other: MergeSide, known: ReadonlySet<string>): Versions | null {
  const inside = new Set(subtreeIds(table));
  let lost = false;
  const put = (doc: DocState): DocState => {
    const visit = (blocks: Block[]): Block[] =>
      blocks.flatMap((block) => {
        if (block.id === table.id) return [clone(table)];
        if (inside.has(block.id)) {
          // It moved into the table on that side.
          if (subtreeIds(block).some((id) => !known.has(id) && !inside.has(id))) lost = true;
          return [];
        }
        return [{ ...block, ...(block.children ? { children: visit(block.children) } : {}), ...(block.inline ? { inline: block.inline.filter(({ id }) => !inside.has(id)) } : {}) }];
      });
    return { ...doc, blocks: visit(doc.blocks) };
  };
  const next = { ...versions, base: put(versions.base), [other]: put(versions[other]) };
  return lost ? null : next;
}

/**
 * A table whose columns cannot be told apart (merged cells, or no row left that all have) is taken whole from one side
 * when its cells changed and both sides wrote in it. That is settled before anything else is joined: all three versions get
 * that side's table, so what a side moved into it or out of it stands in one place. `null`: it cannot be done.
 */
function takeWholeTables(
  base: DocState,
  mine: DocState,
  site: DocState,
  answers: ReadonlyMap<string, MergeSide>,
): (Versions & { conflicts: TabConflict[] }) | null {
  const conflicts: TabConflict[] = [];
  let versions: Versions = { base, mine, site };
  for (const { block: was } of walk(base.blocks)) {
    if (was.type !== 'table') continue;
    const here = blockIn(mine, was.id);
    const there = blockIn(site, was.id);
    if (!here || !there || !gridsClash(was, here, there)) continue;
    const taken = answers.get(was.id) ?? 'mine';
    if (!answers.has(was.id)) conflicts.push({ id: was.id, kind: 'changed', label: labelOf(here), fields: ['columns'] });
    // Either answer must be possible, so that one is all a person is asked.
    const known = new Set(base.blocks.flatMap(subtreeIds));
    const ways = { mine: withTable(versions, here, 'site', known), site: withTable(versions, there, 'mine', known) };
    if (!ways.mine || !ways.site) return null;
    versions = taken === 'mine' ? ways.mine : ways.site;
  }
  return { ...versions, conflicts };
}

/**
 * The versions with one side's rows and cells in a table. Each still has its own words in the lines that all of them have
 * and whose words are in no other line anywhere, so what was written there is joined as in the rest of the tab.
 */
function withCellsOf(versions: Versions, table: string, side: MergeSide): Versions {
  const names = ['base', 'mine', 'site'] as const;
  const lines = { base: textLines(versions.base), mine: textLines(versions.mine), site: textLines(versions.site) };
  const homes = names.map((name) => new Map([...lines[name].values()].flatMap(({ id, inline }) => inline!.map((item) => [item.id, id] as const))));
  const taken = blockIn(versions[side], table)!;
  const inside = [...walk([taken])].map(({ block }) => block);
  const joined = (line: string): boolean => names.every((name) => lines[name].get(line)?.inline!.every(({ id }) => homes.every((home) => (home.get(id) ?? line) === line)));
  const shared = new Set(inside.filter((block) => isText(block) && joined(block.id)).map(({ id }) => id));
  const placed = new Set(inside.flatMap(({ id, inline }) => [id, ...(shared.has(id) ? [] : (inline ?? []).map((item) => item.id))]));
  const only = (blocks: readonly Block[], drop: ReadonlySet<string>, put: (block: Block) => Block | null = () => null): Block[] =>
    blocks.flatMap((block) => {
      const own = put(block);
      if (own) return [own];
      if (drop.has(block.id)) return [];
      return [{ ...block, ...(block.children ? { children: only(block.children, drop, put) } : {}), ...(block.inline ? { inline: block.inline.filter(({ id }) => !drop.has(id)) } : {}) }];
    });
  const next = { ...versions };
  for (const name of names) {
    const filled = (block: Block): Block => (shared.has(block.id) ? lines[name].get(block.id)! : { ...block, ...(block.children ? { children: block.children.map(filled) } : {}) });
    next[name] = { ...versions[name], blocks: only(versions[name].blocks, placed, (block) => (block.id === table ? filled(taken) : null)) };
  }
  // What the other side had moved into its table stands where it was: neither side deleted it.
  const other = side === 'mine' ? 'site' : 'mine';
  const stands = new Set(next[other].blocks.flatMap(subtreeIds));
  next.base = { ...next.base, blocks: only(next.base.blocks, new Set(subtreeIds(blockIn(versions[other], table)!).filter((id) => !stands.has(id)))) };
  return clone(next);
}

const textLines = (doc: DocState): Map<string, Block> => new Map([...walk(doc.blocks)].flatMap(({ block }) => (isText(block) ? [[block.id, block] as const] : [])));

/**
 * Tables whose cells clash ({@link gridsClash}), when nobody is asked: this side's cells, if the site only wrote words that
 * have a place in them, or else the site's (`reshaped`).
 */
function settleTables(versions: Versions): Versions & { reshaped: string[] } {
  const reshaped: string[] = [];
  let next = versions;
  const bare = ({ children: _children, ...self }: Block): unknown => self;
  for (const { block: was } of walk(versions.base.blocks)) {
    const [here, there] = [blockIn(next.mine, was.id), blockIn(next.site, was.id)];
    if (was.type !== 'table' || !here || !there || !gridsClash(was, here, there)) continue;
    const had = new Map([...walk([was])].map(({ block }) => [block.id, block] as const));
    const wrote = [...walk([there])].map(({ block }) => block).filter((block) => !had.has(block.id) || !sameValue(bare(block), bare(had.get(block.id)!)));
    const sameGrid = sameValue(was.children!.map(({ id }) => id), there.children!.map(({ id }) => id)) && sameValue(gridOf(there, was), gridOf(was, there));
    const own = sameGrid ? withCellsOf(next, was.id, 'mine') : null;
    const standing = new Map(own ? [...walk(own.site.blocks)].map(({ block }) => [block.id, block] as const) : []);
    if (own && wrote.every((block) => standing.has(block.id) && sameValue(bare(block), bare(standing.get(block.id)!)))) next = own;
    else {
      next = withCellsOf(next, was.id, 'site');
      reshaped.push(was.id);
    }
  }
  return { ...next, reshaped };
}

interface GoneColumn {
  table: string;
  /** The side that still has it. */
  keeper: MergeSide;
  old: string[];
  /** Its cells in rows the keeper added. */
  added: string[];
  written: boolean;
}

/** Words a side put in the place of others in one paragraph. */
interface Rewording {
  block: string;
  gone: Set<string>;
  put: string[];
}

class TabJoin {
  protected readonly base: Version;
  protected readonly mine: Version;
  protected readonly site: Version;
  private readonly answers: ReadonlyMap<string, MergeSide>;
  private readonly conflicts = new Map<string, TabConflict>();
  /** What the result has: from both sides, or whose alone. */
  protected readonly alive = new Map<string, 'both' | MergeSide>();
  /** Each text block's items in the result. */
  private readonly words = new Map<string, string[]>();
  protected readonly columns: GoneColumn[] = [];
  /** The same columns, by the cells they had. */
  private readonly goneColumns = new Map<string, GoneColumn>();
  /** Where each token stands in the joined line. */
  private readonly place = new Map<string, number>();

  constructor(base: DocState, mine: DocState, site: DocState, answers: ReadonlyMap<string, MergeSide>, conflicts: readonly TabConflict[]) {
    for (const conflict of conflicts) this.conflicts.set(conflict.id, conflict);
    this.base = versionOf(base);
    this.mine = versionOf(mine);
    this.site = versionOf(site);
    this.answers = answers;
  }

  run(): { doc: DocState; conflicts: TabConflict[] } | null {
    this.settleDeletions();
    this.settleRewordings();
    this.joinWords();
    const blocks = this.buildBlocks();
    if (!blocks) return null;
    const doc: DocState = { rev: 0, blocks };
    this.settleNotes(doc);
    this.settleSuggestions(doc);
    if (!this.isWhole(doc)) return null;
    return { doc, conflicts: [...this.conflicts.values()] };
  }

  protected of(side: MergeSide): Version {
    return side === 'mine' ? this.mine : this.site;
  }

  /** Notes a conflict that has no answer; answers whose version the result takes. */
  protected decide(conflict: TabConflict): MergeSide {
    const answer = this.answers.get(conflict.id);
    if (answer) return answer;
    const noted = this.conflicts.get(conflict.id);
    if (!noted) this.conflicts.set(conflict.id, conflict);
    else if (conflict.fields) noted.fields = [...new Set([...(noted.fields ?? []), ...conflict.fields])];
    return 'mine';
  }

  // ---- what stays ----

  private settleDeletions(): void {
    const { base, mine, site, alive } = this;
    for (const id of new Set([...site.entries.keys(), ...mine.entries.keys()])) {
      const here = mine.entries.has(id);
      const there = site.entries.has(id);
      if (here && there) alive.set(id, 'both');
      else if (!base.entries.has(id)) alive.set(id, here ? 'mine' : 'site');
    }
    this.findGoneColumns();
    for (const keeper of ['mine', 'site'] as const) this.settleDeletedBlocks(keeper);
    this.settleGoneColumns();
    // Something whose own place is gone (a list taken apart while an item was added to it): its place comes back for it.
    for (const [id, side] of [...alive]) {
      if (side === 'both' || this.of(side).entries.get(id)!.item) continue;
      for (let up = this.of(side).entries.get(id)!.parent; up !== ROOT && !alive.has(up); up = this.of(side).entries.get(up)!.parent) alive.set(up, side);
    }
  }

  /** The blocks the other side deleted and `keeper` wrote in or changed. */
  private settleDeletedBlocks(keeper: MergeSide): void {
    const { base, alive } = this;
    const kept = this.of(keeper);
    const other = this.of(keeper === 'mine' ? 'site' : 'mine');
    /** Whether anything a block held is still somewhere on the other side: it was joined, split or unwrapped, not deleted. */
    const survives = new Map<string, boolean>();
    const goesOn = (id: string): boolean => {
      const known = survives.get(id);
      if (known !== undefined) return known;
      const found = (base.children.get(id) ?? []).some((part) => other.entries.has(part) || goesOn(part));
      survives.set(id, found);
      return found;
    };
    const roots = new Set<string>();
    for (const [id, entry] of base.entries) {
      if (entry.item || other.entries.has(id) || !kept.entries.has(id) || goesOn(id)) continue;
      const parts = kept.children.get(id) ?? [];
      const had = base.children.get(id)!;
      const wrote = parts.some((part) => base.entries.get(part)?.parent !== id);
      if (!wrote && sameValue(entry.self, kept.entries.get(id)!.self) && (!entry.text || parts.length === had.length)) continue;
      if (entry.text && !had.length) {
        // An empty line one side took away and the other wrote on: the words stay, on their line.
        if (wrote) alive.set(id, keeper);
        continue;
      }
      let root = id;
      let column = this.goneColumns.get(id);
      for (let up = entry.parent; up !== ROOT && !other.entries.has(up) && !goesOn(up) && kept.entries.has(up); up = base.entries.get(up)!.parent) {
        root = up;
        column ??= this.goneColumns.get(up);
      }
      // What was written in a column the other side took away: the column is asked about, not the cell.
      if (column) column.written = true;
      if (!this.goneColumns.has(root)) roots.add(root);
    }
    for (const root of roots) {
      const taken = this.decide({ id: root, kind: keeper === 'mine' ? 'deleted-there' : 'deleted-here', label: labelOf(blockIn(kept.doc, root)) });
      for (const id of subtreeIds(blockIn(kept.doc, root)!)) {
        if (taken === keeper) {
          if (!alive.has(id)) alive.set(id, keeper);
        } else if (!other.entries.has(id)) alive.delete(id);
      }
    }
  }

  /** The columns one side took out of a table both have, with the cells the other side (`keeper`) still has in them. */
  private findGoneColumns(): void {
    const { base, mine, site } = this;
    for (const [table, entry] of base.entries) {
      if (entry.self.type !== 'table' || !mine.entries.has(table) || !site.entries.has(table)) continue;
      // A row moved into another table has other columns.
      const stays = (row: string, version: Version) => (version.entries.get(row)?.parent ?? table) === table;
      const rows = base.children.get(table)!.filter((row) => stays(row, mine) && stays(row, site));
      const reference = rows.find((row) => mine.entries.has(row) && site.entries.has(row));
      if (!reference) continue;
      for (const keeper of ['mine', 'site'] as const) {
        const kept = this.of(keeper);
        const other = this.of(keeper === 'mine' ? 'site' : 'mine');
        for (const [index, head] of base.children.get(reference)!.entries()) {
          if (other.entries.has(head)) continue;
          const old = rows.flatMap((row) => base.children.get(row)?.[index] ?? []).filter((cell) => kept.entries.has(cell) && !other.entries.has(cell));
          const at = kept.children.get(reference)!.indexOf(head);
          const added = at < 0 ? [] : kept.children.get(table)!.filter((row) => !base.entries.has(row)).flatMap((row) => kept.children.get(row)?.[at] ?? []);
          const column: GoneColumn = { table, keeper, old, added, written: added.some((cell) => blockText(blockIn(kept.doc, cell)!).trim()) };
          this.columns.push(column);
          for (const cell of old) this.goneColumns.set(cell, column);
        }
      }
    }
  }

  /** A column that was written in after the other side took it away is back whole or gone whole, new rows included. */
  protected settleGoneColumns(): void {
    const { alive } = this;
    for (const { table, keeper, old, added, written } of this.columns) {
      const kept = this.of(keeper);
      const other = this.of(keeper === 'mine' ? 'site' : 'mine');
      const parts = (cell: string) => subtreeIds(blockIn(kept.doc, cell)!);
      const back = written && this.decide({ id: table, kind: 'changed', label: labelOf(blockIn(kept.doc, table)), fields: ['columns'] }) === keeper;
      if (back) {
        for (const cell of old) if (alive.has(kept.entries.get(cell)!.parent)) for (const id of parts(cell)) if (!alive.has(id)) alive.set(id, keeper);
      } else for (const id of [...old, ...added].flatMap(parts)) if (!other.entries.has(id)) alive.delete(id);
    }
  }

  // ---- the same words, reworded on both sides ----

  private rewordingsOf(side: MergeSide): Rewording[] {
    const { base } = this;
    const version = this.of(side);
    const other = this.of(side === 'mine' ? 'site' : 'mine');
    const out: Rewording[] = [];
    let gone = new Set<string>();
    let put: string[] = [];
    const end = (): void => {
      const blocks = new Set(put.map((id) => version.entries.get(id)!.parent));
      if (gone.size && blocks.size === 1) out.push({ block: [...blocks][0]!, gone, put });
      gone = new Set();
      put = [];
    };
    for (const id of withDeleted(base.flow, version.flow, movedIn(base.flow, version.flow))) {
      if (!(version.entries.get(id) ?? base.entries.get(id))!.item) end();
      else if (!version.entries.has(id)) gone.add(id);
      else if (!base.entries.has(id) && !other.entries.has(id)) put.push(id);
      else end();
    }
    end();
    return out;
  }

  /** The words of one side stay, and what the other did at that place is undone: words it alone took away come back. */
  protected settleRewordings(): void {
    const { mine, site, alive } = this;
    const there = new Map<string, Rewording>();
    for (const rewording of this.rewordingsOf('site')) for (const id of rewording.gone) there.set(id, rewording);
    const undo = ({ gone, put }: Rewording, stays: MergeSide): void => {
      for (const id of put) alive.delete(id);
      for (const id of gone) if (this.of(stays).entries.has(id)) alive.set(id, stays);
    };
    const said = (version: Version, { put }: Rewording): unknown => put.map((id) => ({ ...version.entries.get(id)!.self, id: '' }));
    for (const ours of this.rewordingsOf('mine')) {
      for (const theirs of new Set([...ours.gone].flatMap((id) => there.get(id) ?? []))) {
        if (ours.block !== theirs.block) continue;
        // The same correction made on both sides is one.
        if (ours.gone.size === theirs.gone.size && [...ours.gone].every((id) => theirs.gone.has(id)) && sameValue(said(mine, ours), said(site, theirs))) undo(ours, 'site');
        else if (this.decide({ id: ours.block, kind: 'changed', label: labelOf(blockIn(mine.doc, ours.block)), fields: ['words'] }) === 'mine') undo(theirs, 'mine');
        else undo(ours, 'site');
      }
    }
  }

  // ---- the line of words ----

  private joinWords(): void {
    const { base, mine, site, alive } = this;
    const movedHere = movedIn(base.flow, mine.flow);
    const movedThere = movedIn(base.flow, site.flow);
    const here = withDeleted(base.flow, mine.flow, movedHere);
    const there = withDeleted(base.flow, site.flow, movedThere);
    /** Moved on this side alone: it stands where this side has it. */
    const follows = (id: string) => movedHere.has(id) && !movedThere.has(id);
    const start: string[] = [];
    /** What the site added next to something this side moved: it goes along. */
    const along: Array<{ id: string; before: string }> = [];
    let before = ROOT;
    let away = false;
    for (const id of there) {
      const added = !base.entries.has(id) && !mine.entries.has(id);
      if (!added) away = follows(id);
      if (!away) start.push(id);
      else if (added) along.push({ id, before });
      before = id;
    }
    const line = new Line(start);
    const siteOnly = (id: string) => !base.entries.has(id) && !mine.entries.has(id);
    const isStart = (id: string) => !this.entryOf(id)!.item;
    before = ROOT;
    for (const id of here) {
      if (!line.has(id)) {
        // Words go after the words the site put at the same place, and before a paragraph it began there.
        let at = before;
        for (let next = line.next(at); next !== undefined && siteOnly(next) && (isStart(id) || !isStart(next)); next = line.next(next)) at = next;
        line.insert(id, at);
      }
      before = id;
    }
    const mineOnly = (id: string) => !base.entries.has(id) && !site.entries.has(id);
    for (const { id, before: origin } of along) {
      let at = line.has(origin) ? origin : ROOT;
      // A paragraph the site began here comes after the words this side put here, as above.
      if (isStart(id)) for (let next = line.next(at); next !== undefined && mineOnly(next) && !isStart(next); next = line.next(next)) at = next;
      line.insert(id, at);
    }

    let block: string | null = null;
    this.withStartsBack(line.list().filter((id) => alive.has(id))).forEach((id, index) => {
      this.place.set(id, index);
      if (isStart(id)) {
        block = id;
        if (!this.words.has(id)) this.words.set(id, []);
      } else {
        // Words before any start: their own block's start stands below them.
        const own = block ?? this.ownBlock(id);
        if (!this.words.has(own)) this.words.set(own, []);
        this.words.get(own)!.push(id);
      }
    });
  }

  /**
   * A paragraph one side joined to the one before it, which the other side moved or deleted: its words would run into a
   * paragraph neither side put them in. It starts a paragraph of its own again.
   */
  private withStartsBack(line: string[]): string[] {
    const { base, mine, site, alive } = this;
    const isStart = (id: string) => !this.entryOf(id)!.item;
    const out: string[] = [];
    /** The last start each side has. */
    const last: Record<MergeSide, string | null> = { mine: null, site: null };
    for (const id of line) {
      if (isStart(id)) {
        if (mine.entries.has(id)) last.mine = id;
        if (site.entries.has(id)) last.site = id;
      } else {
        const was = base.entries.get(id)?.parent;
        for (const side of ['mine', 'site'] as const) {
          const other = side === 'mine' ? 'site' : 'mine';
          if (was === undefined || alive.has(was) || this.of(side).entries.has(was) || !this.of(other).entries.has(was)) continue;
          const joinedTo = this.of(side).entries.get(id)?.parent;
          if (joinedTo === undefined || joinedTo === last[side]) continue;
          alive.set(was, other);
          last[other] = was;
          out.push(was);
        }
        // Words before any start need one: their own, when it is gone too.
        const own = this.ownBlock(id);
        if (!out.length && !alive.has(own)) {
          alive.set(own, mine.entries.has(own) ? 'mine' : 'site');
          out.push(own);
        }
      }
      out.push(id);
    }
    return out;
  }

  private ownBlock(id: string): string {
    const parents = [this.mine, this.site].map((version) => version.entries.get(id)?.parent).filter((parent): parent is string => !!parent);
    return parents.find((parent) => this.alive.has(parent)) ?? parents[0]!;
  }

  // ---- the blocks ----

  private buildBlocks(): Block[] | null {
    const { base, mine, site, alive } = this;
    const blocks = [...alive.keys()].filter((id) => !(mine.entries.get(id) ?? site.entries.get(id))!.item);
    const parent = new Map<string, string>();
    for (const id of blocks) parent.set(id, this.parentOf(id));
    for (const id of blocks) {
      const seen = new Set([id]);
      for (let up = parent.get(id)!; up !== ROOT; up = parent.get(up)!) {
        if (seen.has(up)) return null;
        seen.add(up);
      }
    }
    const members = new Map<string, string[]>();
    for (const id of blocks) {
      const list = members.get(parent.get(id)!);
      if (list) list.push(id);
      else members.set(parent.get(id)!, [id]);
    }
    const order = (container: string): string[] => {
      const here = new Set(members.get(container) ?? []);
      const wasHere = base.children.get(container) ?? [];
      const isHere = (id: string) => here.has(id);
      const listHere = (mine.children.get(container) ?? []).filter(isHere);
      const listThere = (site.children.get(container) ?? []).filter(isHere);
      const movedHere = movedIn(wasHere, listHere);
      const movedThere = movedIn(wasHere, listThere);
      const inMine = new Set(listHere);
      // As in the line of words: what the site added after a block this side moved goes along with it.
      const start: string[] = [];
      const along: Array<{ id: string; before: string }> = [];
      let away = false;
      let last = ROOT;
      for (const id of listThere) {
        const added = !inMine.has(id) && !base.entries.has(id);
        if (!added) away = movedHere.has(id) && !movedThere.has(id);
        if (!away) start.push(id);
        else if (added) along.push({ id, before: last });
        last = id;
      }
      const line = new Line(start);
      /** Two blocks added at one place stand as their words do; without words, the site's comes first. */
      const comesFirst = (id: string, than: string): boolean => {
        const [a, b] = [this.placeOf(id), this.placeOf(than)];
        return a === undefined || b === undefined || a < b;
      };
      let before = ROOT;
      for (const id of listHere) {
        if (!line.has(id)) {
          let at = before;
          for (let next = line.next(at); next !== undefined && !inMine.has(next) && !wasHere.includes(next) && comesFirst(next, id); next = line.next(next)) at = next;
          line.insert(id, at);
        }
        before = id;
      }
      for (const { id, before: origin } of along) line.insert(id, line.has(origin) ? origin : ROOT);
      const out = line.list();
      for (const id of here) if (!line.has(id)) out.push(id);
      return out;
    };
    let uneven = false;
    const build = (id: string): Block => {
      const block = this.selfOf(id) as unknown as Block;
      if (isText(block)) block.inline = (this.words.get(id) ?? []).map((item) => this.selfOf(item, id) as unknown as Inline);
      else if (isContainer(block)) block.children = this.filled(block, order(id).map(build));
      if (block.type !== 'table') return block;
      const settled = this.settleGrid(block);
      uneven ||= !settled;
      return settled ?? block;
    };
    const out = order(ROOT).map(build).filter((block) => !(isContainer(block) && !block.children!.length));
    if (uneven) return null;
    if (out.length) return out;
    const first = [mine, site].flatMap((version) => version.doc.blocks).find((block) => isText(block));
    return first ? [{ ...clone(first), inline: [] }] : null;
  }

  /** Where a block's first words stand in the line. */
  private placeOf(id: string): number | undefined {
    const own = this.place.get(id);
    if (own !== undefined) return own;
    const version = this.mine.entries.has(id) ? this.mine : this.site;
    let first: number | undefined;
    for (const child of version.children.get(id) ?? []) {
      const place = this.placeOf(child);
      if (place !== undefined && (first === undefined || place < first)) first = place;
    }
    return first;
  }

  private parentOf(id: string): string {
    const { base, mine, site, alive } = this;
    const side = alive.get(id)!;
    const stands = (parent: string | undefined): parent is string => parent !== undefined && (parent === ROOT || alive.has(parent));
    const here = mine.entries.get(id)?.parent;
    const there = site.entries.get(id)?.parent;
    const was = base.entries.get(id)?.parent;
    let wanted: string | undefined;
    if (side !== 'both') wanted = this.of(side).entries.get(id)!.parent;
    else if (here === there || was === here || was === undefined) wanted = there;
    else if (was === there) wanted = here;
    else wanted = this.decide({ id, kind: 'changed', label: labelOf(blockIn(mine.doc, id)), fields: ['place'] }) === 'mine' ? here : there;
    for (const parent of [wanted, there, here]) if (stands(parent)) return parent;
    // Not into a list or a table itself: only their items and rows go there.
    const takes = (up: string) => !['list', 'table', 'tableRow'].includes(String(this.entryOf(up)!.self.type));
    for (let up = was; up !== undefined && up !== ROOT; up = base.entries.get(up)?.parent) if (alive.has(up) && takes(up)) return up;
    return ROOT;
  }

  /** A block's own settings, or an item, joined. */
  private selfOf(id: string, block = id): Record<string, unknown> {
    const mine = this.mine.entries.get(id)?.self;
    const site = this.site.entries.get(id)?.self;
    if (!mine || !site || this.alive.get(id) !== 'both') {
      const side = this.alive.get(id);
      return clone((side === 'site' ? (site ?? mine) : (mine ?? site))!);
    }
    return clone(
      joinFields(this.base.entries.get(id)?.self, mine, site, (field) =>
        this.decide({ id: block, kind: 'changed', label: labelOf(blockIn(this.mine.doc, block) ?? blockIn(this.site.doc, block)), fields: [field] }),
      ) as Record<string, unknown>,
    );
  }

  /** What a container must hold when both sides together emptied it: a cell and a list item keep an empty paragraph. */
  private filled(block: Block, children: Block[]): Block[] {
    const kept = children.filter((child) => !(isContainer(child) && !child.children!.length));
    const missing = (block.type === 'cell' && !kept.length) || (block.type === 'listItem' && kept[0]?.type !== 'paragraph');
    if (!missing || (block.type === 'listItem' && !kept.length)) return kept;
    const lost = [this.mine, this.site, this.base].flatMap((version) => version.children.get(block.id) ?? []).find((id) => !this.alive.has(id) && this.entryOf(id)?.text);
    return lost ? [{ ...(clone(this.entryOf(lost)!.self) as unknown as Block), inline: [] }, ...kept] : kept;
  }

  private entryOf(id: string): Entry | undefined {
    return this.mine.entries.get(id) ?? this.site.entries.get(id) ?? this.base.entries.get(id);
  }

  // ---- tables ----

  /** Rows one side added get the columns the other added, and lose those it took away. `null`: the rows do not line up. */
  protected settleGrid(table: Block): Block | null {
    const { base, mine, site } = this;
    if (this.alive.get(table.id) !== 'both' || !base.entries.has(table.id)) return table;
    const grid = (version: Version) => (version.children.get(table.id) ?? []).map((row) => [row, version.children.get(row) ?? []] as const);
    const [was, here, there] = [grid(base), grid(mine), grid(site)];
    if (sameValue(was, here) || sameValue(was, there)) return table;
    const reference = this.referenceRow(table.id);
    const widthsChanged = [here, there].some((rows) => rows.some(([row, cells]) => base.children.has(row) && !sameValue(base.children.get(row), cells)));
    if (!widthsChanged) return table;
    if (!reference) return null;
    const columns = table.children!.find((row) => row.id === reference)?.children?.map((cell) => cell.id) ?? [];
    for (const row of table.children!) {
      const cells = this.cellsUnder(columns, reference, row);
      if (!cells) return null;
      row.children = cells;
    }
    return new Set(table.children!.map((row) => row.children!.length)).size > 1 ? null : table;
  }

  /** The first row of a table all versions have. */
  protected referenceRow(table: string): string | undefined {
    return this.base.children.get(table)!.find((row) => [this.mine, this.site].every((version) => version.entries.get(row)?.parent === table));
  }

  /** The cells of a row under these columns, which are named by the reference row's cells. `null`: it has others there. */
  protected cellsUnder(columns: readonly string[], reference: string, row: Block): Block[] | null {
    const { mine, site } = this;
    const owner = mine.entries.has(row.id) && !site.entries.has(row.id) ? mine : site.entries.has(row.id) && !mine.entries.has(row.id) ? site : null;
    if (!owner) return row.children!;
    const lined = owner.children.get(reference)!;
    const own = owner.children.get(row.id)!;
    if (own.length !== lined.length) return null;
    const cells = new Map(row.children!.map((cell) => [cell.id, cell]));
    return columns.map((column) => cells.get(own[lined.indexOf(column)] ?? '') ?? emptyCell(row.id, column));
  }

  // ---- what spans the tab ----

  /** Footnotes both sides added under one key: this side's gets another. Then the notes stand at the end, in order. */
  private settleNotes(doc: DocState): void {
    const { base, mine, site } = this;
    const had = footnoteKeysIn(base.doc.blocks);
    const theirs = footnoteKeysIn(site.doc.blocks);
    const taken = footnoteKeysIn(doc.blocks);
    if (!taken.size) return;
    const fresh = new Map<number, number>();
    for (const key of footnoteKeysIn(mine.doc.blocks)) {
      if (had.has(key) || !theirs.has(key)) continue;
      const other = footnoteKeyFrom(`${key}`, new Set([...taken, ...fresh.values()]));
      fresh.set(key, other);
    }
    if (fresh.size) {
      const own = (id: string) => mine.entries.has(id) && !site.entries.has(id);
      for (const { block } of walk(doc.blocks)) {
        const note = noteKeyOf(block);
        if (note !== null && own(block.id) && fresh.has(note)) block.attrs = { ...block.attrs, footnote: fresh.get(note)! };
        for (const item of block.inline ?? []) {
          const key = isAtom(item) ? footnoteAtomKey(item) : null;
          if (isAtom(item) && key !== null && own(item.id) && fresh.has(key)) item.attrs = { ...item.attrs, footnote: fresh.get(key)! };
        }
      }
    }
    settleFootnotes(doc.blocks);
  }

  private settleSuggestions(doc: DocState): void {
    const records: Record<string, SuggestionInfo> = {};
    for (const id of proposalIds(doc.blocks)) {
      const record = this.mine.doc.suggestions?.[id] ?? this.site.doc.suggestions?.[id] ?? this.base.doc.suggestions?.[id];
      records[id] = record ? { ...record } : { by: '', at: '' };
    }
    if (Object.keys(records).length) doc.suggestions = records;
  }

  /** The tab holds together: every id once, and no misfit that neither side had. */
  private isWhole(doc: DocState): boolean {
    const ids = doc.blocks.flatMap(subtreeIds);
    if (new Set(ids).size !== ids.length) return false;
    const uneven = (version: DocState) => new Set([...walk(version.blocks)].filter(({ block }) => block.type === 'table' && !isRegular(block)).map(({ block }) => block.id));
    const before = new Set([...uneven(this.mine.doc), ...uneven(this.site.doc)]);
    if ([...uneven(doc)].some((table) => !before.has(table))) return false;
    const keyOf = (problem: { id: string; need: string; got: string }) => `${problem.id} ${problem.need} ${problem.got}`;
    const known = new Set([...shapeProblems(this.mine.doc.blocks), ...shapeProblems(this.site.doc.blocks)].map(keyOf));
    return shapeProblems(doc.blocks).every((problem) => known.has(keyOf(problem)));
  }
}

/** The empty cell a new row gets under a column the other side added. Its ids are made from the two, so they are the same each time. */
function emptyCell(row: string, column: string): Block {
  let hash = 2166136261;
  for (const ch of `${row}/${column}`) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619) >>> 0;
  const name = `m${hash.toString(36).padStart(9, '0')}`;
  return { id: `${name}.0`, type: 'cell', children: [{ id: `${name}.1`, type: 'paragraph', inline: [] }] };
}

/** Written without spaces: a character of theirs is a word of its own. */
const UNSPACED_SCRIPTS = ['Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar'];
const UNSPACED = new RegExp(`[${UNSPACED_SCRIPTS.map((script) => `\\p{Script=${script}}`).join('')}]`, 'u');
const LETTER = /[\p{L}\p{M}\p{N}_]/u;

/** For each item of a line, the number of the word it is in (-1: a space, a sign, a chip or a suggested letter). */
function wordsIn(items: readonly Inline[]): number[] {
  const chars = items.map((item) => (isAtom(item) || item.suggest ? '' : item.ch));
  const letter = (ch: string | undefined): boolean => !!ch && LETTER.test(ch);
  const digit = (ch: string | undefined): boolean => !!ch && /\p{N}/u.test(ch);
  const spaced = (ch: string): boolean => !UNSPACED.test(ch);
  let word = -1;
  let open = false;
  return chars.map((ch, index) => {
    const [before, next] = [chars[index - 1], chars[index + 1]];
    const inside = (/[.,]/.test(ch) && digit(before) && digit(next)) || (/['’]/.test(ch) && letter(before) && letter(next));
    if (!letter(ch) && !inside) {
      open = false;
      return -1;
    }
    if (!open || !spaced(ch)) word++;
    open = spaced(ch);
    return word;
  });
}

/** One place of a line a side changed, as the range of the starting line's items it stands for. */
interface Change {
  from: number;
  to: number;
}

/** A line as one side has it, read against the line both started from. */
class ChangedLine {
  readonly items: Inline[];
  readonly changes: Change[] = [];
  private readonly words: number[];
  /** Where each kept item of the starting line stands now. */
  private readonly now = new Map<number, number>();

  constructor(was: readonly Inline[], items: Inline[]) {
    this.items = items;
    this.words = wordsIn(items);
    const wasWords = wordsIn(was);
    const at = new Map(was.map(({ id }, index) => [id, index] as const));
    const moved = movedIn(was.map(({ id }) => id), items.map(({ id }) => id));
    items.forEach(({ id }, index) => {
      if (at.has(id) && !moved.has(id)) this.now.set(at.get(id)!, index);
    });
    const joined = (words: readonly number[], index: number): boolean => index > 0 && index < words.length && words[index] !== -1 && words[index] === words[index - 1];
    const widen = (from: number, to: number, start: number, end: number): void => {
      let [first, last] = [from, to];
      if (joined(wasWords, from) || (from > 0 && joined(this.words, start))) do first--; while (joined(wasWords, first));
      if (joined(wasWords, to) || (to < was.length && joined(this.words, end))) do last++; while (joined(wasWords, last));
      // Words put next to words that stay as they are change nothing.
      if (first < last) this.changes.push({ from: first, to: last });
    };
    let from = 0;
    let start = 0;
    for (const [index, place] of [...this.now, [was.length, items.length] as const]) {
      if (index > from || place > start) widen(from, index, start, place);
      from = index + 1;
      start = place + 1;
    }
  }

  /** Where this side's version of a range of the starting line begins and ends. */
  over({ from, to }: Change): [start: number, end: number] {
    let start = 0;
    let end = this.items.length;
    const [first, last] = [this.now.get(from), this.now.get(to - 1)];
    if (first !== undefined) for (start = first; start > 0 && this.words[start] !== -1 && this.words[start] === this.words[start - 1]; ) start--;
    else for (const [index, place] of this.now) if (index < from) start = place + 1;
    if (last !== undefined) for (end = last + 1; end < this.items.length && this.words[end] !== -1 && this.words[end] === this.words[end - 1]; ) end++;
    else for (const [index, place] of [...this.now].reverse()) if (index >= to) end = place;
    return [start, end];
  }
}

const isBlank = (item: Inline): boolean => !isAtom(item) && !item.ch.trim();

class ApartJoin extends TabJoin {
  /** The versions as they came, before their tables were given the same cells. */
  private readonly was: Versions;
  private readonly reshaped: string[];
  /** What the base or the site had, whatever became of it. */
  private readonly theirs: ReadonlySet<string>;
  private readonly reworded: Array<Omit<WordClash, 'after'> & { start: number }> = [];
  private readonly matched: string[] = [];
  private readonly removed: string[] = [];
  private readonly rewritten: string[] = [];

  constructor(was: Versions) {
    const { reshaped, ...versions } = settleTables(was);
    super(versions.base, versions.mine, versions.site, new Map(), []);
    this.was = was;
    this.reshaped = reshaped;
    this.theirs = new Set([was.base, was.site].flatMap(({ blocks }) => blocks.flatMap(subtreeIds)));
  }

  runApart(): ApartMerge | null {
    const joined = this.run();
    if (!joined) return null;
    const { doc } = joined;
    const { mine, site, alive, reshaped, matched } = this;
    const stands = new Map([...walk(doc.blocks)].map(({ block, parent }) => [block.id, parent?.id ?? ROOT] as const));
    const words = this.reworded.flatMap(({ start, ...clash }) => {
      if (!stands.has(clash.block)) return [];
      const before = site.children.get(clash.block)!.slice(0, start).reverse();
      return [{ ...clash, after: before.find((id) => alive.has(id)) ?? null }];
    });
    const lines = this.removed.flatMap((id): LineClash[] => {
      const own = mine.entries.get(id)!.parent;
      const parent = own !== ROOT && stands.has(own) ? own : ROOT;
      let inside = id;
      while (mine.entries.get(inside)!.parent !== parent && mine.entries.get(inside)!.parent !== ROOT) inside = mine.entries.get(inside)!.parent;
      const beside = mine.children.get(parent)!;
      const before = beside.slice(0, Math.max(beside.indexOf(inside), 0)).reverse();
      const block = this.linedUp(clone(blockIn(mine.doc, id)!), blockIn(doc, parent));
      return block ? [{ block, parent: parent || null, after: before.find((other) => stands.get(other) === parent) ?? null }] : [];
    });
    const kept = [...this.rewritten, ...reshaped.flatMap((table) => this.cellBack(table) ?? [])].flatMap((id) => blockIn(doc, id) ?? []);
    return { doc: { ...doc, rev: site.doc.rev }, words, lines, kept, aside: this.wordsAside(doc, lines), reshaped, matched };
  }

  private isOwn(id: string): boolean {
    return !this.theirs.has(id);
  }

  /** A row that comes back, with the cells its table has now. `null`: what this side wrote in it was in cells that are gone. */
  private linedUp(row: Block, table: Block | undefined): Block | null {
    const reference = row.type === 'tableRow' && table && isRegular(table) ? this.referenceRow(table.id) : undefined;
    const cells = reference && this.fitted(row, reference, table!);
    if (!cells) return row;
    const wrote = (block: Block) => subtreeIds(block).some((id) => this.isOwn(id));
    const had = wrote(row);
    row.children = cells;
    return had && !wrote({ ...row, children: cells.filter(({ id }) => this.mine.entries.has(id)) }) ? null : row;
  }

  private fitted(row: Block, reference: string, table: Block): Block[] | null {
    const columns = table.children!.find(({ id }) => id === reference)!.children!.map(({ id }) => id);
    const heads = row.children!.every(({ attrs }) => attrs?.header);
    const had = new Set(row.children!.map(({ id }) => id));
    return this.cellsUnder(columns, reference, row)?.map((cell) => (heads && !had.has(cell.id) ? { ...cell, attrs: { header: true } } : cell)) ?? null;
  }

  protected override settleGrid(table: Block): Block | null {
    const { base, mine, site } = this;
    if (this.alive.get(table.id) !== 'both' || !base.entries.has(table.id) || ![base, mine, site].every(({ doc }) => isRegular(blockIn(doc, table.id)!))) return table;
    const reference = this.referenceRow(table.id);
    if (!reference) return table;
    const rows = table.children!.map((row) => this.fitted(row, reference, table));
    if (rows.some((cells) => !cells)) return null;
    table.children!.forEach((row, index) => (row.children = rows[index]!));
    return table;
  }

  /** A column the site deleted is gone. One this side deleted is back only for what the site wrote in it. */
  protected override settleGoneColumns(): void {
    const { base, site } = this;
    const isAdded = ({ id }: { id: string }) => !base.entries.has(id);
    // A letter, a chip, or a block that is no place for others: losing it would lose something.
    const wroteIn = (cell: string) => [...walk([blockIn(site.doc, cell)!])].some(({ block }) => (isText(block) ? block.inline!.some((item) => isAdded(item) && !isBlank(item)) : isAdded(block) && !isContainer(block)));
    for (const column of this.columns) {
      const written = column.keeper === 'site' ? [...column.old, ...column.added].filter(wroteIn) : [];
      column.written = written.length > 0;
      if (column.written && !written.some((cell) => this.rewritten.includes(site.entries.get(cell)!.parent))) this.rewritten.push(written[0]!);
    }
    super.settleGoneColumns();
  }

  /** The first cell of a reshaped table this side had deleted, before all one the site wrote in. */
  private cellBack(table: string): string | undefined {
    const mine = new Set(this.was.mine.blocks.flatMap(subtreeIds));
    const cells = [...walk([blockIn(this.was.base, table)!])].filter(({ block }) => block.type === 'cell' && blockText(block).trim() && !subtreeIds(block).some((id) => mine.has(id)));
    const there = new Map([...walk(this.was.site.blocks)].map(({ block }) => [block.id, block] as const));
    return (cells.find(({ block }) => there.has(block.id) && !sameValue(there.get(block.id), block)) ?? cells.find(({ block }) => there.has(block.id)))?.block.id;
  }

  /** What this side wrote in cells that are gone, line by line. */
  private wordsAside(doc: DocState, lines: readonly LineClash[]): Aside[] {
    const told = new Set([...doc.blocks.flatMap(subtreeIds), ...lines.flatMap(({ block }) => subtreeIds(block)), ...this.reworded.flatMap(({ mine }) => mine.map(({ id }) => id)), ...this.matched]);
    const isLost = (id: string) => this.isOwn(id) && !told.has(id);
    const tables = [...walk(this.was.mine.blocks)].filter(({ block }) => block.type === 'table' && told.has(block.id));
    return tables.flatMap(({ block: table }) =>
      table.children!.flatMap((row) => row.children!).flatMap((cell) => {
        const gone = this.isOwn(cell.id) ? this.columns.find(({ keeper, added }) => keeper === 'mine' && added.includes(cell.id))?.old[0] : cell.id;
        const known = gone !== undefined && !this.site.entries.has(gone) ? gone : null;
        return [...walk(cell.children!)].flatMap(({ block }) => {
          const own = ownPart(block, isLost);
          return own ? [{ table: table.id, block: this.isOwn(block.id) ? own : { id: own.id, type: 'paragraph' as const, ...(own.inline ? { inline: own.inline } : {}) }, gone: known }] : [];
        });
      }),
    );
  }

  protected override decide(conflict: TabConflict): MergeSide {
    if (conflict.kind === 'deleted-there') this.removed.push(conflict.id);
    else if (conflict.kind === 'deleted-here') this.rewritten.push(conflict.id);
    return conflict.kind === 'changed' && !conflict.fields?.includes('columns') ? 'mine' : 'site';
  }

  /** Words of one line both sides changed: the site's stand. */
  protected override settleRewordings(): void {
    const { base, mine, site } = this;
    for (const { block: was } of walk(base.doc.blocks)) {
      if (!isText(was) || !mine.entries.has(was.id) || !site.entries.has(was.id)) continue;
      const line = (version: Version): Inline[] => version.children.get(was.id)!.map((id) => version.entries.get(id)!.self as unknown as Inline);
      const here = new ChangedLine(was.inline!, line(mine));
      const there = new ChangedLine(was.inline!, line(site));
      for (const place of meeting(here.changes, there.changes)) this.settleWords(was, place, here, there);
    }
  }

  private settleWords(was: Block, place: Change, here: ChangedLine, there: ChangedLine): void {
    const { mine, site, alive } = this;
    const gone = was.inline!.slice(place.from, place.to);
    // What went to another line with its words is there, not reworded; a suggestion says itself what it changes.
    if ([mine, site].some(({ entries }) => gone.some(({ id }) => entries.has(id) && entries.get(id)!.parent !== was.id))) return;
    const [start, end] = here.over(place);
    const [startThere, endThere] = there.over(place);
    const [ours, theirs] = [here.items.slice(start, end), there.items.slice(startThere, endThere)];
    if ([...gone, ...ours, ...theirs].some(({ suggest }) => suggest) || (!ours.length && !theirs.length)) return;
    for (const { id } of ours) if (!site.entries.has(id)) alive.delete(id);
    for (const { id } of gone) if (site.entries.has(id)) alive.set(id, mine.entries.has(id) ? 'both' : 'site');
    const said = (items: readonly Inline[]): unknown => items.map((item) => ({ ...item, id: '' }));
    if (!sameValue(said(ours), said(theirs))) this.reworded.push({ block: was.id, mine: clone(ours), site: clone(theirs), start: startThere });
    else this.matched.push(...ours.map(({ id }) => id));
  }
}

/** The part of a line that passes `take`, in whole words, with a space where others stood between. A block without words passes whole. */
function ownPart(line: Block, take: (id: string) => boolean): Block | null {
  if (!isText(line)) return !isContainer(line) && take(line.id) ? clone(line) : null;
  const words = wordsIn(line.inline!);
  const taken = new Set(line.inline!.flatMap(({ id }, index) => (take(id) ? [words[index]!] : [])));
  const inline: Inline[] = [];
  let last = -1;
  line.inline!.forEach((item, index) => {
    if (!take(item.id) && (words[index] === -1 || !taken.has(words[index]!))) return;
    if (inline.length && last !== index - 1 && !isBlank(inline.at(-1)!) && !isBlank(item)) inline.push({ id: `${item.id}~`, ch: ' ' });
    inline.push(clone(item));
    last = index;
  });
  while (inline.length && isBlank(inline[0]!)) inline.shift();
  while (inline.length && isBlank(inline.at(-1)!)) inline.pop();
  return inline.length ? { ...clone({ ...line, inline: [] }), inline } : null;
}

/** The ranges where changes of both lists meet, each as wide as all the changes that touch there. */
function meeting(ours: readonly Change[], theirs: readonly Change[]): Change[] {
  const out: Array<Change & { sides: Set<number> }> = [];
  const all = [ours, theirs].flatMap((changes, side) => changes.map((change) => ({ ...change, side }))).sort((a, b) => a.from - b.from || a.to - b.to);
  for (const { from, to, side } of all) {
    const last = out.at(-1);
    if (last && from < last.to) {
      last.to = Math.max(last.to, to);
      last.sides.add(side);
    } else out.push({ from, to, sides: new Set([side]) });
  }
  return out.filter(({ sides }) => sides.size === 2).map(({ from, to }) => ({ from, to }));
}

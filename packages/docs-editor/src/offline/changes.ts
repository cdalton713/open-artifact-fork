/** What others changed in a tab while the page could not be reached, for the list the page shows once it is back. Pure. */
import { type Block, type DocState, type Inline, blockText, committed, isAtom, walk } from '@openartifactsai/docs-core';

/** One change: `was` and `text` the words before and now (either may be empty), `block` where a press goes. */
export interface Change {
  block?: string;
  was: string;
  text: string;
  /** The line taken out whole. */
  line?: string;
  /** A task ticked or cleared; `text` is the task's. */
  checked?: boolean;
}

/** A stretch of new words: the ids of its first and last characters. */
export interface OthersWords {
  block: string;
  first: string;
  last: string;
  text: string;
}

export interface Changes {
  /** Words and lines taken out. */
  removed: Change[];
  /** Words put in, in place of others or not, and ticks, in the doc's order. */
  added: Change[];
  /** There are changes besides, which no words tell. */
  more: boolean;
  words: OthersWords[];
}

export interface Apart {
  /** The tab as the page last read it. */
  before: DocState;
  /** The tab as the page showed it: with what the person did meanwhile. */
  shown: DocState;
  /** The tab as it is read now. */
  after: DocState;
}

const WIDEST_WORD = 24;
const WORDY = /^[\p{Ll}\p{Lu}\p{N}]$/u;

interface Letter {
  id: string;
  ch: string;
  is: 'same' | 'gone' | 'new';
}

const letterOf = (item: Inline): string => (isAtom(item) ? (item.atom === 'hardBreak' ? '\n' : '\ufffc') : item.ch);
const readable = (text: string): boolean => /[^\s\ufffc]/.test(text);
const textBlocks = (doc: DocState): Map<string, Block> => new Map([...walk(doc.blocks)].flatMap(({ block }) => (block.inline ? [[block.id, block]] : [])));
const own = (block: Block): string => JSON.stringify({ ...block, children: undefined });

/** The line before and now as one: letters both have, letters others took out, letters others put in. */
function overlay(before: Block, after: Block, shown: Block): Letter[] | null {
  const now = new Map(after.inline!.map((item, index) => [item.id, index]));
  const then = new Set(before.inline!.map(({ id }) => id));
  const seen = new Set(shown.inline!.map(({ id }) => id));
  const line: Letter[] = [];
  let next = 0;
  const put = (until: number) => {
    for (; next < until; next++) {
      const item = after.inline![next]!;
      line.push({ id: item.id, ch: letterOf(item), is: then.has(item.id) || seen.has(item.id) ? 'same' : 'new' });
    }
  };
  for (const item of before.inline!) {
    const at = now.get(item.id);
    if (at === undefined) {
      if (seen.has(item.id)) line.push({ id: item.id, ch: letterOf(item), is: 'gone' });
      continue;
    }
    if (at < next) return null;
    put(at + 1);
  }
  put(after.inline!.length);
  return line;
}

/** Whether a word goes on from one letter to the next. */
const joined = (line: readonly Letter[], at: number): boolean => {
  const [a, b] = [line[at - 1]?.ch ?? '', line[at]?.ch ?? ''];
  if (WORDY.test(a) && WORDY.test(b)) return true;
  const near = line.slice(Math.max(0, at - 2), at + 2).map(({ ch }) => ch).join('');
  return /\d[.,:]\d/.test(near);
};

/** The changed stretches of a line, out to whole words. */
function stretches(line: readonly Letter[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let start = 0; start < line.length; start++) {
    if (line[start]!.is === 'same') continue;
    let end = start + 1;
    while (end < line.length && line[end]!.is !== 'same') end++;
    let [from, to] = [start, end];
    while (from > 0 && start - from < WIDEST_WORD && line[from - 1]!.is === 'same' && joined(line, from)) from--;
    while (to < line.length && to - end < WIDEST_WORD && line[to]!.is === 'same' && joined(line, to)) to++;
    const last = found.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else found.push([from, to]);
    start = end - 1;
  }
  return found;
}

/** Both without the words they begin and end with alike. */
function trimmed(was: string, text: string): [string, string] {
  const [a, b] = [was.trim().split(/\s+/), text.trim().split(/\s+/)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return [a.slice(start, a.length - end).join(' '), b.slice(start, b.length - end).join(' ')];
}

const longWords = (text: string): Set<string> => new Set(text.toLowerCase().match(/\p{L}{3,}/gu));

/** Whether one line reads like a rewriting of the other. */
function alike(was: string, text: string): boolean {
  const [a, b] = [longWords(was), longWords(text)];
  return [...a].filter(word => b.has(word)).length >= Math.max(2, Math.min(a.size, b.size) / 3);
}

interface Found extends Changes {
  /** The blocks it tells of. */
  told: Set<string>;
}

function changesWithin(before: Block, after: Block, shown: Block, into: Found): void {
  const line = overlay(before, after, shown);
  if (!line) {
    into.more = true;
    return;
  }
  for (const [from, to] of stretches(line)) {
    const piece = line.slice(from, to);
    const said = (without: Letter['is']) => piece.filter(({ is }) => is !== without).map(({ ch }) => ch).join('');
    const [was, text] = trimmed(said('new'), said('gone'));
    const now = piece.filter(({ is }) => is !== 'gone');
    if (now.some(({ is }) => is === 'new')) into.words.push({ block: after.id, first: now[0]!.id, last: now.at(-1)!.id, text: said('gone') });
    if (readable(text)) into.added.push({ block: after.id, was: readable(was) ? was : '', text });
    else if (readable(was)) into.removed.push({ block: after.id, was, text: '' });
    else into.more = true;
    into.told.add(after.id);
  }
}

/** What others changed between the tab as last read and as it is now; the person's own edits are left out. */
export function changesSince({ before, shown, after }: Apart): Changes {
  const found: Found = { removed: [], added: [], more: false, words: [], told: new Set() };
  const [then, seen, now] = [before, shown, after].map(doc => textBlocks(committed(doc))) as [Map<string, Block>, Map<string, Block>, Map<string, Block>];
  const isNew = (id: string) => !then.has(id) && !seen.has(id);
  const newLines = [...now.values()].filter(block => isNew(block.id));
  const arrived = new Set(newLines.map(block => blockText(block).trim()));
  const left = new Set([...then.values()].filter(({ id }) => seen.has(id) && !now.has(id)).map(block => blockText(block).trim()));

  // Lines taken out, those that stood together as one.
  /** The lines taken out just before the first line that is new after them. */
  const rewritten = new Map<string, Change>();
  const order = [...now.keys()];
  let stands: string | undefined;
  let run: Change | null = null;
  for (const [id, block] of then) {
    if (now.has(id)) {
      stands = id;
      run = null;
      continue;
    }
    const was = blockText(block).trim();
    if (!seen.has(id)) continue;
    if (!readable(was) || arrived.has(was)) {
      found.more = true;
      continue;
    }
    found.told.add(id);
    if (run) {
      run.was += ` ${was}`;
      continue;
    }
    run = { was, text: '', line: id, ...(stands ?? order[0] ? { block: stands ?? order[0] } : {}) };
    found.removed.push(run);
    const following = order[stands ? order.indexOf(stands) + 1 : 0];
    if (following && isNew(following)) rewritten.set(following, run);
  }

  for (const [id, block] of now) {
    const old = then.get(id);
    if (old) {
      const mine = seen.get(id);
      if (mine) changesWithin(old, block, mine, found);
      continue;
    }
    if (!isNew(id)) continue;
    const text = blockText(block).trim();
    found.told.add(id);
    if (block.inline!.length) found.words.push({ block: id, first: block.inline![0]!.id, last: block.inline!.at(-1)!.id, text: blockText(block) });
    if (!readable(text) || left.has(text)) {
      found.more = true;
      continue;
    }
    const gone = rewritten.get(id);
    if (gone && alike(gone.was, text)) {
      found.removed.splice(found.removed.indexOf(gone), 1);
      found.added.push({ block: id, was: gone.was, text });
    } else found.added.push({ block: id, was: '', text });
  }

  // Ticks, then whatever else is different about a block the person left alone.
  const [was, had, has] = [before, shown, after].map(doc => new Map([...walk(doc.blocks)].map(({ block }) => [block.id, block]))) as [Map<string, Block>, Map<string, Block>, Map<string, Block>];
  for (const [id, block] of has) {
    const old = was.get(id);
    if (!old) {
      if (!had.has(id) && !block.inline && !block.children) found.more = true;
      continue;
    }
    const mine = had.get(id);
    if (!mine || own(mine) !== own(old) || own(block) === own(old)) continue;
    const ticked = block.attrs?.checked;
    const first = block.children?.find(({ inline }) => inline);
    if (block.type === 'listItem' && typeof ticked === 'boolean' && ticked !== (old.attrs?.checked ?? false) && first && readable(blockText(first))) {
      found.added.push({ block: first.id, was: '', text: blockText(first).trim(), checked: ticked });
    } else if (!found.told.has(id)) found.more = true;
  }
  for (const [id, block] of was) if (!has.has(id) && had.has(id) && !block.inline && !block.children) found.more = true;
  found.added.sort((a, b) => order.indexOf(a.block!) - order.indexOf(b.block!));
  const { told: _told, ...changes } = found;
  return changes;
}

export const anyChange = ({ removed, added, more }: Changes): boolean => more || removed.length + added.length > 0;

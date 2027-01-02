/** What the person should look over once a page's edits and others' were joined: nothing is lost, but it may not read right. Pure. */
import { type Block, blockText, type DocState, type Inline, isAtom, isText, subtreeIds, walk } from '@openartifactsai/docs-core';

/**
 * `rejected`: the page added to a suggestion someone rejected, and what it added is suggested on its own.
 * `suggested`: someone suggested an addition to words the page deleted.
 * `moved`: a sentence the page moved was deleted where it stood.
 * `twice`: both sides added the same words in one place.
 */
export type ToCheck = { block: string; text: string } & (
  | { kind: 'moved' | 'twice' }
  | { kind: 'suggested'; suggestion: string }
  | { kind: 'rejected'; rejected: string; suggestion: string }
);

/** The three versions a join has to go by, and what it made of them. */
export interface Joining {
  base: DocState;
  mine: DocState;
  site: DocState;
  doc: DocState;
}

/** The fewest characters that count as the same words, and not as a coincidence. */
const FEWEST = 8;

const idsOf = (doc: DocState): Set<string> => new Set(doc.blocks.flatMap(subtreeIds));
const said = (items: readonly Inline[]): string => items.map(item => (isAtom(item) ? '' : item.ch)).join('');
const lines = (doc: DocState): Block[] => [...walk(doc.blocks)].flatMap(({ block }) => (isText(block) ? [block] : []));

/** The stretches of a list `key` answers the same for; those it answers nothing for are left out. */
function stretches<T, K>(items: readonly T[], key: (item: T) => K | null): Array<{ key: K; items: T[]; at: number }> {
  const out: Array<{ key: K; items: T[]; at: number }> = [];
  items.forEach((item, index) => {
    const found = key(item);
    const last = out.at(-1);
    if (found === null) return;
    if (last && last.key === found && last.at + last.items.length === index) last.items.push(item);
    else out.push({ key: found, items: [item], at: index });
  });
  return out;
}

function suggestedOn({ base, mine, site, doc }: Joining): ToCheck[] {
  const [had, kept, stands] = [idsOf(base), idsOf(mine), idsOf(doc)];
  const was = new Map(lines(base).map(block => [block.id, block.inline!] as const));
  const deleted = ({ id }: Inline): boolean => !kept.has(id) && !stands.has(id);
  const found = new Map<string, ToCheck>();
  for (const line of lines(site)) {
    const before = was.get(line.id);
    if (!before || !stands.has(line.id)) continue;
    for (const { key: suggestion, items, at } of stretches(line.inline!, item => (item.suggest?.op === 'ins' && !had.has(item.id) && stands.has(item.id) ? item.suggest.id : null))) {
      const beside = [line.inline!.slice(0, at).findLast(({ id }) => had.has(id)), line.inline!.slice(at + items.length).find(({ id }) => had.has(id))];
      const run = stretches(before, item => (deleted(item) ? 'deleted' : null)).find(({ items: gone }) => gone.some(({ id }) => beside.some(one => one?.id === id)));
      if (run && said(run.items).trim() && !found.has(suggestion)) found.set(suggestion, { kind: 'suggested', block: line.id, text: said(run.items), suggestion });
    }
  }
  return [...found.values()];
}

function movedFrom({ base, mine, site, doc }: Joining): ToCheck[] {
  const [had, here, there] = [idsOf(base), idsOf(mine), idsOf(site)];
  const written = lines(doc).flatMap(block => stretches(block.inline!, ({ id }) => (here.has(id) && !had.has(id) ? 'mine' : null)).map(({ items }) => ({ block: block.id, text: said(items) })));
  return lines(base).flatMap(block =>
    stretches(block.inline!, ({ id }) => (here.has(id) || there.has(id) ? null : 'gone')).flatMap(({ items }): ToCheck[] => {
      const text = said(items).trim();
      const now = text.length >= FEWEST && written.find(({ text: own }) => own.includes(text));
      return now ? [{ kind: 'moved', block: now.block, text }] : [];
    }),
  );
}

function standsTwice({ base, mine, site, doc }: Joining): ToCheck[] {
  const [had, here, there] = [idsOf(base), idsOf(mine), idsOf(site)];
  const writer = ({ id }: { id: string }): 'mine' | 'site' | null => (had.has(id) ? null : here.has(id) ? 'mine' : there.has(id) ? 'site' : null);
  const out: ToCheck[] = [];
  /** Parts next to each other, each written whole by one side. */
  const compare = (parts: Array<{ by: 'mine' | 'site' | null; text: string; block: string }>): void => {
    let seen = new Map<string, 'mine' | 'site'>();
    for (const { by, text, block } of parts) {
      if (!by) seen = new Map();
      else if (text.length >= FEWEST && (seen.get(text) ?? by) !== by) return void out.push({ kind: 'twice', block, text });
      else seen.set(text, by);
    }
  };
  const visit = (list: readonly Block[]): void => {
    compare(list.map(block => ({ by: writer(block), text: blockText(block).trim(), block: block.id })));
    for (const block of list) {
      if (block.children) visit(block.children);
      if (!isText(block) || writer(block)) continue;
      const runs = stretches(block.inline!, item => writer(item) ?? 'both');
      compare(runs.map(({ key, items }) => ({ by: key === 'both' ? null : key, text: said(items).trim(), block: block.id })));
    }
  };
  visit(doc.blocks);
  return out;
}

export const toCheck = (joining: Joining): ToCheck[] => [...suggestedOn(joining), ...movedFrom(joining), ...standsTwice(joining)];

/** Who wrote what the page's own edits met when it came back, by the versions the server kept since. */
import { blockText, committed, type DocState, proposalIds, walk } from '@openartifactsai/docs-core';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { uiText } from '@openartifactsai/ui/language';
import { nameOfPerson } from '../app/people.ts';

/** A name, when it is known and isn't the viewer's; `agent`: the agent. */
export interface Writer {
  by?: string;
  agent?: true;
}

/** Words someone wrote in a block, a block (`line`) someone deleted, or a suggestion (`theirs`) someone made or decided. */
export interface Sought {
  kind: 'words' | 'line' | 'suggestion' | 'decided';
  block: string;
  theirs: string;
}

/** The tab's earlier versions, newest first. */
export interface TabPast {
  versions(): Promise<readonly DocVersion[]>;
  read(rev: number): Promise<DocState>;
  me?: string;
}

/** The most versions read to tell several writers apart. */
const MOST_READ = 12;

function writerOf(version: DocVersion, me?: string): Writer {
  if (version.by === 'agent') return { by: uiText('Agent'), agent: true };
  if (version.by !== 'human' || !version.user || version.user === me) return {};
  const by = version.name ?? nameOfPerson(version.user);
  return by ? { by } : {};
}

function holds(doc: DocState, { kind, block, theirs }: Sought): boolean {
  if (kind === 'suggestion' || kind === 'decided') return proposalIds(doc.blocks).includes(theirs) === (kind === 'suggestion');
  const found = [...walk(committed(doc).blocks)].find(place => place.block.id === block)?.block;
  if (kind === 'line') return !found;
  return !!found && !!theirs.trim() && blockText(found).includes(theirs);
}

/** Who wrote each of `sought` after `since`: the only one who wrote then, else the first after whose write the tab reads so. */
export async function writersOf(sought: readonly Sought[], since: number, past: TabPast): Promise<Writer[]> {
  const none = sought.map((): Writer => ({}));
  if (!sought.length) return none;
  const later = [...(await past.versions())].filter(version => version.rev > since).reverse();
  const writers = later.map(version => writerOf(version, past.me));
  if (!writers.length) return none;
  if (writers.every(({ by }) => by === writers[0]!.by)) return sought.map(() => writers[0]!);
  const found = new Map<Sought, Writer>();
  for (const [index, version] of later.slice(0, MOST_READ).entries()) {
    if (found.size === sought.length) break;
    const doc = await past.read(version.rev);
    for (const one of sought) if (!found.has(one) && holds(doc, one)) found.set(one, writers[index]!);
  }
  return sought.map(one => found.get(one) ?? {});
}

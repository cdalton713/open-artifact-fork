import { parseStoredQueryArgs } from './connectors.ts';
import { isPlainObject } from './text.ts';
import type { QuerySource } from './types.ts';

/** The cells of a Sheet that a query reads. A tab or range the query leaves out is ''. */
export interface SheetCall {
  /** The Sheet as the query names it: a page address or a folder. */
  url: string;
  tab: string;
  range: string;
}

const ARTIFACT_TOOL = 'Artifact';

/** What a query reads from a Sheet through the Artifact tool's `readCells`, or null for any other query. */
export function readSheetCall(source: Pick<QuerySource, 'tool' | 'args'>): SheetCall | null {
  if (source.tool !== ARTIFACT_TOOL) return null;
  const { action, name, url, args } = parseStoredQueryArgs(source);
  if (action !== 'call' || name !== 'read' || typeof url !== 'string' || url.trim() === '') return null;
  if (!isPlainObject(args) || args.kind !== 'readCells') return null;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return { url: url.trim(), tab: text(args.sheet), range: text(args.range) };
}

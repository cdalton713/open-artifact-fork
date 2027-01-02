/** What a person wrote in a tab that is gone, as the content of a tab of its own. */
import { applyOps, type Block, type DocState, type Inline, isAtom, isText, Refusal, type Session, type SuggestionInfo, walk } from '@openartifactsai/docs-core';

type Json = Record<string, unknown>;

/** Edits that never reached the server, and the tab they were made on (`null`: not known any more). */
export interface LeftEdits {
  base: DocState | null;
  ops: Json[];
}

export interface LeftBehind {
  /** Every line the person wrote in, whole, then the pictures and videos they added. */
  blocks: Block[];
  /** The words they deleted, one run each. */
  struck: string[];
  /** They were suggesting: what they wrote was proposed. */
  suggested: boolean;
}

const line = (inline: Inline[]): Block => ({ id: '', type: 'paragraph', inline });
const plain = (item: Inline, bold = false): Inline => (isAtom(item) ? { id: '', atom: item.atom, ...(item.attrs ? { attrs: item.attrs } : {}) } : { id: '', ch: item.ch, ...(bold ? { marks: { bold: true } } : {}) });

/** The tab once the edits are made on it, as far as they can be. */
function made(base: DocState, edits: readonly Json[][], session: Session, erased?: (id: string) => SuggestionInfo | undefined): DocState {
  let doc = base;
  for (const ops of edits) {
    try {
      doc = applyOps(doc, ops, { ...session }, erased ? { erased } : {}).doc;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
    }
  }
  return doc;
}

const itemsOf = (doc: DocState): Map<string, Inline> => new Map([...walk(doc.blocks)].flatMap(({ block }) => (block.inline ?? []).map((item): [string, Inline] => [item.id, item])));

function between(before: DocState, after: DocState): LeftBehind {
  const had = itemsOf(before);
  const has = itemsOf(after);
  const lines: Block[] = [];
  const media: Block[] = [];
  const added: Inline[] = [];
  for (const { block } of walk(after.blocks)) {
    if (!isText(block)) continue;
    const inline = block.inline ?? [];
    const own = inline.filter(item => !had.has(item.id));
    added.push(...own);
    media.push(...own.filter(item => isAtom(item) && item.atom === 'media').map(item => line([plain(item)])));
    const said = inline.filter(item => !isAtom(item) || item.atom !== 'media');
    if (own.some(item => said.includes(item) && (isAtom(item) ? item.atom !== 'hardBreak' : item.ch.trim())))
      lines.push(line(said.map(item => plain(item, typeof block.attrs?.heading === 'number'))));
  }
  const struck: string[] = [];
  for (const { block } of walk(before.blocks)) {
    let run = '';
    for (const item of [...(block.inline ?? []), null]) {
      const now = item && has.get(item.id);
      const gone = item && (!now || (now.suggest?.op === 'del' && item.suggest?.op !== 'del'));
      if (gone) run += isAtom(item) ? '' : item.ch;
      else if (run) {
        if (run.trim()) struck.push(run.trim());
        run = '';
      }
    }
  }
  return { blocks: [...lines, ...media], struck, suggested: added.length > 0 && added.every(item => item.suggest?.op === 'ins') };
}

/** What `edits` (oldest first) wrote and took away. */
export function leftBehind(edits: readonly LeftEdits[], session: Session, wordsOf: (ops: readonly Json[]) => string, erased?: (id: string) => SuggestionInfo | undefined): LeftBehind {
  const out: LeftBehind = { blocks: [], struck: [], suggested: true };
  const runs: Array<{ base: DocState | null; ops: Json[][] }> = [];
  for (const { base, ops } of edits) {
    const last = runs.at(-1);
    if (last && (!base || base === last.base)) last.ops.push(ops);
    else runs.push({ base, ops: [ops] });
  }
  for (const { base, ops } of runs) {
    const found: LeftBehind = base
      ? between(base, made(base, ops, session, erased))
      : {
          blocks: wordsOf(ops.flat())
            .split('\n')
            .filter(words => words.trim())
            .map(words => line([...words].map(ch => ({ id: '', ch })))),
          struck: [],
          suggested: ops.flat().every(op => typeof op.suggest === 'string'),
        };
    out.blocks.push(...found.blocks);
    out.struck.push(...found.struck);
    if (found.blocks.length && !found.suggested) out.suggested = false;
  }
  if (!out.blocks.length) out.suggested = false;
  return out;
}

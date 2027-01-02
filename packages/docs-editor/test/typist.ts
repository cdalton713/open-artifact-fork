/** The editor over a page's tab in Suggesting: plans are made against it and written by the page. */
import assert from 'node:assert/strict';
import { applyOps, type Block, type DocState, isAtom, parseMarkdown, type Session } from '@openartifactsai/docs-core';
import { EditorState } from 'prosemirror-state';
import { pmDocOf, posOfIdPlace } from '../src/editor/binding.ts';
import { type Plan, type PlanContext, planInsert, textContent } from '../src/suggest/typing.ts';

/** What holds the tab: a page of a type server, or a tab kept in memory. */
export interface Desk {
  sync: { readonly shadow: DocState; write(ops: Array<Record<string, unknown>>): unknown };
}

let fresh = 0;

/** The tab's state, and the caret a plan leaves. */
export class Typist {
  readonly page: Desk;
  readonly started = new Set<string>();
  caret = 0;
  constructor(page: Desk) {
    this.page = page;
  }
  get shadow(): DocState {
    return this.page.sync.shadow;
  }
  get state(): EditorState {
    return EditorState.create({ doc: pmDocOf(this.shadow) });
  }
  get ctx(): PlanContext {
    const session = (this.page.sync as unknown as { session: Session }).session;
    return {
      state: this.state,
      shadow: this.shadow,
      mine: id => this.started.has(id),
      take: count => Array.from({ length: count }, (_, index) => `${session.sess}.${session.next + index}`),
      fresh: () => {
        const id = `sg_test${++fresh}`;
        this.started.add(id);
        return id;
      },
    };
  }
  /** Position in text block `index` (top-level, or the first text block inside it) at `offset`. */
  at(index: number, offset = 0): number {
    const doc = this.state.doc;
    let pos = 0;
    for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
    let inner = pos + 1;
    while (!doc.resolve(inner).parent.isTextblock) inner++;
    return inner + offset;
  }
  run(plan: Plan | null): Plan | null {
    assert.ok(plan);
    if (plan.kind === 'write') this.page.sync.write(plan.ops);
    if (plan.kind !== 'refuse') {
      const caret = plan.caret;
      const pos = 'bid' in caret ? posOfIdPlace(this.state.doc, this.shadow, caret) : 'stay' in caret ? this.caret : caret.near;
      assert.notEqual(pos, null, 'the caret has a place');
      this.caret = pos!;
    }
    return plan;
  }
  type(text: string): Plan | null {
    let last: Plan | null = null;
    for (const ch of text) last = this.run(planInsert(this.ctx, this.caret, this.caret, textContent(ch)));
    return last;
  }
}

/** The block's text with additions in [] and struck words in {}. */
export function marked(doc: DocState, index: number): string {
  let out = '';
  let open = '';
  for (const item of doc.blocks[index]!.inline ?? []) {
    const op = item.suggest?.op ?? '';
    if (op !== open) {
      out += open === 'ins' ? ']' : open === 'del' ? '}' : '';
      out += op === 'ins' ? '[' : op === 'del' ? '{' : '';
      open = op;
    }
    out += isAtom(item) ? '¶' : item.ch;
  }
  return out + (open === 'ins' ? ']' : open === 'del' ? '}' : '');
}

const SIGN: Record<string, string> = { ins: '+', del: '-', join: '^' };
const NAME: Record<string, string> = { codeBlock: 'code:', horizontalRule: 'rule', list: 'list', blockquote: 'quote', table: 'table' };

/** A block with its suggestion's sign, words added in [] and struck in {}. */
function drawn(block: Block): string {
  const sign = SIGN[block.suggest?.op ?? ''] ?? '';
  const name = NAME[block.type] ?? '';
  if (block.inline) return `${sign}${block.attrs?.heading ? '#' : ''}${name}${marked({ blocks: [block] } as unknown as DocState, 0) || '_'}`;
  const inside = (block.children ?? []).map(drawn).join(' ');
  return `${sign}${name}${inside && `(${inside})`}`;
}
export const all = (doc: DocState) => doc.blocks.map(drawn).join(' ');

/** A tab of `markdown` in memory. */
export function sit(markdown: string): Typist {
  const session = { sess: 'me', next: 1 };
  let serial = 0;
  let shadow: DocState = { rev: 0, blocks: parseMarkdown(markdown, { take: () => `b.${++serial}` }) };
  const write = (ops: Array<Record<string, unknown>>) => (shadow = applyOps(shadow, ops, session).doc);
  return new Typist({ sync: { get shadow() { return shadow; }, session, write } as Typist['page']['sync'] });
}

/** Position of `line` (`tw|o`) in the tab. */
export function placeOf(typist: Typist, line: string): number {
  let pos = -1;
  typist.state.doc.descendants((node, at) => {
    if (pos < 0 && node.isTextblock && node.textContent === line.replace('|', '')) pos = at + 1 + line.indexOf('|');
  });
  assert.ok(pos > 0, `no line ${line}`);
  return pos;
}

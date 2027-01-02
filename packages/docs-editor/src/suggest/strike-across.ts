/**
 * In Suggesting, over a selection of several blocks: its words are struck where they are. Paragraphs that can run
 * together are proposed to; otherwise, as from one cell of a table to another, or from a paragraph into a list, whole
 * blocks between the ends are proposed to go and each line stays a line. A table keeps its cells and rows.
 */
import { Selection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { coveredIn, crossesCells, type Range, wordsOfCell } from '../editor/across-cells.ts';
import { schema } from '../editor/schema.ts';
import { type Caret, itemIndexAt, ownOf, type Plan, type PlanContext, planRemove, REFUSALS, textPlace, textSpans } from './typing.ts';
import { planBlockDelete } from './whole-blocks.ts';

type Write = Extract<Plan, { kind: 'write' }>;

/** Whether the lines `from`..`to` runs over can each be proposed to join the one before. */
function runsTogether(ctx: PlanContext, from: number, to: number): boolean {
  const { spans, other } = textSpans(ctx, from, to);
  const home = ({ place: { $pos, depth } }: (typeof spans)[number]) => ($pos.node(depth - 1).type === schema.nodes.listItem ? schema.nodes.listItem : $pos.node(depth - 1));
  const [first, ...rest] = spans;
  const fits = (span: (typeof spans)[number]) => span.place.node.type === schema.nodes.paragraph && span.place.node.attrs.heading === first!.place.node.attrs.heading && home(span) === home(first!);
  return !other && !!first && fits(first) && rest.every(fits);
}

/** The caret between the characters at `pos`, whatever happens to those after it. */
function caretAt(ctx: PlanContext, pos: number, bias: -1 | 1): Caret {
  const place = textPlace(ctx, pos);
  if (!place) return { near: pos, bias };
  return { bid: place.block.id, after: place.block.inline![itemIndexAt(place.node, pos - place.start) - 1]?.id ?? null };
}

/** The words and whole blocks a selection covers, by where they stand, and where it begins and ends. */
function covered(ctx: PlanContext, selection: Selection): { ranges: Range[]; from: number; to: number } | null {
  const { doc } = ctx.state;
  if (selection instanceof CellSelection) {
    const cells = selection.ranges.map(({ $from }) => $from.pos - 1).sort((one, other) => one - other);
    const last = cells.at(-1)!;
    const edges = [Selection.near(doc.resolve(cells[0]! + 1)).from, Selection.near(doc.resolve(last + doc.nodeAt(last)!.nodeSize - 1), -1).to];
    return { ranges: cells.flatMap(pos => wordsOfCell(doc.nodeAt(pos)!, pos)), from: edges[0]!, to: edges[1]! };
  }
  const { $from, $to, from, to } = selection;
  if (from >= to || !$from.parent.isTextblock || !$to.parent.isTextblock || $from.sameParent($to)) return null;
  return { ranges: coveredIn(doc, from, to), from, to };
}

/** The person's own suggestion on words already in `ranges`: what is struck around them joins it. */
export function ownIn(ctx: PlanContext, ranges: readonly Range[]): string | undefined {
  const words = ranges.flatMap(({ from, to }) => textSpans(ctx, from, to).spans.flatMap(({ place, a, b }) => place.block.inline!.slice(a, b)));
  return words.map(word => ownOf(ctx, word.suggest)).find(id => id !== null) ?? undefined;
}

export function strike(ctx: PlanContext, { from, to }: Range, dir: -1 | 1): Plan | null {
  return ctx.state.doc.resolve(from).parent.isTextblock ? planRemove(ctx, from, to, dir) : planBlockDelete(ctx, from, to, true);
}

/**
 * A selection of several blocks or cells struck, as one suggestion; `dir` says which end the caret goes to. `put` works
 * out what goes in where it begins (the words typed or pasted over it): that joins the same suggestion, and the caret
 * goes after it. Null for a selection in one line.
 */
export function planAcross(ctx: PlanContext, selection: Selection, dir: -1 | 1, put?: (ctx: PlanContext, at: number) => Plan | null): Plan | null {
  const cells = selection instanceof CellSelection;
  const over = covered(ctx, selection);
  if (!over) return null;
  const { from, to } = over;
  const id = ownIn(ctx, over.ranges) ?? ctx.fresh();
  const one: PlanContext = { ...ctx, fresh: () => id };
  const added = put?.(one, from) ?? null;
  if (put && !added) return { kind: 'refuse', why: REFUSALS.notYet };
  if (added && added.kind !== 'write') return added;

  const together = !cells && !crossesCells(selection) && runsTogether(ctx, from, to);
  const plans = together ? [planRemove(one, from, to, dir)] : over.ranges.map(range => strike(one, range, dir));
  const refused = plans.find(plan => plan?.kind === 'refuse');
  if (refused) return refused;
  const struck = plans.filter((plan): plan is Write => plan?.kind === 'write');
  const caret = added?.caret ?? (dir < 0 ? caretAt(ctx, from, 1) : caretAt(ctx, to, -1));
  // One line of words goes in first, beside the characters it names. Lines break the first one, which the joins name.
  const ops = struck.flatMap(plan => plan.ops);
  const all = !added ? ops : added.ops.length > 1 ? [...ops, ...added.ops] : [...added.ops, ...ops];
  return all.length ? { kind: 'write', ops: all, id: added?.id ?? struck[0]!.id, caret } : { kind: 'move', caret };
}

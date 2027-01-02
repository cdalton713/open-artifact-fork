/**
 * In Suggesting, a table pasted in a table goes cell by cell: the words of each are proposed in the cell it falls on, and
 * what stood there is struck, all as one suggestion. Over picked cells it is cut or repeated to fill them. Refused where
 * it would need more rows or columns.
 */
import { Slice } from 'prosemirror-model';
import { Selection } from 'prosemirror-state';
import { __clipCells, __pastedCells, CellSelection, isInTable, selectedRect } from 'prosemirror-tables';
import { crossesCells, wordsOfCell } from '../editor/across-cells.ts';
import { ownIn, strike } from './strike-across.ts';
import { flattenSlice, type Plan, type PlanContext, planInsert, REFUSALS } from './typing.ts';

export function planFill(ctx: PlanContext, selection: Selection, slice: Slice): Plan | null {
  const { state } = ctx;
  const several = selection instanceof CellSelection;
  const copied = isInTable(state) && (several || !crossesCells(selection)) ? __pastedCells(slice) : null;
  if (!copied) return null;
  const { map, tableStart, left, top, right, bottom } = selectedRect(state);
  const { rows, width, height } = several ? __clipCells(copied, right - left, bottom - top) : copied;
  if (left + width > map.width || top + height > map.height) return { kind: 'refuse', why: REFUSALS.notYet };

  const filled = new Map<number, Slice>();
  rows.forEach((row, down) => {
    let across = 0;
    for (const { content, attrs } of row.content) {
      const pos = tableStart + map.map[(top + down) * map.width + left + across]!;
      if (!filled.has(pos)) filled.set(pos, new Slice(content, 0, 0));
      across += Number(attrs.colspan);
    }
  });
  const places = [...filled].map(([pos, held]) => ({ at: Selection.near(state.doc.resolve(pos + 1)).from, was: wordsOfCell(state.doc.nodeAt(pos)!, pos), words: flattenSlice(held, false).content }));

  const id = ownIn(ctx, places.flatMap(({ was }) => was)) ?? ctx.fresh();
  let taken = 0;
  const one: PlanContext = { ...ctx, fresh: () => id, take: count => ctx.take((taken += count)).slice(taken - count) };
  const plans = places.flatMap(({ at, was, words }) => [words.length ? planInsert(one, at, at, words) : null, ...was.map(range => strike(one, range, 1))]);
  const writes: Extract<Plan, { kind: 'write' }>[] = [];
  for (const plan of plans) {
    if (plan?.kind === 'refuse') return plan;
    if (plan?.kind === 'write') writes.push(plan);
  }
  const last = plans.findLast(plan => plan?.kind === 'write' && plan.ops[0]?.op === 'insert') ?? writes.at(-1);
  return last?.kind === 'write' ? { kind: 'write', ops: writes.flatMap(({ ops }) => ops), id, caret: last.caret } : null;
}

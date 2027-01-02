/**
 * Where a slide names typefaces: its own `font-family`, an element's, a list
 * level's, a table row's or cell's, and the ones set on single words. Reads
 * the families named there and rebuilds the slide with other ones. Whatever
 * keeps its families is returned as the same object.
 */

import { familyList, nodeAt, normalizeRuns, type NodePath, type Run, type Slide, type SlideNode, type StyleMap, type TableCell, type TableRow, type WordsLook } from '@openartifactsai/slides-core';

/** Returns the stack to write in place of `stack`; '' takes the declaration out. */
export type StackChange = (stack: string) => string;

function each<T>(list: readonly T[], change: (item: T) => T): T[] {
  let touched = false;
  const next = list.map((item) => {
    const changed = change(item);
    if (changed !== item) touched = true;
    return changed;
  });
  return touched ? next : (list as T[]);
}

function changeStyle(style: StyleMap, change: StackChange): StyleMap {
  const stack = style['font-family'];
  if (!stack) return style;
  const next = change(stack);
  if (next === stack) return style;
  const changed: StyleMap = { ...style, 'font-family': next };
  if (!next) delete changed['font-family'];
  return changed;
}

/** The runs with the families of single words changed. */
export function changeWordStacks(runs: Run[], change: StackChange): Run[] {
  const changed = each(runs, (run) => {
    const look = run.marks?.look;
    const stack = look?.['font-family'];
    if (!stack) return run;
    const next = change(stack);
    if (next === stack) return run;
    const words: WordsLook = { ...look, 'font-family': next };
    if (!next) delete words['font-family'];
    return { ...run, marks: { ...run.marks, look: words } };
  });
  return changed === runs ? runs : normalizeRuns(changed);
}

/** A table cell with the families it and its words name changed. */
export function changeCellStacks(cell: TableCell, change: StackChange): TableCell {
  const style = changeStyle(cell.style, change);
  const runs = changeWordStacks(cell.runs, change);
  return style === cell.style && runs === cell.runs ? cell : { ...cell, style, runs };
}

function changeRowStacks(row: TableRow, change: StackChange): TableRow {
  const style = changeStyle(row.style, change);
  const cells = each(row.cells, (cell) => changeCellStacks(cell, change));
  return style === row.style && cells === row.cells ? row : { ...row, style, cells };
}

/** An element with the families named inside it changed, its own left alone. */
export function changeInnerStacks(node: SlideNode, change: StackChange): SlideNode {
  switch (node.kind) {
    case 'text': {
      const runs = changeWordStacks(node.runs, change);
      return runs === node.runs ? node : { ...node, runs };
    }
    case 'list': {
      const items = each(node.items, (item) => {
        const runs = changeWordStacks(item.runs, change);
        return runs === item.runs ? item : { ...item, runs };
      });
      let levels = node.levels;
      for (const [depth, style] of Object.entries(node.levels ?? {})) {
        const next = changeStyle(style, change);
        if (next !== style) levels = { ...levels, [Number(depth)]: next };
      }
      if (items === node.items && levels === node.levels) return node;
      return { ...node, items, ...(levels ? { levels } : {}) };
    }
    case 'textbox': {
      const blocks = each(node.blocks, (block) => changeNodeStacks(block, change));
      return blocks === node.blocks ? node : { ...node, blocks };
    }
    case 'table': {
      const rows = each(node.rows, (row) => changeRowStacks(row, change));
      return rows === node.rows ? node : { ...node, rows };
    }
    case 'shape': {
      const label = node.label && changeNodeStacks(node.label, change);
      return !label || label === node.label ? node : { ...node, label };
    }
    case 'box': {
      const children = each(node.children, (child) => changeNodeStacks(child, change));
      return children === node.children ? node : { ...node, children };
    }
    default:
      return node;
  }
}

/** An element with every family it and what it holds name changed. */
export function changeNodeStacks<T extends SlideNode>(node: T, change: StackChange): T {
  const inside = changeInnerStacks(node, change) as T;
  const style = changeStyle(inside.style, change);
  return style === inside.style ? inside : { ...inside, style };
}

/** A slide with every family it and its elements name changed. */
export function changeSlideStacks(slide: Slide, change: StackChange): Slide {
  const style = changeStyle(slide.style, change);
  const children = each(slide.children, (child) => changeNodeStacks(child, change));
  return style === slide.style && children === slide.children ? slide : { ...slide, style, children };
}

/** Every stack an element and what it holds name, in order. */
export function nodeStacks(node: SlideNode): string[] {
  const stacks: string[] = [];
  changeNodeStacks(node, (stack) => {
    stacks.push(stack);
    return stack;
  });
  return stacks;
}

/** The stack the element at `path` takes over from what holds it, when it names none itself. */
export function stackAbove(slide: Slide, path: NodePath): string | undefined {
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const stack = nodeAt(slide, path.slice(0, depth))?.style['font-family'];
    if (stack) return stack;
  }
  return slide.style['font-family'];
}

/** The families every one of the stacks names, lower-cased. */
export function familiesOf(stacks: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const stack of stacks) for (const name of familyList(stack)) names.add(name.toLowerCase());
  return names;
}

const slideFamilies = new WeakMap<Slide, ReadonlySet<string>>();

function familiesOn(slide: Slide): ReadonlySet<string> {
  let names = slideFamilies.get(slide);
  if (!names) {
    const stacks: string[] = [];
    changeSlideStacks(slide, (stack) => {
      stacks.push(stack);
      return stack;
    });
    names = familiesOf(stacks);
    slideFamilies.set(slide, names);
  }
  return names;
}

/** Every family the slides name, lower-cased. */
export function usedFamilies(slides: Iterable<Slide>): Set<string> {
  return new Set([...slides].flatMap((slide) => [...familiesOn(slide)]));
}

/** The rows of the layer list, and how clicks and keys on them move the focus and the selection. */

import { inPaintOrder, isAncestorPath, nodeAt, parsePathKey, pathKey, samePath, type NodePath, type Slide, type SlideNode, type ZMove } from '@openartifactsai/slides-core';
import { pickSlide } from './slide-pick.ts';

/** The key of the row for the slide's background, which stands for no object. */
export const BACKGROUND_ROW = 'background';

/** One shown row, front to back. The background's has no path. */
export interface LayerItem {
  key: string;
  path: NodePath | null;
  node: SlideNode | null;
  /** The row this one is inside, or null at the top. */
  parent: string | null;
  depth: number;
  /** Its place in the row it is inside (from 0), and how many are there. */
  at: number;
  count: number;
  /** Whether its own rows are shown; undefined when it has none. */
  open: boolean | undefined;
}

/** What the list opens: a box with children. An artifact card is one object. */
function partsOf(node: SlideNode): readonly SlideNode[] {
  return node.kind === 'box' && !node.artifact ? node.children : [];
}

/** The rows the list shows, with the ones inside a `closed` row left out. */
export function layerItems(slide: Slide, closed: ReadonlySet<string>): LayerItem[] {
  const items: LayerItem[] = [];
  const add = (nodes: readonly SlideNode[], base: NodePath, count: number): void => {
    inPaintOrder(nodes).reverse().forEach(({ child: node, index }, at) => {
      const path = [...base, index];
      const key = pathKey(path);
      const parts = partsOf(node);
      const open = parts.length > 0 ? !closed.has(key) : undefined;
      items.push({ key, path, node, parent: base.length ? pathKey(base) : null, depth: base.length, at, count, open });
      if (open) add(parts, path, parts.length);
    });
  };
  const top = slide.children.length + 1;
  add(slide.children, [], top);
  items.push({ key: BACKGROUND_ROW, path: null, node: null, parent: null, depth: 0, at: top - 1, count: top, open: undefined });
  return items;
}

/** The closed rows that stay closed once `selection` has to be in sight. */
export function closedAround(closed: ReadonlySet<string>, selection: readonly NodePath[]): ReadonlySet<string> {
  const above = new Set(selection.flatMap((path) => path.slice(1).map((_, depth) => pathKey(path.slice(0, depth + 1)))));
  const kept = [...closed].filter((key) => !above.has(key));
  return kept.length === closed.size ? closed : new Set(kept);
}

/** The closed rows after an edit: each goes with its object, or keeps its place when the object was rewritten. */
export function closedAfterEdit(before: Slide, after: Slide, closed: ReadonlySet<string>): ReadonlySet<string> {
  if (closed.size === 0) return closed;
  const places = new Map<SlideNode, string>();
  const note = (nodes: readonly SlideNode[], base: NodePath): void => {
    nodes.forEach((node, index) => {
      places.set(node, pathKey([...base, index]));
      note(partsOf(node), [...base, index]);
    });
  };
  note(after.children, []);
  return new Set([...closed].map((key) => {
    const node = nodeAt(before, parsePathKey(key));
    return (node && places.get(node)) ?? key;
  }));
}

/** What a press on a row does: pick it alone, add or drop it, pick up to it, or carry the range on to it. */
export type LayerPick = 'only' | 'toggle' | 'range' | 'extend';

/** The selection after a press, the last picked last, and the row a range starts from. */
export interface LayerSelection {
  paths: NodePath[];
  anchor: string | null;
}

/** A row that stands for no object clears the selection. A range stays among the rows beside the pressed one. */
export function pickLayer(items: readonly LayerItem[], selection: readonly NodePath[], anchor: string | null, pressed: LayerItem, how: LayerPick): LayerSelection {
  if (!pressed.path) return { paths: [], anchor: null };
  if (how === 'only') return { paths: [pressed.path], anchor: pressed.key };
  const peers = new Map(items.flatMap((item) => (item.path && item.parent === pressed.parent ? [[item.key, item.path] as const] : [])));
  const picked = new Set(selection.map(pathKey));
  const chosen = [...peers.keys()].filter((key) => picked.has(key));
  const start = anchor !== null && chosen.includes(anchor) ? anchor : (chosen[0] ?? null);
  const emptied = how === 'toggle' && chosen.length === 1 && chosen[0] === pressed.key;
  const next: { ids: string[]; anchor: string | null } = emptied ? { ids: [], anchor: null } : pickSlide([...peers.keys()], chosen, null, start, pressed.key, how);
  const group = next.ids.map((key) => peers.get(key)!);
  const kept = selection.filter(
    (path) => !peers.has(pathKey(path)) && !group.some((other) => isAncestorPath(other, path) || isAncestorPath(path, other)),
  );
  return { paths: [...kept, ...group], anchor: next.anchor };
}

/** Where a key takes the focus, or which row it opens or closes; null for a key the list leaves alone. */
export type LayerStep = { to: LayerItem | null } | { open: boolean };

/** The arrows, Home and End, from the row at `from`. */
export function layerStep(items: readonly LayerItem[], from: LayerItem, key: string): LayerStep | null {
  const index = items.findIndex((item) => item.key === from.key);
  const last = items.length - 1;
  switch (key) {
    case 'ArrowDown':
      return { to: items[Math.min(last, index + 1)] ?? null };
    case 'ArrowUp':
      return { to: items[Math.max(0, index - 1)] ?? null };
    case 'Home':
      return { to: items[0] ?? null };
    case 'End':
      return { to: items[last] ?? null };
    case 'ArrowLeft':
      return from.open ? { open: false } : { to: items.find((item) => item.key === from.parent) ?? null };
    case 'ArrowRight':
      return from.open === false ? { open: true } : { to: from.open ? (items[index + 1] ?? null) : null };
    default:
      return null;
  }
}

/** The fields of a key press {@link layerArrowMove} reads. */
export interface ArrowPress {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

const ARROW_MOVES: Partial<Record<string, { step: ZMove; end: ZMove }>> = {
  ArrowUp: { step: 'forward', end: 'front' },
  ArrowDown: { step: 'backward', end: 'back' },
};

/** Command (Control off a Mac) with an arrow moves the row's object one step, and with Shift all the way. */
export function layerArrowMove(event: ArrowPress, apple: boolean): ZMove | null {
  const [command, other] = apple ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  const moves = command && !other && !event.altKey ? ARROW_MOVES[event.key] : undefined;
  return moves?.[event.shiftKey ? 'end' : 'step'] ?? null;
}

/** The row Tab stops at: the one last focused while it is selected, else the last one selected, else the last focused, else the first. */
export function layerTabStop(items: readonly LayerItem[], selection: readonly NodePath[], focused: string | null): string | null {
  const own = items.find((item) => item.key === focused);
  if (own?.path && selection.some((path) => samePath(path, own.path!))) return own.key;
  const end = selection.at(-1);
  const newest = end && items.find((item) => item.key === pathKey(end));
  return (newest || own || items[0])?.key ?? null;
}

/** The row that had the focus before an edit. */
export interface FocusedLayer {
  key: string;
  node: SlideNode | null;
  index: number;
}

/** Where the focus goes after an edit: with its object, else the row now in its place. */
export function layerAfterEdit(items: readonly LayerItem[], last: FocusedLayer): LayerItem | null {
  const same = last.node ? items.filter((item) => item.node === last.node) : [];
  return same.find((item) => item.key === last.key) ?? same[0] ?? items.find((item) => item.key === last.key) ?? items[Math.min(last.index, items.length - 1)] ?? null;
}

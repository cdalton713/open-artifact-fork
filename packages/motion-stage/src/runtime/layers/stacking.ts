import type { Item } from './item.ts';
import { isPen } from './parts.ts';

/** Placement cues accumulated over a stretch, so a momentary fade doesn't reorder the tree. */
export interface Stack {
  level: number;
  grid: boolean;
  context: boolean;
  raised: boolean;
  inline: boolean;
  space: boolean;
}

const contextStyles = [
  'transform', 'rotate', 'translate', 'scale', 'perspective', 'filter', 'backdrop-filter',
  'clip-path', 'mask-image', 'mix-blend-mode', 'will-change', 'isolation',
];

const isolatingContainment = new Set(['paint', 'layout', 'content', 'strict']);

function ownPlane(css: CSSStyleDeclaration): boolean {
  if (css.position === 'fixed' || css.position === 'sticky' || parseFloat(css.opacity) < 1) return true;
  if (css.transformStyle === 'preserve-3d' || css.contain?.split(' ').some((token) => isolatingContainment.has(token))) return true;
  return contextStyles.some((name) => !['', 'none', 'auto', 'normal'].includes(css.getPropertyValue(name)));
}

export function notePosition(item: Item, css: CSSStyleDeclaration): void {
  const parentGrid = item.up?.stack?.grid ?? false;
  const prior = item.stack;
  const positioned = css.position !== 'static';
  const z = positioned || parentGrid ? parseInt(css.zIndex, 10) : NaN;
  const context = Boolean(prior?.context || Number.isFinite(z) || ownPlane(css));
  const raised = Boolean(prior?.raised || positioned || context || (item.words && Array.from(item.el.querySelectorAll('*')).some((part) => {
    if (isPen(part)) return false;
    const style = getComputedStyle(part);
    return style.position === 'relative' || ownPlane(style);
  })));
  item.stack = {
    grid: css.display === 'contents' ? parentGrid : /flex|grid/.test(css.display),
    level: Math.max(z || 0, prior?.level ?? -Infinity),
    context,
    raised,
    inline: Boolean(prior?.inline || !(css.position === 'absolute' || css.position === 'fixed')),
    space: Boolean(prior?.space || parentGrid || css.height !== '0px' || (item.el instanceof HTMLElement && item.el.offsetHeight > 0)),
  };
}

interface NodeInStack {
  stack?: Stack;
  up: NodeInStack | null;
  art: boolean;
  rank?: number;
}
interface Entry {
  node: NodeInStack;
  order: number;
  level: number;
  flow: boolean;
  depth: number;
  root: NodeInStack | null;
}
function inFlow(node: NodeInStack): boolean {
  const stack = node.stack;
  return !!stack && stack.inline && (stack.space || !stack.raised);
}

/** In document order on input. A z-index competes only with its peers in the enclosing stacking context. */
export function assignDepth(nodes: readonly NodeInStack[]): void {
  const children = new Map<NodeInStack | null, Entry[]>();
  const entries = nodes.map((node, order): Entry => {
    const flow = inFlow(node);
    const level = node.stack?.level ?? 0;
    let parent = node.up;
    if (!node.art) {
      while (parent && (level ? !parent.stack?.context : !flow && !parent.stack?.raised)) parent = parent.up;
    }
    let root: NodeInStack | null = node;
    while (root && inFlow(root)) root = root.up;
    const entry = { node, order, flow, level, root, depth: order };
    const group = children.get(parent);
    if (group) group.push(entry);
    else children.set(parent, [entry]);
    return entry;
  });

  // Siblings in normal flow stay in reading order as one run. A positioned descendant lifts that run.
  for (const item of entries.reverse()) {
    if (!item.flow || item.node.stack?.raised) continue;
    item.depth = -1;
    for (const inner of children.get(item.node) ?? []) if (inner.flow) item.depth = Math.max(item.depth, inner.depth);
  }
  let next = 0;
  function visit(parent: NodeInStack | null): void {
    const group = children.get(parent);
    if (!group) return;
    const runs = new Map<NodeInStack | null, Map<number, number>>();
    for (const { root, flow, level, depth } of group) {
      if (!flow) continue;
      let levels = runs.get(root);
      if (!levels) runs.set(root, (levels = new Map()));
      levels.set(level, Math.max(levels.get(level) ?? -1, depth));
    }
    for (const item of group) if (item.flow) item.depth = runs.get(item.root)?.get(item.level) ?? item.depth;
    group.sort((a, b) => b.level - a.level || b.depth - a.depth || a.order - b.order);
    for (const { node } of group) {
      visit(node);
      node.rank = next++;
    }
  }
  visit(null);
}

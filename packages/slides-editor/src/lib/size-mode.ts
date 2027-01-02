/** How a child of a stack or grid is sized along each dimension: to its content (hug), by a size of its own (fixed), or by the room it is given (fill). */
import { collapseSides, marginEdges, parentAt, type NodePath, type Slide, type SlideNode, type StyleMap, type StylePatch } from '@openartifactsai/slides-core';

export type SizeMode = 'hug' | 'fixed' | 'fill';
export type Dimension = 'w' | 'h';

/** How the parent lays out its children. */
export interface ParentLayout {
  kind: 'stack' | 'grid';
  /** Stack direction. */
  row: boolean;
  /** The parent's align-items (stretch by default). */
  alignItems: string;
}

export function parentLayout(slide: Slide, path: NodePath): ParentLayout {
  const style: StyleMap = (path.length > 1 ? parentAt(slide, path)?.style : slide.style) ?? {};
  return {
    kind: style.display === 'grid' ? 'grid' : 'stack',
    row: style['flex-direction'] === 'row' || style['flex-direction'] === 'row-reverse',
    alignItems: style['align-items'] ?? 'stretch',
  };
}

/** True when `dimension` runs along the parent's main axis. */
function isMain(parent: ParentLayout, dimension: Dimension): boolean {
  return parent.kind === 'stack' && parent.row === (dimension === 'w');
}

/** The self-alignment property that sizes a cross-axis / cell dimension. */
function selfKey(parent: ParentLayout, dimension: Dimension): 'align-self' | 'justify-self' {
  return parent.kind === 'grid' && dimension === 'w' ? 'justify-self' : 'align-self';
}

/** Elements with no content to size to: they have a size of their own. */
const SIZED: ReadonlySet<SlideNode['kind']> = new Set(['icon', 'shape', 'chart', 'connector', 'rule']);

const grows = (style: StyleMap): boolean => /^[1-9]/.test(style.flex ?? '') || Number(style['flex-grow'] ?? 0) > 0;

/** The two margins along `dimension`. */
const marginsAlong = (dimension: Dimension): ['left', 'right'] | ['top', 'bottom'] => (dimension === 'w' ? ['left', 'right'] : ['top', 'bottom']);

/** An `auto` margin takes the spare room along `dimension`, so the element is not stretched over it, whatever the alignment says. */
function hasAutoMargin(style: StyleMap, dimension: Dimension): boolean {
  const edges = marginEdges(style.margin);
  return marginsAlong(dimension).some((edge) => edges[edge] === 'auto');
}

/** The margin without `auto` along `dimension`: that side has none. */
function withoutAutoMargin(style: StyleMap, dimension: Dimension): Pick<StylePatch, 'margin'> {
  if (!hasAutoMargin(style, dimension)) return {};
  const edges = marginEdges(style.margin);
  for (const edge of marginsAlong(dimension)) if (edges[edge] === 'auto') edges[edge] = '0';
  const margin = collapseSides([edges.top, edges.right, edges.bottom, edges.left]);
  return { margin: margin === '0' ? undefined : margin };
}

/** Reads the size mode of a flow child along one dimension. */
export function sizeModeOf(node: SlideNode, parent: ParentLayout, dimension: Dimension): SizeMode {
  const size = node.style[dimension === 'w' ? 'width' : 'height'];
  if (size && size !== 'auto' && size !== '100%') return 'fixed';
  if (size === '100%') return 'fill';
  if (isMain(parent, dimension)) return grows(node.style) ? 'fill' : 'hug';
  if (hasAutoMargin(node.style, dimension)) return SIZED.has(node.kind) ? 'fixed' : 'hug';
  const self = node.style[selfKey(parent, dimension)];
  if (self) return self === 'stretch' ? 'fill' : 'hug';
  // No self-alignment: the parent's align-items decides (grid cells stretch too).
  return parent.alignItems === 'stretch' || parent.alignItems === 'normal' ? 'fill' : 'hug';
}

/** The style patch that gives a flow child `mode` along `dimension`. `measured`: its size in slide px, for a fixed one. */
export function sizeModePatch(node: SlideNode, parent: ParentLayout, dimension: Dimension, mode: SizeMode, measured: number): StylePatch {
  const sizeKey = dimension === 'w' ? 'width' : 'height';
  if (isMain(parent, dimension)) {
    if (mode === 'fill') return { [sizeKey]: undefined, flex: '1', 'flex-grow': undefined, 'flex-basis': undefined, ...(grows(node.style) ? {} : withoutAutoMargin(node.style, dimension)) };
    if (mode === 'fixed') return { [sizeKey]: `${Math.round(measured)}px`, flex: 'none', 'flex-grow': undefined };
    return { [sizeKey]: undefined, flex: undefined, 'flex-grow': undefined, 'flex-basis': undefined };
  }
  const key = selfKey(parent, dimension);
  if (mode === 'fill') return { [sizeKey]: undefined, [key]: 'stretch', ...withoutAutoMargin(node.style, dimension) };
  if (mode === 'fixed') return { [sizeKey]: `${Math.round(measured)}px`, [key]: node.style[key] === 'stretch' ? undefined : node.style[key] };
  // The margins place it already.
  if (hasAutoMargin(node.style, dimension)) return { [sizeKey]: undefined };
  return { [sizeKey]: undefined, [key]: 'start' };
}

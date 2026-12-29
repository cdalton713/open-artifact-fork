import { attributeValue, elementChildren, styleMap, type HtmlElement, type StylePatch } from '@openartifactsai/dc';
import { PLAIN_PX, placedPx } from './placed-px.ts';
import { parseTransform } from './transform.ts';
import { layerOf } from './lone-shape.ts';

export interface LayerStyle {
  inline: Record<string, string>;
  computed: Record<string, string>;
  pinned?: readonly string[];
}

export type LayerReading = (node: HtmlElement) => LayerStyle;
const inlineOf = (element: HtmlElement) => styleMap(attributeValue(element, 'style') ?? '');
const declared = (value: string | undefined) => Boolean(value && value !== 'auto' && value !== 'none');
const sides = [['left', 'right'], ['top', 'bottom']] as const;

/** Both anchors move together. Pixel declarations stay authoritative while a frame is repainting. */
export function arrowOffsets({ inline, computed, pinned }: LayerStyle, dx: number, dy: number): StylePatch | null {
  const result: Record<string, string> = {};
  for (const [axis, delta] of [dx, dy].entries()) {
    if (!delta) continue;
    const [near, far] = sides[axis]!;
    const active = (edge: string) => pinned?.includes(edge) === true || declared(inline[edge]);
    const opposite = active(far);
    for (const edge of [near, far]) {
      if (edge === far ? !opposite : opposite && !active(near)) continue;
      if (!PLAIN_PX.test(inline[edge] ?? '') && !PLAIN_PX.test(computed[edge] ?? '')) return null;
      const start = placedPx(inline[edge], computed[edge]);
      result[edge] = Math.round(100 * (start + (edge === far ? -delta : delta))) / 100 + 'px';
    }
  }
  return result;
}

/** The keyboard moves visually left/right even inside a mirrored parent. */
function signOf(style: LayerStyle, horizontal: boolean): number {
  const get = (name: string) => style.inline[name] ?? style.computed[name];
  if (['translate', 'scale', 'rotate'].some((name) => declared(get(name)))) return 0;
  const text = get('transform') ?? '';
  const parts = parseTransform(text);
  if (parts) {
    const angle = parts.rotate * Math.PI / 180;
    if (Math.abs(Math.sin(angle)) > 0.0001) return 0;
    return Math.sign(Math.cos(angle) * ((horizontal ? parts.sx : parts.sy) || 1));
  }
  if (!text.startsWith('matrix(') || !text.endsWith(')')) return 0;
  const values = text.slice(7, -1).split(',').map(Number);
  if (values.length !== 6 || !values.every(Number.isFinite) || values[1] || values[2] || !values[0] || !values[3]) return 0;
  return Math.sign(values[horizontal ? 0 : 3]);
}

function mirrored(node: HtmlElement, read: LayerReading, horizontal: boolean): number {
  let direction = 1;
  for (let parent = node.parent; parent; parent = parent.parent) {
    direction *= signOf(read(parent), horizontal);
    if (!direction) return 1;
  }
  return direction;
}

const positionOf = ({ inline, computed }: LayerStyle) => inline.position || computed.position || 'static';
const anchors = ['perspective', 'filter', 'transform', 'backdrop-filter', 'rotate', 'scale', 'translate', 'will-change'];
const contains = (style: LayerStyle) => positionOf(style) !== 'static' || anchors.some((key) => declared(style.inline[key] ?? style.computed[key]));

export interface LayerStep {
  offsets: Map<HtmlElement, StylePatch>;
  flow: HtmlElement[];
}

/** Separate changes of position and changes of order before writing either one. */
export function layerStep(nodes: readonly HtmlElement[], dx: number, dy: number, inspect: LayerReading = (node) => ({ inline: inlineOf(node), computed: {} })): LayerStep {
  const picked = new Set(nodes.map(layerOf));
  const read = new Map<HtmlElement, LayerStyle>();
  function style(node: HtmlElement): LayerStyle {
    if (!read.has(node)) read.set(node, inspect(node));
    return read.get(node)!;
  }
  const floats = (node: HtmlElement) => ['absolute', 'fixed'].includes(positionOf(style(node)));
  const shifts = (parent: HtmlElement) => floats(parent) || (parent.parent && elementChildren(parent.parent).some((child) => !picked.has(child) && !floats(child)));
  const follows = (node: HtmlElement) => {
    for (let layer = node; layer.parent;) {
      const own = style(layer);
      if (positionOf(own) === 'fixed') break;
      const edges = sides[dx ? 0 : 1];
      const anchored = floats(layer) && (declared(own.inline.inset) || edges.some((key) => declared(own.inline[key]) || own.pinned?.includes(key)));
      layer = layer.parent;
      if (anchored) {
        while (layer.parent && !contains(style(layer))) layer = layer.parent;
        if (!contains(style(layer))) break;
      }
      if (picked.has(layer) && shifts(layer)) return true;
    }
    return false;
  };
  const offsets = new Map<HtmlElement, StylePatch>();
  const flow: HtmlElement[] = [];
  for (const node of picked) {
    if (follows(node)) continue;
    if (floats(node)) {
      const patch = arrowOffsets(style(node), dx && dx * mirrored(node, style, true), dy && dy * mirrored(node, style, false));
      if (patch) offsets.set(node, patch);
    } else if (node.tag !== 'td' && node.tag !== 'th') {
      flow.push(node);
    }
  }
  return { offsets, flow };
}

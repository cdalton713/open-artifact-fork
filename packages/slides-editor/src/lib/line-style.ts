/** How a connector is stroked, as the panel offers it. */
import type { ConnectorNode } from '@openartifactsai/slides-core';

export type LineStyle = 'solid' | 'dashed' | 'dotted';

/** The style of a line. One with a dash pattern of its own is dashed, unless it says dotted. */
export function lineStyle({ dash, style }: ConnectorNode): LineStyle {
  const named = style['border-style'];
  if (named === 'dashed' || named === 'dotted') return named;
  return dash?.length ? 'dashed' : 'solid';
}

/** The style every line has; null when they differ, two dash patterns included. */
export function sharedLineStyle(nodes: readonly ConnectorNode[]): LineStyle | null {
  const looks = new Set(nodes.map((node) => `${lineStyle(node)} ${node.dash?.join(' ') ?? ''}`));
  return looks.size === 1 ? lineStyle(nodes[0]!) : null;
}

/** The line stroked as asked. A dash pattern of its own goes. */
export function withLineStyle(node: ConnectorNode, style: LineStyle): ConnectorNode {
  const { dash: _dash, ...rest } = node;
  const { 'border-style': _style, ...look } = node.style;
  return { ...rest, style: style === 'solid' ? look : { ...look, 'border-style': style } };
}

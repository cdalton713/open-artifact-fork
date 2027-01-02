import type { BoxNode, SlideNode } from '../model.ts';

/** `data-diagram`: how the steps of a diagram are laid out. */
export const DIAGRAM_KINDS = ['list', 'row', 'steps', 'grid', 'cycle', 'hub', 'tree', 'pyramid', 'venn'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

export function isDiagramKind(raw: unknown): raw is DiagramKind {
  return typeof raw === 'string' && (DIAGRAM_KINDS as readonly string[]).includes(raw);
}

export function isDiagramNode(node: SlideNode | undefined): node is BoxNode & { diagram: DiagramKind } {
  return node?.kind === 'box' && node.group === true && node.diagram !== undefined;
}

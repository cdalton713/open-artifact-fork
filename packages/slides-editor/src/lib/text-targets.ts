/** Which texts a text command or control acts on, for what is selected on a slide. */

import { isGenerated, isTextual, nodeAt, pathKey, textSubject, type BoxNode, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';

export interface TextTargets {
  paths: NodePath[];
  /** The texts are those inside the selected containers. */
  inBoxes: boolean;
}

/** Whether a node is text itself: a paragraph, a list, a text box, or a shape with words in it. */
const isText = (node: SlideNode): boolean => isTextual(textSubject(node));

/** The texts under `box`: neither what is drawn for it nor what a linked artifact's card says. */
function textsUnder(box: BoxNode, path: NodePath): NodePath[] {
  if (box.artifact) return [];
  return box.children.flatMap((child, index) => {
    if (isGenerated(child)) return [];
    const at = [...path, index];
    if (child.kind === 'box') return textsUnder(child, at);
    return isText(child) ? [at] : [];
  });
}

/** The texts of `selection`: every text inside it when it is containers alone, else the texts and tables among it. */
export function textTargets(slide: Slide, selection: readonly NodePath[]): TextTargets {
  const picked = selection.flatMap((path) => {
    const node = nodeAt(slide, path);
    return node ? [{ path, node }] : [];
  });
  if (!picked.length || !picked.every(({ node }) => node.kind === 'box')) {
    return { paths: picked.filter(({ node }) => isText(node) || node.kind === 'table').map(({ path }) => path), inBoxes: false };
  }
  const found = new Map<string, NodePath>();
  for (const { path, node } of picked) {
    if (node.kind !== 'box' || isGenerated(node)) continue;
    for (const text of textsUnder(node, path)) found.set(pathKey(text), text);
  }
  return { paths: [...found.values()], inBoxes: true };
}

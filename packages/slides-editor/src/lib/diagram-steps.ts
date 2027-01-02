/** The diagram a selected element is in, and what its steps let a person do. */

import {
  editDiagram, isDiagramNode, lastStep, nodeAt, nodeText, removeNodes, slideElementIds, stepOfChild, updateNodeAt,
  type BoxNode, type DiagramEdit, type DiagramSetting, type EditedDiagram, type NodePath, type Rect, type Slide, type StepPlace,
} from '@openartifactsai/slides-core';
import { linesLeftOver } from './connections.ts';
import { pageColors } from './ink-colors.ts';

export interface DiagramSpot {
  path: NodePath;
  diagram: BoxNode;
  /** The step the element belongs to; null for the diagram itself and for what is in no step. */
  step: StepPlace | null;
}

/** The diagram the element at `path` is, or is in. */
export function diagramAt(slide: Slide, path: NodePath): DiagramSpot | null {
  for (let depth = path.length; depth > 0; depth--) {
    const at = path.slice(0, depth);
    const diagram = nodeAt(slide, at);
    if (isDiagramNode(diagram)) return { path: at, diagram, step: depth < path.length ? stepOfChild(diagram, path[depth]!) : null };
  }
  return null;
}

export type DrawnAt = (path: NodePath) => Rect | null;

/** What an edit of the diagram has to know of `slide`. */
export function diagramSetting(slide: Slide, { path, diagram }: DiagramSpot, look: Pick<DiagramSetting, 'accent' | 'starter' | 'roomLeft'>, drawn?: DrawnAt): DiagramSetting {
  return {
    ...look,
    taken: slideElementIds(updateNodeAt(slide, path, () => ({ ...diagram, children: [] }))),
    background: pageColors(slide)[0]!,
    ...(drawn
      ? {
          drawn: {
            get room() {
              return drawn(path);
            },
            boxOf: (child) => drawn([...path, diagram.children.indexOf(child)]),
          },
        }
      : {}),
  };
}

export interface StepChoices {
  /** Whether `edit` can be done. */
  can: (edit: DiagramEdit) => boolean;
  /** Whether steps can come and go in the drawing as it is; else a type has to be picked first. */
  grows: boolean;
  /** The step an added one goes after when none is chosen. */
  last: StepPlace;
}

export function stepChoices(diagram: BoxNode, setting: DiagramSetting): StepChoices {
  const known = new Map<string, boolean>();
  const can = (edit: DiagramEdit): boolean => {
    const key = JSON.stringify(edit);
    const answer = known.get(key) ?? editDiagram(diagram, edit, setting) !== null;
    known.set(key, answer);
    return answer;
  };
  const last = lastStep(diagram);
  return { can, grows: can({ do: 'add', step: last }), last };
}

/** The step that goes when the element at `path` is deleted on its own: the one whose words it says. Null when only the element goes. */
export function stepSaidAt(slide: Slide, path: NodePath): DiagramSpot | null {
  const node = nodeAt(slide, path);
  const spot = node && diagramAt(slide, path);
  return node && spot?.step && path.length === spot.path.length + 1 && nodeText(node).trim() ? spot : null;
}

/**
 * The slide without the step of `spot`, whose words the element at `path` says: the others close up, and the lines that
 * led to it from outside go too. Null when the diagram is not one to edit by its steps, or this is its last one.
 */
export function withoutStepAt(slide: Slide, path: NodePath, { step, ...spot }: DiagramSpot, setting: DiagramSetting, drawn?: DrawnAt): (EditedDiagram & { slide: Slide }) | null {
  const edited = step && editDiagram(spot.diagram, { do: 'remove', step }, setting);
  if (!edited || !stepChoices(spot.diagram, setting).grows) return null;
  const lines = linesLeftOver(slide, [path], drawn).filter((line) => line.length === 1);
  return { ...edited, slide: removeNodes(updateNodeAt(slide, spot.path, () => edited.diagram), lines) };
}

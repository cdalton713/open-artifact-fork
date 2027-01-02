/** Changes the steps and the type of the diagram on stage, one undo step each, and says what became of them. */

import { announce } from '@openartifactsai/editor-kit';
import {
  editDiagram, isAncestorPath, isLocked, readSteps, samePath, updateNodeAt,
  type BoxNode, type DiagramEdit, type DiagramKind, type EditedDiagram, type NodePath, type Slide, type StepPlace,
} from '@openartifactsai/slides-core';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { diagramAt } from '../lib/diagram-steps.ts';
import { lockedReason, LOCKED_REFUSAL } from '../lib/locks.ts';
import { useDiagramFocus } from '../state/diagram-focus.ts';
import { useView } from '../state/view.ts';
import { changeCurrent, deckAccent, editableEntry, refuse } from './commands.ts';
import { useComments } from './comments.ts';
import { outgrows } from './deck-room.ts';
import { STEP_STARTER, withMeasuredSetting } from './diagram-setting.ts';

export const DIAGRAM_KIND_NAMES: Record<DiagramKind, string> = {
  list: uiText('List'),
  row: uiText('Row'),
  steps: uiText('Process'),
  grid: uiText('Grid'),
  cycle: uiText('Cycle'),
  hub: uiText('Hub'),
  tree: uiText('Tree'),
  pyramid: uiText('Pyramid'),
  venn: uiText('Venn'),
};

export const STEP_EDIT_NAMES: Record<DiagramEdit['do'], string> = {
  add: uiText('Add step'),
  'add-under': uiText('Add substep'),
  earlier: uiText('Move earlier'),
  later: uiText('Move later'),
  indent: uiText('Indent'),
  outdent: uiText('Outdent'),
  remove: uiText('Remove step'),
  say: uiText('Edit steps'),
  'draw as': uiText('Diagram type'),
};

/** What is read out: where the step is among the steps now. */
function outcome(edit: DiagramEdit, { diagram, step }: EditedDiagram): string | null {
  if (edit.do === 'say' || edit.do === 'draw as') return null;
  if (edit.do === 'remove') return uiText('Step removed');
  const number = readSteps(diagram).findIndex(({ place }) => samePath(place, step)) + 1;
  return edit.do === 'add' || edit.do === 'add-under' ? uiFormat`Step ${number} added` : uiFormat`Now step ${number}`;
}

/**
 * With a part of the diagram at `path` selected, selects the part of `diagram`, now in its place, that says `step`: the
 * step the selected part was of, when null.
 */
function selectStep(before: Slide, path: NodePath, step: StepPlace | null, diagram: BoxNode): void {
  const { selection, select } = useView.getState();
  const [part] = selection;
  if (selection.length !== 1 || !part || !isAncestorPath(path, part)) return;
  const place = step ?? diagramAt(before, part)?.step;
  const index = place && readSteps(diagram, STEP_STARTER).find((one) => samePath(one.place, place))?.index;
  select([typeof index === 'number' ? [...path, index] : path]);
}

/**
 * Makes `edit` to the diagram the element at `path` is, or is in; with a part of it selected, the part of the edited step
 * is selected next. Returns where that step is now; null when nothing changed.
 */
export function changeDiagram(path: NodePath, edit: DiagramEdit): StepPlace | null {
  const slide = editableEntry(useView.getState().current)?.slide;
  const spot = slide && diagramAt(slide, path);
  if (!slide || !spot) return null;
  if (isLocked(slide, spot.path)) {
    refuse(lockedReason(slide, [spot.path]));
    return null;
  }
  const edited = withMeasuredSetting(slide, spot, deckAccent(), (setting) => editDiagram(spot.diagram, edit, setting));
  if (!edited) return null;
  if (edited.touchesLocked) {
    refuse(LOCKED_REFUSAL);
    return null;
  }
  const next = updateNodeAt(slide, spot.path, () => edited.diagram);
  if (outgrows(slide, next) || !changeCurrent(STEP_EDIT_NAMES[edit.do], () => next)) return null;
  if (edit.do !== 'say') selectStep(slide, spot.path, edit.do === 'draw as' ? null : edited.step, edited.diagram);
  const said = outcome(edit, edited);
  if (said) announce(said);
  return edited.step;
}

/** Shows the steps in the Properties panel, over the comments if they are there, and types in the first from here on. */
export function openDiagramSteps(): void {
  useComments.getState().setListOpen(false);
  useView.getState().toggle('showProperties', true);
  useDiagramFocus.setState({ stepsAsked: true });
}

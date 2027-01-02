/**
 * Editing commands: every change the editor makes to the deck goes through
 * here as one undoable step. Slide commands work on the deck index (order,
 * sections, cover) and slide files; element commands work on the current
 * slide's selection.
 *
 * Selection rules (the stage and the keyboard share them):
 * - a click selects the innermost element under the pointer;
 * - an unpainted layout box (no fill, border or shadow) is not selected by a
 *   click, only by walking up from a child (Shift+Enter);
 * - a manual group (`data-group`) is selected as a whole until it is
 *   entered (Enter, or a double click), like a single element.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { alignObjects, canAlign, distributeObjects, type AlignEdge } from '../lib/align.ts';
import { linesLeftOver, reconcileConnections } from '../lib/connections.ts';
import { stepSaidAt, withoutStepAt } from '../lib/diagram-steps.ts';
import { followBackground } from '../lib/card-face.ts';
import type { ResizeMember } from '../lib/multi-resize.ts';
import { maybeSession } from './session.ts';
import { withMeasuredSetting } from './diagram-setting.ts';
import { copiedSlideHash } from './location.ts';
import { drawnBox, drawnPlaces, laidOutBox, stageRoot, stageSlide } from './stage-measure.ts';
import {
  addSectionAtGap,
  acceptsLabel,
  addSectionAtSlide,
  beforeGrouping,
  boxesAround,
  boxPaints,
  columnShares,
  canGroupInFlow,
  cloneSelection,
  comparePaths,
  DEFAULT_TEXT,
  deleteSection,
  describeSection,
  dropShift,
  duplicateNodes,
  duplicateSlide,
  flowGroupStyle,
  groupNodes,
  isAncestorPath,
  isLocked,
  isLooseGroup,
  isMeaningfulShell,
  isPinned,
  LIMITS,
  lockToggle,
  countSlideCells,
  insertTableColumn,
  insertTableRow,
  removeTableLines,
  reorderTableLines,
  repeatTableLines,
  tableLineCount,
  removeTableColumn,
  removeTableRow,
  setHeaderRow,
  tableColumns,
  moveIdsToIndex,
  moveLayer,
  moveMember,
  moveNode,
  moveSectionToGap,
  moveSectionsToGap,
  moveSlidesIntoNewSection,
  moveSlidesToSection,
  newSlideId,
  newTable,
  newTextBox,
  nodeAt,
  nodeText,
  operationSplitsMerge,
  pinNode,
  reconcileSections,
  deleteNodes,
  refitGroup,
  removeNodes,
  removeSlideFromSections,
  reorderNode,
  restsOffSlide,
  roomOf,
  round2,
  pathKey,
  samePath,
  sectionGroups,
  sectionedDeck,
  sectionsMap,
  sectionsOf,
  serializeNode,
  setHidden,
  setLocked,
  settleMoved,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  slideElementIds,
  slideMoveDestination,
  spreadGroup,
  takenOutOf,
  ungroupNode,
  unmergeTableCell,
  updateNodeAt,
  walkNodes,
  insertNodes,
  type BoxNode,
  type DeckFace,
  type DeckIndex,
  type FlowParent,
  type IconName,
  type LayoutId,
  type NodePath,
  type Rect,
  type Room,
  type SectionedDeck,
  type ShapeKind,
  type Slide,
  type SlideNode,
  type TableNode,
  type StylePatch,
  type ZMove,
} from '@openartifactsai/slides-core';
import { announce } from '@openartifactsai/editor-kit';
import { deletedObjectsWords, enterHint, objectName, selectedObjectsWords, type ObjectPlace } from '../lib/object-names.ts';
import { escapeFirstWords, sparedSlidesWords } from '../lib/history-words.ts';
import { isComposingKey, toast } from '@openartifactsai/ui';
import { targetTable, type TableTarget } from '../lib/table-target.ts';
import { cellWithSameWords, clampCell, reachesStep, type TableChange } from '../lib/cell-reentry.ts';
import { cellAfterLineChange, lineMoves, lineWords, picksPart, tableStamp, type LineAxis } from '../lib/table-lines.ts';
import { newTablePlace } from '../lib/new-table.ts';
import { takenAreas } from '../lib/free-spot.ts';
import { newObjectColor, newTextColor, pageInk } from '../lib/ink-colors.ts';
import { locateNode } from './typing.ts';
import { pushedPlace } from '../lib/pin-order.ts';
import { deckFullWords, tableTooLargeWords } from '../lib/paste-room.ts';
import { linkToCopies } from '../lib/relink.ts';
import { measurePath } from '../components/stage/geometry.ts';
import { nextLayout } from '../lib/next-layout.ts';
import { currentLook, ORIGINAL_LOOK, readThemeMemory } from './theme/restyle.ts';
import { layerAnnouncement, undoRedoKey } from '../lib/shortcut-keys.ts';
import { cellAtPlace, cellCountRefusal, cellPasteRefusal, gridPlace, noRoomForCells, pasteCells, tableChangeRefusal, type GridPlace, type PastedCells, type PasteRoom } from '../lib/cell-paste.ts';
import { LOCKED_REFUSAL, editablePart, lockAnnouncement, lockRefusal, lockToggleRefusal, refusalGate, selectAllRefusal, sweepTargets, type LockedAction } from '../lib/locks.ts';
import { applyAppearance, copyAppearance } from '../lib/copied-style.ts';
import { patchWholeStyle } from '../lib/whole-type.ts';
import { deckFaces, deckOrder, slideBeforeRun, slideText, useDeck, type HistoryStep, type SlideEntry } from '../state/deck.ts';
import { usePickedLines } from '../state/started.ts';
import { useView } from '../state/view.ts';
import { leaveSlideList } from './clipboard-region.ts';
import { deckTooFull, slideTooFull, tooManyEffects } from './deck-room.ts';
import { framesStored, withFramePictures } from './frame-pictures.ts';
import { freeRect } from './free-place.ts';
import { drawableHere, drawableSlide, openTextEdit } from './missing-font.ts';
import { slideFromLayout } from './new-slide.ts';
import { indexCarrying } from './paste-fonts.ts';

/* -------------------------------------------------------------------------- */
/* Guards and plumbing                                                         */
/* -------------------------------------------------------------------------- */

/** True when this viewer may change the deck now. */
export function canChange(): boolean {
  const deck = useDeck.getState();
  return deck.status === 'ready' && !deck.readOnly;
}

/** The entry of a slide that can be edited (not held read-only), or null. */
export function editableEntry(id: string | null): SlideEntry | null {
  if (!id || !canChange()) return null;
  const entry = useDeck.getState().slides[id];
  return entry && !entry.held && !entry.conflict ? entry : null;
}

/** The slide on stage, editable or not. */
export function currentSlide(): Slide | null {
  const id = useView.getState().current;
  return id ? (useDeck.getState().slides[id]?.slide ?? null) : null;
}

/** The deck order (index order resolved against the slide files). */
export function order(): string[] {
  return deckOrder(useDeck.getState());
}

/** The changed slide with what goes along with the change: connectors on moved objects, cards on a new background. */
export const settled = (before: Slide, after: Slide): Slide => followBackground(before, reconcileConnections(before, after));

/**
 * Changes one slide as one undo step. `fn` returns the new slide, or null /
 * the same slide for "no change". Returns true when something changed.
 * `faces` are the fonts pasted text brings.
 */
export function changeSlide(id: string, label: string, fn: (slide: Slide) => Slide | null, options: { coalesce?: string; into?: HistoryStep; faces?: readonly DeckFace[] } = {}): boolean {
  const entry = editableEntry(id);
  if (!entry) return false;
  const next = fn(entry.slide);
  if (!next || next === entry.slide) return false;
  const { faces, ...step } = options;
  const slides = { [id]: settled(entry.slide, next) };
  useDeck.getState().apply(label, { slides, ...(faces ? { index: indexCarrying(faces, slides) } : {}) }, { ...step, focus: id });
  return true;
}

/** Said when some of several slides could not take a change. */
export const SOME_SLIDES_HELD = uiText('Some slides weren\u2019t changed because their saved content needs fixing. Open one to see what to do.');

/**
 * Changes several slides as one undo step. Slides whose saved content needs
 * fixing are left as they are, and that is said.
 */
export function changeSlides(ids: readonly string[], label: string, fn: (slide: Slide) => Slide | null, options: { coalesce?: string } = {}): boolean {
  if (!canChange()) return false;
  const state = useDeck.getState();
  const changed: Record<string, Slide> = {};
  let held = 0;
  for (const id of ids) {
    const entry = state.slides[id];
    if (!entry) continue;
    if (entry.held || entry.conflict) {
      held += 1;
      continue;
    }
    const next = fn(entry.slide);
    if (next && next !== entry.slide) changed[id] = settled(entry.slide, next);
  }
  if (held > 0) toast.add({ title: SOME_SLIDES_HELD });
  if (Object.keys(changed).length === 0) return false;
  const focus = useView.getState().current ?? Object.keys(changed)[0]!;
  state.apply(label, { slides: changed }, { ...options, focus });
  return true;
}

/** Changes the slide on stage. */
export function changeCurrent(label: string, fn: (slide: Slide) => Slide | null, options: { coalesce?: string; faces?: readonly DeckFace[] } = {}): boolean {
  const id = useView.getState().current;
  return id ? changeSlide(id, label, fn, options) : false;
}

/** The index with a new order and section list. */
function withSections(index: DeckIndex, deck: SectionedDeck): DeckIndex {
  return { ...index, order: deck.order, sections: sectionsMap(reconcileSections(deck.sections, deck.order)) };
}

/** The sectioned slice of the current deck. */
function sectioned(): SectionedDeck {
  const state = useDeck.getState();
  return sectionedDeck(state.index, deckOrder(state));
}

/** Applies a section operation's result, if it applied. */
function applySections(label: string, next: SectionedDeck | undefined, slides?: Record<string, Slide | null>): boolean {
  if (!next || !canChange()) return false;
  const state = useDeck.getState();
  state.apply(label, { index: withSections(state.index, next), ...(slides ? { slides } : {}) });
  return true;
}

/* -------------------------------------------------------------------------- */
/* Slides                                                                      */
/* -------------------------------------------------------------------------- */

/** The slides a slide command acts on: the selection, else the current slide. */
export function targetSlides(): string[] {
  const view = useView.getState();
  const ids = view.slideSelection.length ? view.slideSelection : view.current ? [view.current] : [];
  const all = order();
  return all.filter((id) => ids.includes(id));
}

/** Adds a slide of `layout` after `after` (default: the current slide) and shows it. */
export function addSlide(layout: LayoutId | Slide = 'blank', after: string | null = useView.getState().current): string | null {
  if (!canChange()) return null;
  const state = useDeck.getState();
  const ids = deckOrder(state);
  if (ids.length >= LIMITS.slides) {
    toast.add({ title: deckFullWords(1, ids.length) });
    return null;
  }
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const id = newSlideId(taken);
  const slide = drawableSlide(typeof layout === 'string' ? slideFromLayout(layout, id, after) : duplicateSlide(layout, id));
  const at = after ? ids.indexOf(after) + 1 : ids.length;
  const nextOrder = [...ids.slice(0, at), id, ...ids.slice(at)];
  state.apply(uiText('Add slide'), { slides: { [id]: slide }, index: { ...state.index, order: nextOrder } }, { focus: id });
  useView.getState().showSlide(id);
  return id;
}

/** Adds a slide after the current one without asking for its layout. */
export function addNextSlide(): void {
  const { index, slides } = useDeck.getState();
  const inLook = currentLook(readThemeMemory(index)) !== ORIGINAL_LOOK;
  addSlide(nextLayout(Object.values(slides).map((entry) => entry.slide), currentSlide(), inLook));
}

/** Duplicates slides; the copies follow the last of them. */
export function duplicateSlides(ids: readonly string[] = targetSlides()): string[] {
  if (!canChange() || ids.length === 0) return [];
  const state = useDeck.getState();
  const all = deckOrder(state);
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const made = new Map<string, string>();
  const copied: Slide[] = [];
  for (const id of ids) {
    const source = state.slides[id];
    if (!source || source.held) continue;
    const copyId = newSlideId(taken);
    taken.add(copyId);
    made.set(id, copyId);
    copied.push(duplicateSlide(source.slide, copyId));
  }
  if (copied.length === 0 || deckTooFull(copied)) return [];
  const copies = [...made.values()];
  const slides = Object.fromEntries(linkToCopies(copied, made).map((slide) => [slide.id, slide]));
  const last = Math.max(...ids.map((id) => all.indexOf(id)));
  const nextOrder = [...all.slice(0, last + 1), ...copies, ...all.slice(last + 1)];
  state.apply(copies.length === 1 ? uiText('Duplicate slide') : uiFormat`Duplicate ${copies.length} slides`, { slides, index: { ...state.index, order: nextOrder } });
  useView.getState().showSlide(copies[0]!);
  if (copies.length > 1) useView.getState().selectSlides(copies);
  return copies;
}

/** Inserts slides (already compiled) after `after`: all of them, or none when the deck has no room. `faces` are the fonts they bring. */
export function insertSlides(slides: readonly Slide[], after: string | null, label: string, faces?: readonly DeckFace[]): string[] {
  if (!canChange() || slides.length === 0) return [];
  const state = useDeck.getState();
  const all = deckOrder(state);
  if (deckTooFull(slides)) return [];
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const renamed = new Map<string, string>();
  const ids = slides.map((slide) => {
    const id = taken.has(slide.id) ? newSlideId(taken) : slide.id;
    taken.add(id);
    if (id !== slide.id && !renamed.has(slide.id)) renamed.set(slide.id, id);
    return id;
  });
  const added = Object.fromEntries(linkToCopies(slides, renamed).map((slide, i) => [ids[i]!, { ...slide, id: ids[i]! }]));
  const at = after ? all.indexOf(after) + 1 : all.length;
  state.apply(label, { slides: added, index: { ...indexCarrying(faces, added), order: [...all.slice(0, at), ...ids, ...all.slice(at)] } });
  useView.getState().showSlide(ids[0]!);
  if (ids.length > 1) useView.getState().selectSlides(ids);
  return ids;
}

/** Deletes slides (the deck keeps at least one). */
export function deleteSlides(ids: readonly string[] = targetSlides()): void {
  if (!canChange() || ids.length === 0) return;
  const state = useDeck.getState();
  const all = deckOrder(state);
  const doomed = ids.filter((id) => state.slides[id]);
  if (doomed.length >= all.length) {
    toast.add({ title: uiText('A deck keeps at least one slide') });
    return;
  }
  let sections = sectionsOf(state.index);
  let remaining = all;
  for (const id of doomed) {
    sections = removeSlideFromSections(sections, remaining, id);
    remaining = remaining.filter((x) => x !== id);
  }
  const slides: Record<string, null> = {};
  for (const id of doomed) slides[id] = null;
  const index: DeckIndex = { ...state.index, order: remaining, sections: sectionsMap(reconcileSections(sections, remaining)) };
  if (index.cover && doomed.includes(index.cover)) delete index.cover;
  const view = useView.getState();
  const firstAt = Math.min(...doomed.map((id) => all.indexOf(id)));
  state.apply(doomed.length === 1 ? uiText('Delete slide') : uiFormat`Delete ${doomed.length} slides`, { slides, index });
  if (view.current && doomed.includes(view.current)) view.showSlide(remaining[Math.min(firstAt, remaining.length - 1)] ?? null);
  else view.selectSlides(view.current ? [view.current] : []);
  if (doomed.length > 1) toast.add({ title: uiFormat`${doomed.length} slides deleted` });
  else announce(uiText('Slide deleted'));
}

/** Skips (hides) or shows slides when presenting and exporting. */
export function setSlidesHidden(ids: readonly string[], hidden: boolean): void {
  if (!canChange()) return;
  const state = useDeck.getState();
  const slides: Record<string, Slide> = {};
  for (const id of ids) {
    const entry = editableEntry(id);
    if (entry && entry.slide.hidden !== hidden) slides[id] = setHidden(entry.slide, hidden);
  }
  const count = Object.keys(slides).length;
  if (count === 0) return;
  state.apply(hidden ? (count === 1 ? uiText('Skip slide') : uiFormat`Skip ${count} slides`) : count === 1 ? uiText('Unskip slide') : uiFormat`Unskip ${count} slides`, { slides });
}

/** Makes a slide the deck's cover thumbnail. */
export function setCoverSlide(id: string): void {
  if (!canChange()) return;
  const state = useDeck.getState();
  if (state.index.cover === id) return;
  state.apply(uiText('Set cover slide'), { index: { ...state.index, cover: id } });
  toast.add({ title: uiText('Cover thumbnail set') });
}

/** Reads out where a slide is now, if it moved. */
function sayPlace(id: string, before: readonly string[]): void {
  const now = order();
  const at = now.indexOf(id);
  if (at !== before.indexOf(id)) announce(uiFormat`Slide ${at + 1} of ${now.length}`);
}

/** Moves slides to outline gap `gap` (a slide index in the full order, before the move). */
export function moveSlidesToGap(ids: readonly string[], gap: number): void {
  if (!canChange() || ids.length === 0) return;
  const deck = sectioned();
  const moving = deck.order.filter((id) => ids.includes(id));
  const destination = slideMoveDestination(deck, moving, gap);
  let next = moveSlidesToSection(deck, moving, destination.sectionKey, destination.index);
  if (!next) next = { ...deck, order: moveIdsToIndex(deck.order, moving, gap) };
  if (next.order.join() === deck.order.join() && next.sections === deck.sections) return;
  if (!applySections(moving.length === 1 ? uiText('Move slide') : uiFormat`Move ${moving.length} slides`, next)) return;
  if (moving.length > 1) announce(uiFormat`${moving.length} slides moved`);
  else sayPlace(moving[0]!, deck.order);
}

/** Moves slides into an existing section (null: the opening run) at `index` within it. */
export function moveSlidesIntoSection(ids: readonly string[], sectionKey: string | null, index: number): void {
  const deck = sectioned();
  const moving = deck.order.filter((id) => ids.includes(id));
  if (applySections(ids.length === 1 ? uiText('Move slide') : uiFormat`Move ${ids.length} slides`, moveSlidesToSection(deck, moving, sectionKey, index)) && moving.length === 1) sayPlace(moving[0]!, deck.order);
}

/** Moves the selected slides one place up (-1) or down (+1). */
export function nudgeSlides(delta: -1 | 1, ids: readonly string[] = targetSlides()): void {
  if (ids.length === 0) return;
  const all = order();
  const positions = ids.map((id) => all.indexOf(id)).sort((a, b) => a - b);
  const first = positions[0]!;
  const last = positions[positions.length - 1]!;
  if (delta < 0 && first === 0) return;
  if (delta > 0 && last === all.length - 1) return;
  moveSlidesToGap(ids, delta < 0 ? first - 1 : last + 2);
}

/** Moves the selected slides to the beginning or end of the deck. */
export function moveSlidesToEdge(edge: 'start' | 'end', ids: readonly string[] = targetSlides()): void {
  if (ids.length === 0) return;
  const all = order();
  const positions = ids.map((id) => all.indexOf(id)).sort((a, b) => a - b);
  if (edge === 'start' && positions[0] === 0 && positions[positions.length - 1] === ids.length - 1) return;
  if (edge === 'end' && positions[0] === all.length - ids.length && positions[positions.length - 1] === all.length - 1) return;
  moveSlidesToGap(ids, edge === 'start' ? 0 : all.length);
}

/** Moves slides into a new section of their own. */
export function slidesToNewSection(ids: readonly string[] = targetSlides()): void {
  const deck = sectioned();
  const moving = deck.order.filter((id) => ids.includes(id));
  if (moving.length === 0) return;
  const gap = deck.order.indexOf(moving[0]!);
  const next = moveSlidesIntoNewSection(deck, moving, gap);
  if (!next || !applySections(uiText('Move to a new section'), next)) {
    toast.add({ title: uiFormat`A deck holds at most ${LIMITS.sections} sections` });
    return;
  }
  const number = sectionGroups(next.sections, next.order).findIndex((part) => part.ids.includes(moving[0]!)) + 1;
  const message = uiFormat`Moved ${moving.length === 1 ? uiText('one slide') : uiFormat`${moving.length} slides`} to Section ${number}`;
  toast.add({ title: message });
  announce(message);
}

/** Starts a section at a slide. */
export function startSectionAt(slideId: string): void {
  if (!applySections(uiText('Add section'), addSectionAtSlide(sectioned(), slideId))) toast.add({ title: uiText('A section already starts here') });
}

/** Adds an empty section at an outline gap. */
export function addSectionAt(gap: number): void {
  if (!applySections(uiText('Add section'), addSectionAtGap(sectioned(), gap))) toast.add({ title: uiFormat`A deck holds at most ${LIMITS.sections} sections` });
}

/** Deletes a section (its slides stay where they are). */
export function removeSection(key: string): void {
  applySections(uiText('Delete section'), deleteSection(sectioned(), key));
}

/** Writes a section's one-sentence description. */
export function setSectionDescription(key: string, text: string): void {
  applySections(uiText('Describe section'), describeSection(sectioned(), key, text));
}

/**
 * Describes the opening run (the slides before the first section): it
 * becomes a section starting at its first slide, with that description.
 */
export function describeOpeningRun(firstSlideId: string, text: string): void {
  if (!text) return;
  applySections(uiText('Describe section'), addSectionAtSlide(sectioned(), firstSlideId, text));
}

/** Moves a section and its slides to an outline gap (a gap between rows). */
export function moveSection(key: string, gap: number): void {
  applySections(uiText('Move section'), moveSectionToGap(sectioned(), key, gap));
}

/** Moves several sections, in their order, to an outline gap. */
export function moveSections(keys: readonly string[], gap: number): void {
  applySections(keys.length > 1 ? uiText('Move sections') : uiText('Move section'), moveSectionsToGap(sectioned(), keys, gap));
}

/** Shows the slide `delta` places away from the current one. */
export function stepSlide(delta: number): void {
  const all = order();
  const view = useView.getState();
  const at = view.current ? all.indexOf(view.current) : -1;
  const next = all[Math.max(0, Math.min(all.length - 1, at + delta))];
  if (next && next !== view.current) view.showSlide(next);
}

/** Copies a slide's link. */
export function copySlideLink(id: string = useView.getState().current ?? ''): void {
  if (id) maybeSession()?.shell?.copySlideLink(copiedSlideHash(id));
}

/* -------------------------------------------------------------------------- */
/* Selection rules                                                             */
/* -------------------------------------------------------------------------- */

/** True when a box only lays out its children (no paint, not a card for another artifact): clicks pass through it. */
export function isLayoutOnly(node: SlideNode): boolean {
  return node.kind === 'box' && !node.group && !node.artifact && !boxPaints(node.style);
}

/**
 * The element a click on `hit` selects, given the current selection: the
 * outermost manual group or artifact card above it (unless the selection is
 * already inside that one), else the innermost selectable element at or above it.
 */
export function selectableFor(slide: Slide, hit: NodePath, selection: readonly NodePath[]): NodePath | null {
  // Outermost group or card that is not entered.
  for (let depth = 1; depth <= hit.length; depth++) {
    const prefix = hit.slice(0, depth);
    const node = nodeAt(slide, prefix);
    if (node?.kind === 'box' && (node.group || node.artifact) && depth < hit.length) {
      const entered = selection.some((p) => isAncestorPath(prefix, p) || (samePath(prefix, p) && false));
      if (!entered) return prefix;
    }
  }
  for (let depth = hit.length; depth >= 1; depth--) {
    const prefix = hit.slice(0, depth);
    const node = nodeAt(slide, prefix);
    if (node && !isLayoutOnly(node)) return prefix;
  }
  return null;
}

/** True when the stage shows what lies beside the slide: where the slide is edited with room around it. */
export function stageSpills(slideId: string): boolean {
  return !useView.getState().compact && editableEntry(slideId) !== null;
}

/** Every selectable element of a slide in paint order (for Tab and Select all). */
export function selectableElements(slide: Slide, within: NodePath = []): NodePath[] {
  const out: NodePath[] = [];
  walkNodes(slide, (node, path) => {
    if (within.length && !isAncestorPath(within, path)) return;
    if (node.kind === 'box' && node.group) {
      if (path.length > within.length) {
        out.push(path);
        return false;
      }
      return;
    }
    if (!isLayoutOnly(node)) out.push(path);
  });
  return out;
}

/** What Select all considers: every element of the current slide, or of the entered group. */
function selectAllCandidates(slide: Slide): NodePath[] {
  const first = useView.getState().selection[0];
  const scope = first && first.length > 1 ? first.slice(0, -1) : [];
  const parent = scope.length ? nodeAt(slide, scope) : undefined;
  const within = parent?.kind === 'box' && parent.group ? scope : [];
  return selectableElements(slide, within).filter((p) => p.length === within.length + 1 || within.length === 0);
}

/** Why Select all has nothing to take (every candidate is locked), or null. */
export function selectAllBlocked(): string | null {
  const slide = currentSlide();
  if (!slide) return null;
  const candidates = selectAllCandidates(slide);
  if (!candidates.length) return uiText('Nothing on this slide can be selected');
  return selectAllRefusal(slide, candidates, editableEntry(useView.getState().current) !== null);
}

/** Selects every element of the current slide (inside the entered group, if any); while editing, not the locked ones. */
export function selectAll(): void {
  const slide = currentSlide();
  if (!slide) return;
  const view = useView.getState();
  const editable = editableEntry(view.current) !== null;
  const candidates = selectAllCandidates(slide);
  const refusal = selectAllRefusal(slide, candidates, editable);
  if (refusal) {
    refuse(refusal);
    return;
  }
  const picked = sweepTargets(slide, candidates, editable);
  view.select(picked);
  if (picked.length) announce(picked.length === 1 ? uiText('One object selected') : uiFormat`${picked.length} objects selected`);
}

/** Tab / Shift+Tab: the next or previous element. */
export function cycleSelection(delta: 1 | -1): void {
  const slide = currentSlide();
  if (!slide) return;
  const view = useView.getState();
  const spills = stageSpills(slide.id);
  const all = selectableElements(slide).filter((path) => spills || !restsOffSlide(slide.children[path[0]!]!));
  if (all.length === 0) return;
  const current = view.selection[view.selection.length - 1];
  const at = current ? all.findIndex((p) => samePath(p, current)) : -1;
  const next = all[(at + delta + all.length) % all.length]!;
  view.select([next]);
  announceObject(slide, next);
}

/** The objects at the level of `path`: the slide's, or those of the group it is in. */
function objectPlace(slide: Slide, path: NodePath): ObjectPlace | null {
  let group: NodePath = [];
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const parent = nodeAt(slide, path.slice(0, depth));
    if (parent?.kind === 'box' && parent.group) {
      group = path.slice(0, depth);
      break;
    }
  }
  const level = selectableElements(slide, group).filter((p) => p.length > group.length);
  const index = level.findIndex((p) => samePath(p, path));
  return index < 0 ? null : { index, count: level.length };
}

/** Says the name of the object at `path` (with how many are selected, when several are) and what Enter does with it. */
export function announceObject(slide: Slide, path: NodePath, selected = 1): void {
  const node = nodeAt(slide, path);
  if (!node) return;
  const name = selectedObjectsWords(selected, objectName(node, objectPlace(slide, path), isLocked(slide, path)));
  const hint = enterHint(node, { several: selected > 1, editable: editableEntry(useView.getState().current) !== null });
  announce(hint ? `${name}. ${hint}` : name);
}

/** Enter: of several selected objects, keeps the last one picked; else into a group (its first child) or into the text of a text element. */
export function enterSelection(): void {
  const slide = currentSlide();
  const view = useView.getState();
  const path = view.selection.at(-1);
  if (!slide || !path || !view.current) return;
  if (view.selection.length > 1) {
    view.select([path]);
    announceObject(slide, path);
    return;
  }
  const node = nodeAt(slide, path);
  if (!node) return;
  if (node.kind === 'box' && node.children.length) {
    view.select([[...path, 0]]);
    announceObject(slide, [...path, 0]);
    return;
  }
  if ((node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox' || acceptsLabel(node)) && editableEntry(view.current)) {
    openTextEdit({ slideId: view.current, path });
  } else if (node.kind === 'table' && editableEntry(view.current)) {
    openTextEdit({ slideId: view.current, path, cell: [0, 0] });
  }
}

/** Shift+Enter: the parent of the selection (or out of text editing). */
export function exitSelection(): void {
  const view = useView.getState();
  if (view.textEdit) {
    const path = view.textEdit.path;
    view.endTextEdit();
    view.select([path]);
    return;
  }
  const path = view.selection[0];
  if (!path) return;
  const parent = path.length > 1 ? path.slice(0, -1) : null;
  view.select(parent ? [parent] : []);
  const slide = currentSlide();
  if (slide && parent) announceObject(slide, parent);
}

/* -------------------------------------------------------------------------- */
/* Elements                                                                    */
/* -------------------------------------------------------------------------- */

/** The selected paths that still exist on the current slide, in document order. */
export function selectedPaths(): NodePath[] {
  const slide = currentSlide();
  if (!slide) return [];
  return useView
    .getState()
    .selection.filter((p) => nodeAt(slide, p) !== undefined)
    .slice()
    .sort(comparePaths);
}

/** Selected paths without descendants of other selected paths. */
function topmost(paths: readonly NodePath[]): NodePath[] {
  return paths.filter((p) => !paths.some((q) => isAncestorPath(q, p)));
}

const lockNotice = refusalGate(4000);

/** Says why a command was refused; a burst of refused tries shows one notice. */
export function refuse(reason: string): void {
  if (lockNotice()) toast.add({ title: reason });
}

/** Why the selection refuses `action` because of locks, or null when it goes ahead. */
export function selectionLockRefusal(action: LockedAction = 'edit'): string | null {
  const slide = currentSlide();
  return slide ? lockRefusal(slide, topmost(selectedPaths()), action) : null;
}

/**
 * `paths` cleared for `action`: null (after saying why) when locks refuse it;
 * for an edit, only the unlocked part of a mixed selection.
 */
function unlockedFor(paths: NodePath[], action: LockedAction = 'edit'): NodePath[] | null {
  const slide = currentSlide();
  if (!slide || paths.length === 0) return paths;
  const reason = lockRefusal(slide, paths, action);
  if (reason) {
    refuse(reason);
    return null;
  }
  return action === 'edit' ? editablePart(slide, paths) : paths;
}

/** ⇧⌘L: locks the selection, or unlocks it when all of it is locked. */
export function toggleSelectionLock(): void {
  const slide = currentSlide();
  const toggle = slide ? lockToggle(slide, selectedPaths()) : null;
  if (!slide || !toggle || toggle.kind === 'empty') return;
  if (toggle.kind === 'generated' || toggle.kind === 'picture') {
    refuse(lockToggleRefusal(toggle)!);
    return;
  }
  const lock = toggle.kind === 'lock';
  const changed = lock ? toggle.paths.filter((p) => !isLocked(slide, p)).length : toggle.paths.length;
  if (!changeCurrent(lock ? uiText('Lock') : uiText('Unlock'), (s) => setLocked(s, toggle.paths, lock))) return;
  if (lock && useView.getState().cropping) useView.getState().setCropping(null);
  announce(lockAnnouncement(lock, Math.max(changed, 1)));
}

/**
 * Deletes the selection, and the lines that led to it. A step of a diagram picked on its own goes as a step does: the
 * others close up.
 */
export function deleteSelection(): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  const slide = currentSlide();
  const [first] = paths ?? [];
  if (!slide || !paths || !first) return;
  const drawn = (path: NodePath): Rect | null => drawnBox(slide, path);
  const step = paths.length === 1 ? stepSaidAt(slide, first) : null;
  const closed = step && withMeasuredSetting(slide, step, deckAccent(), (setting) => withoutStepAt(slide, first, step, setting, drawn));
  if (closed?.touchesLocked) {
    refuse(LOCKED_REFUSAL);
    return;
  }
  // A cell of what was a table is emptied and stays.
  const leaving = paths.filter((path) => {
    const host = nodeAt(slide, path.slice(0, -1));
    return host?.kind !== 'box' || !host.wasTable;
  });
  const gone = closed ? paths : [...paths, ...linesLeftOver(slide, leaving, drawn)];
  if (changeCurrent(paths.length === 1 ? uiText('Delete') : uiFormat`Delete ${paths.length} elements`, () => closed?.slide ?? deleteNodes(slide, gone, drawn))) {
    useView.getState().select([]);
    announce(deletedObjectsWords(gone.length, nodeAt(slide, first)));
  }
}

/** ⌘D: duplicates the selection next to itself, or the picked rows or columns of a table. */
export function duplicateSelection(): void {
  const part = pickedLines();
  if (part) {
    if (unlockedFor([part.path])) duplicateTableLines(part.path, part.axis, part.lines);
    return;
  }
  const paths = unlockedFor(topmost(selectedPaths()), 'duplicate');
  if (!paths?.length) return;
  const parent = paths[0]!.slice(0, -1);
  const siblings = paths.filter((p) => samePath(p.slice(0, -1), parent));
  const { selection } = useView.getState();
  const from = currentSlide();
  const waiting = from && canChange() ? framesStored(from, siblings) : undefined;
  if (waiting) {
    void waiting.then(() => {
      if (currentSlide()?.id === from?.id && useView.getState().selection === selection) duplicateSelection();
    });
    return;
  }
  let copies: NodePath[] = [];
  if (
    changeCurrent(uiText('Duplicate'), (slide) => {
      if (slideTooFull(slide, siblings.flatMap((p) => nodeAt(slide, p) ?? []))) return null;
      const result = duplicateNodes(slide, siblings);
      copies = result.paths;
      return withFramePictures(result.slide, slide.id, copies);
    })
  ) {
    useView.getState().select(copies);
  }
}

/** Updates every selected node with `fn`. */
export function updateSelection(label: string, fn: (node: SlideNode, path: NodePath) => SlideNode, options: { coalesce?: string } = {}): boolean {
  return updateNodes(selectedPaths(), label, fn, options);
}

/** Updates the nodes at `paths` with `fn`, in one step. */
export function updateNodes(paths: readonly NodePath[], label: string, fn: (node: SlideNode, path: NodePath) => SlideNode, options: { coalesce?: string } = {}): boolean {
  if (paths.length === 0) return false;
  return changeCurrent(
    label,
    (slide) => {
      let next = slide;
      for (const path of paths) next = updateNodeAt(next, path, (node) => fn(node, path));
      return next;
    },
    options,
  );
}

/** Patches the style of the selection, or of the slide when nothing is selected. */
export function patchSelectionStyle(label: string, patch: StylePatch, options: { coalesce?: string; slide?: boolean } = {}): boolean {
  const paths = selectedPaths();
  return patchNodes(paths.length === 0 || options.slide ? [[]] : paths, label, patch, options);
}

/** Patches the style of the nodes at `paths`, in one step; the empty path is the slide. */
export function patchNodes(paths: readonly NodePath[], label: string, patch: StylePatch, options: { coalesce?: string } = {}): boolean {
  return changeCurrent(
    label,
    (slide) => {
      const start = slideBeforeRun(slide.id, label, options.coalesce);
      let next = slide;
      for (const path of paths) next = patchWholeStyle(next, path, patch, start);
      return next;
    },
    options,
  );
}

/** The size of what holds the element at `path`: as the deck says it, else as the stage draws it. */
function roomAt(slide: Slide, path: NodePath): Room | undefined {
  return roomOf(slide, path) ?? drawnBox(slide, path.slice(0, -1)) ?? undefined;
}

/** Arrow keys: moves pinned selected elements by (dx, dy) slide px. */
export function nudgeSelection(dx: number, dy: number): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  const slide = currentSlide();
  if (!slide || !paths?.length) return;
  const pinned = paths.filter((p) => {
    const node = nodeAt(slide, p);
    return node && isPinned(node);
  });
  if (pinned.length === 0) {
    // Flow elements step through their siblings instead.
    if (paths.length === 1) {
      const path = paths[0]!;
      const delta = dx + dy > 0 ? 1 : -1;
      const index = path[path.length - 1]! + delta;
      const parent = path.slice(0, -1);
      let moved: NodePath | null = null;
      changeCurrent(
        uiText('Move'),
        (s) => {
          const siblings = parent.length ? (nodeAt(s, parent) as Extract<SlideNode, { kind: 'box' }> | undefined)?.children : s.children;
          if (!siblings || index < 0 || index >= siblings.length) return null;
          const result = moveNode(s, path, parent, delta > 0 ? index + 1 : index);
          moved = result.path;
          return result.slide;
        },
        { coalesce: 'nudge' },
      );
      if (moved) useView.getState().select([moved]);
    }
    return;
  }
  changeCurrent(
    uiText('Move'),
    (s) => {
      let next = s;
      for (const path of pinned) {
        next = moveMember(next, path, dx, dy, (at) => drawnBox(s, at)) ?? moveLayer(next, path, dx, dy, laidOutBox(stageRoot(), path), roomAt(next, path));
      }
      return settleMoved(s, next, pinned, (path) => drawnBox(s, path));
    },
    { coalesce: 'nudge' },
  );
}

/** Whether `move` would change the order of the selection on the current slide. */
export function reorderWouldMove(move: ZMove): boolean {
  const slide = currentSlide();
  const paths = slide ? unlockedFor(topmost(selectedPaths())) : undefined;
  if (!slide || !paths?.length) return false;
  const ordered = move === 'front' || move === 'backward' ? paths : [...paths].reverse();
  let s = slide;
  for (const path of ordered) s = reorderNode(s, path, move).slide;
  return s !== slide && JSON.stringify(s.children) !== JSON.stringify(slide.children);
}

/** Z-order: `]` to front, `[` to back (and one step with the modifier); the outcome is read out. */
export function reorderSelection(move: ZMove): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!paths?.length) return;
  const ordered = move === 'front' || move === 'backward' ? paths : [...paths].reverse();
  let next: NodePath[] = [];
  const changed = changeCurrent(move === 'front' ? uiText('Bring to front') : move === 'back' ? uiText('Send to back') : move === 'forward' ? uiText('Bring forward') : uiText('Send backward'), (slide) => {
    let s = slide;
    next = [];
    for (const path of ordered) {
      const result = reorderNode(s, path, move);
      s = result.slide;
      next.push(result.path);
    }
    return s;
  });
  if (next.length) useView.getState().select(next);
  if (changed) announce(layerAnnouncement(move, paths.length));
}

/** The container of the siblings at `paths` and their places in it, when one of them is in its flow. */
function flowOf(slide: Slide, paths: readonly NodePath[]): { parent: FlowParent; indices: number[] } | null {
  if (paths.every((path) => isPinned(nodeAt(slide, path)!))) return null;
  const above = paths[0]!.slice(0, -1);
  const parent = above.length ? (nodeAt(slide, above) as BoxNode) : slide;
  return { parent, indices: paths.map((path) => path.at(-1)!).sort((a, b) => a - b) };
}

/** ⌘G: groups selected siblings into a manual group. */
export function groupSelection(): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!paths || paths.length < 2) return;
  const members = paths.reduce((n, p) => {
    const node = nodeAt(currentSlide()!, p);
    return n + (node && isLooseGroup(node) ? node.children.length : 1);
  }, 0);
  if (members > LIMITS.group) {
    toast.add({ title: uiFormat`A group holds at most ${LIMITS.group} elements` });
    return;
  }
  const parent = paths[0]!.slice(0, -1);
  if (!paths.every((p) => samePath(p.slice(0, -1), parent))) {
    toast.add({ title: uiText('Only elements side by side in one container can be grouped') });
    return;
  }
  const slide = currentSlide();
  const flow = slide && flowOf(slide, paths);
  if (flow && !canGroupInFlow(flow.parent, flow.indices)) {
    toast.add({ title: uiText('These can\u2019t be grouped where they sit yet. Select everything in the same row or column, or drag them out first.') });
    return;
  }
  const style = flow ? flowGroupStyle(flow.parent, flow.indices) : undefined;
  let path: NodePath | null = null;
  changeCurrent(uiText('Group'), (slide) => {
    const result = groupNodes(slide, paths, { group: true, style, measured: (at) => drawnBox(slide, at) });
    if (!result) return null;
    path = result.path;
    const taken = [...paths].sort(comparePaths);
    return refitGroup(result.slide, path, (at) => drawnBox(slide, beforeGrouping(taken, result.path, at)));
  });
  if (path) useView.getState().select([path]);
}

/** ⇧⌘G: ungroups the selected group(s). */
export function ungroupSelection(): void {
  const slide = currentSlide();
  const paths = (unlockedFor(topmost(selectedPaths()), 'ungroup') ?? [])
    .filter((p) => {
      const node = slide && nodeAt(slide, p);
      return node?.kind === 'box' && !isMeaningfulShell(node);
    })
    .sort((a, b) => comparePaths(b, a));
  if (!slide || paths.length === 0) return;
  let selected: NodePath[] = [];
  changeCurrent(uiText('Ungroup'), (s) => {
    let next = s;
    selected = [];
    for (const path of paths) {
      const measured = (at: NodePath) => drawnBox(s, at);
      const result = ungroupNode(spreadGroup(next, path, measured), path, measured);
      next = result.slide;
      selected.push(...result.paths);
    }
    return next;
  });
  useView.getState().select(selected);
}

export function copyStyle(): void {
  const slide = currentSlide();
  const paths = selectedPaths();
  if (!slide || paths.length !== 1) {
    toast.add({ title: uiText('Select one element to copy its style.') });
    return;
  }
  const node = nodeAt(slide, paths[0]!);
  if (!node) return;
  useView.getState().setStyleClipboard(copyAppearance(node));
  toast.add({ title: uiText('Style copied') });
}

export function pasteStyle(): void {
  const copied = useView.getState().styleClipboard;
  if (!copied) return;
  const paths = selectedPaths();
  const faces = new Set(deckFaces(useDeck.getState().index));
  let changed = 0;
  let refused = false;
  changeCurrent(uiText('Paste style'), (slide) => {
    let next = slide;
    for (const path of paths) {
      const node = nodeAt(next, path);
      if (!node || isLocked(next, path)) continue;
      const result = applyAppearance(node, copied, faces);
      if (result === node) continue;
      next = updateNodeAt(next, path, () => result);
      changed++;
    }
    refused = tooManyEffects(slide, next);
    return refused ? null : next;
  });
  if (refused) return;
  if (changed !== paths.length) toast.add({ title: changed ? uiText('Some elements kept their style.') : uiText('No styles changed.') });
}

/** Each alignment and its letter: pressed with Alt (⌥) on the stage or in the align popover. */
export const ALIGN_KEYS: Record<AlignEdge, string> = { left: 'A', center: 'H', right: 'D', top: 'W', middle: 'V', bottom: 'S' };

/** The alignment an Alt+letter key event asks for (no other modifier), if any. */
export function alignEdgeForKey(event: { key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): AlignEdge | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  // With Alt held a Mac types a symbol (⌥A is å): read the physical key.
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toUpperCase() : event.code.replace(/^Key/, '');
  return (Object.keys(ALIGN_KEYS) as AlignEdge[]).find((edge) => ALIGN_KEYS[edge] === letter);
}

/** Why the selection cannot be aligned, or undefined when it can. */
export function alignRefusal(): string | undefined {
  const slide = currentSlide();
  const paths = topmost(selectedPaths());
  if (!slide || !paths.length) return uiText('Select something first');
  return canAlign(slide, paths) ? undefined : uiText('Objects inside a row, column, grid, card or group can\u2019t be aligned. Drag them out first.');
}

/** What aligning to each edge is called, and what is said once it is done. */
export const ALIGN_WORDS: Record<AlignEdge, { name: string; said: string }> = {
  left: { name: uiText('Align left'), said: uiText('Aligned left') },
  center: { name: uiText('Align horizontal centers'), said: uiText('Aligned horizontal centers') },
  right: { name: uiText('Align right'), said: uiText('Aligned right') },
  top: { name: uiText('Align top'), said: uiText('Aligned top') },
  middle: { name: uiText('Align vertical centers'), said: uiText('Aligned vertical centers') },
  bottom: { name: uiText('Align bottom'), said: uiText('Aligned bottom') },
};

/** What spacing evenly along an axis is called, and what is said once it is done. */
export const DISTRIBUTE_WORDS = {
  x: { name: uiText('Distribute horizontally'), said: uiText('Distributed horizontally') },
  y: { name: uiText('Distribute vertically'), said: uiText('Distributed vertically') },
} as const;

/** Moves the selected unlocked objects as `place` says from where the stage draws them, and reads the outcome out. */
function placeSelection(label: string, said: string, place: (slide: Slide, members: ResizeMember[]) => Slide): void {
  const slide = currentSlide();
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!slide || !paths?.length) return;
  const refused = alignRefusal();
  if (refused) {
    toast.add({ title: refused });
    return;
  }
  const members = drawnPlaces(slide, paths);
  const done = changeCurrent(label, (s) => {
    const next = place(s, members);
    return next === s ? null : settleMoved(s, next, paths, (path) => drawnBox(s, path));
  });
  announce(done ? said : uiText('Nothing moved'));
}

/** Spaces three or more selected objects evenly along `axis`: the outermost two stay, the ones between get equal gaps. */
export function distributeSelection(axis: 'x' | 'y'): void {
  placeSelection(uiText('Distribute'), DISTRIBUTE_WORDS[axis].said, (slide, members) => distributeObjects(slide, members, axis));
}

/** Aligns one selected object to the slide, several to each other. */
export function alignSelection(edge: AlignEdge): void {
  placeSelection(uiText('Align'), ALIGN_WORDS[edge].said, (slide, members) => alignObjects(slide, members, edge));
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                      */
/* -------------------------------------------------------------------------- */

/** Why a row or column (or `count` of them) cannot be added to a table on the current slide, or null. */
export function tableAddRefusal(table: TableNode, what: 'row' | 'column', count = 1): string | null {
  const columns = tableLineCount(table, 'column');
  if (what === 'row' && table.rows.length + count > LIMITS.tableRows) return uiFormat`A table holds at most ${LIMITS.tableRows} rows`;
  if (what === 'column' && columns + count > LIMITS.tableColumns) return uiFormat`A table holds at most ${LIMITS.tableColumns} columns`;
  const slide = currentSlide();
  const added = what === 'row' ? Math.max(1, columns) : table.rows.length;
  if (slide && countSlideCells(slide) + added * count > LIMITS.slideCells) return uiFormat`A slide holds at most ${LIMITS.slideCells} table cells`;
  return null;
}

const deckCells = (): number => Object.values(useDeck.getState().slides).reduce((sum, entry) => sum + countSlideCells(entry.slide), 0);

const roomForCells = (): PasteRoom => ({
  deckCells: deckCells(),
  elements: LIMITS.elementsHard,
  fileOf: (of) => slideText(of, useDeck.getState().slides[of.id]),
});

/** Why `slide` or the deck has no room for a table of `added` cells, or null. */
export const cellRoomRefusal = (slide: Slide, added: number): string | null => cellCountRefusal(slide, added, deckCells(), noRoomForCells());

/**
 * Fills the cells of the table at `path` from the place `at` on with copied ones, or says why they can't be, which
 * leaves what is typed in one of its cells as it is. `done` runs once they are in, with the table before and after.
 */
export function pasteIntoCells(path: NodePath, at: GridPlace, pasted: PastedCells | 'over', done?: (before: TableNode, after: TableNode) => void): void {
  const slide = currentSlide();
  const table = slide ? nodeAt(slide, path) : undefined;
  if (!slide || table?.kind !== 'table') return;
  const fill = (source: TableNode): TableNode | undefined => (pasted === 'over' ? undefined : pasteCells(source, at, pasted, slide.style.color));
  const filled = fill(table);
  const refusal = pasted === 'over' || !filled ? tableTooLargeWords() : cellPasteRefusal(slide, path, pasted, filled, roomForCells());
  if (refusal) {
    toast.add({ title: refusal });
    return;
  }
  let before = table;
  let after = table;
  afterCellTyping(path, () => {
    changeCurrent(uiText('Paste cells'), (s) => updateNodeAt(s, path, (n) => {
      if (n.kind !== 'table') return n;
      const filled = fill(n) ?? n;
      before = n;
      after = serializeNode(filled) === serializeNode(n) ? n : filled;
      return after;
    }));
    announce(uiText('Cells pasted'));
    done?.(before, after);
  });
}

/** Fills cells from the one being typed in on, then types on in it. */
export function pasteFromCell(slide: string, path: NodePath, cell: readonly [number, number], pasted: PastedCells | 'over', done: (before: TableNode, after: TableNode) => void): void {
  const now = currentSlide();
  const table = now ? nodeAt(now, path) : undefined;
  if (table?.kind !== 'table') return;
  const place = gridPlace(table, cell);
  pasteIntoCells(path, place, pasted, (before, after) => {
    if (reenterCell(slide, path, cellAtPlace(after, place))) done(before, after);
  });
}

/** Why a row or column cannot be removed from a table, or null (the last one stays). */
export function tableRemoveRefusal(table: TableNode, what: 'row' | 'column'): string | null {
  if (what === 'row') return table.rows.length <= 1 ? uiText('A table keeps at least one row') : null;
  return tableLineCount(table, 'column') <= 1 ? uiText('A table keeps at least one column') : null;
}

/**
 * Adds or removes a row or column of the table at `path`. `at` is the row or
 * column it happens at (adding inserts before it; the end when omitted;
 * removing takes the last when omitted). With `opened`, the table the menu
 * offering the command was opened on, nothing happens if the table is no
 * longer that one. Says what happened, or why not. With `reenter` (a menu
 * opened from the keyboard on the cell being typed in), typing goes back to
 * that cell's text afterwards, caret at the end.
 */
export function editTable(path: NodePath, change: TableChange, at?: number, opened?: TableTarget, reenter = false): void {
  const run = (): void => {
    const before = tableAt(path);
    if (changeTable(path, change, at, opened) && reenter && opened?.cell && before) reenterAfterChange(opened, opened.cell, before, change, at);
  };
  // Typing in a cell of this table ends first, and the change waits until
  // the editor has saved, so its text stays in the cell it was typed in.
  const edit = useView.getState().textEdit;
  if (edit?.cell && samePath(edit.path, path)) {
    useView.getState().endTextEdit();
    setTimeout(run, 0);
  } else run();
}

/** A cell typing went back to after a row or column command, until it is typed in. */
interface CellReentry {
  slide: string;
  path: NodePath;
  /** The cell the menu was opened on. */
  from: readonly [number, number];
  /** Where its text went. */
  to: readonly [number, number];
  /** The cell being typed in now: `to`, or `from` after an undo. */
  cell: readonly [number, number];
  /** The key that chose the command may still be held down: its repeats are dropped. */
  held: boolean;
  /** The editor typing went back to has mounted: another one mounting ends the re-entry. */
  mounted: boolean;
  /** Undo or redo has run since the command that put typing in the cell. */
  travelled?: boolean;
}

let reentry: CellReentry | null = null;

/**
 * Types in a cell of the table at `path` again, kept inside the table. Not
 * when the deck is read-only, the slide is no longer on stage or the table is
 * gone. `refresh` starts the editor over where it stands in the same cell.
 * Returns the cell, or null.
 */
export function reenterCell(slide: string, path: NodePath, cell: readonly [number, number], refresh?: number): readonly [number, number] | null {
  const view = useView.getState();
  if (view.current !== slide || !editableEntry(slide)) return null;
  const slideNow = currentSlide();
  const node = slideNow ? nodeAt(slideNow, path) : undefined;
  if (node?.kind !== 'table') return null;
  const at = clampCell(cell, { rows: node.rows.length, columns: tableColumns(node) });
  view.startTextEdit({ slideId: slide, path, cell: at, refresh });
  return at;
}

/** The table at `path` on the slide on stage. */
function tableAt(path: NodePath): TableNode | null {
  const slide = currentSlide();
  const node = slide ? nodeAt(slide, path) : undefined;
  return node?.kind === 'table' ? node : null;
}

function reenterAfterChange(opened: TableTarget, cell: readonly [number, number], before: TableNode, change: TableChange, at: number | undefined): void {
  const after = tableAt(opened.path);
  if (!after) return;
  const to = reenterCell(opened.slide, opened.path, cellAfterLineChange(before, after, cell, change, at));
  reentry = to ? { slide: opened.slide, path: opened.path, from: cell, to, cell: to, held: true, mounted: false } : null;
}

/**
 * Called as an editor mounts: the editor of the re-entered cell keeps the
 * re-entry, any other ends it.
 */
export function noteEditorMounted(slide: string, path: NodePath, cell: readonly [number, number] | undefined): void {
  if (reentry && !reentry.mounted && reentryNames(reentry, slide, path, cell)) reentry.mounted = true;
  else reentry = null;
}

function reentryNames(r: CellReentry, slide: string, path: NodePath, cell: readonly [number, number] | undefined): boolean {
  return r.slide === slide && samePath(r.path, path) && cell !== undefined && cell[0] === r.cell[0] && cell[1] === r.cell[1];
}

/**
 * A keydown in a cell typing went back to, before anything was typed there:
 * 'drop' for a repeat of the key still held from the menu, 'undo' or 'redo'
 * for history (the deck's: the cell has none of its own yet), else null.
 * Any other key lets later repeats through.
 */
export function reentryKey(slide: string, path: NodePath, cell: readonly [number, number] | undefined, event: KeyboardEvent): 'drop' | 'undo' | 'redo' | null {
  if (!reentry || !reentryNames(reentry, slide, path, cell)) return null;
  if (event.repeat && reentry.held) return 'drop';
  reentry.held = false;
  return isComposingKey(event) ? null : undoRedoKey(event);
}

/** Typing in the re-entered cell: its keys are its own from now on. */
export function leaveReentry(): void {
  reentry = null;
}

/** The object on stage being worked on, and since when: history run from a cell only reaches steps made since. */
let working = { on: '', since: 0 };

function workingOn(view: ReturnType<typeof useView.getState>): string {
  return [view.current, ...(view.textEdit ? [view.textEdit.path] : view.selection).map(pathKey)].join(' ');
}

useView.subscribe((view, before) => {
  if (view.current === before.current && view.textEdit === before.textEdit && view.selection === before.selection) return;
  const on = workingOn(view);
  if (on !== working.on) working = { on, since: Date.now() };
});

/**
 * Runs the deck's undo or redo from the cell being typed in, then types in
 * the cell with the same words. The undo of a command chosen from the cell's
 * menu goes back to the cell it was chosen in, and that of adding the table
 * takes the table away. Other steps from before the table was picked stay out
 * of reach: it says to press Escape first.
 */
export function cellHistory(slide: string, path: NodePath, cell: readonly [number, number], kind: 'undo' | 'redo'): void {
  const deck = useDeck.getState();
  const step = deck[kind].at(-1);
  const { since } = working;
  const again = reentry && reentryNames(reentry, slide, path, cell) ? reentry : null;
  if (!step || !reachesStep(step.at, since, again !== null && !again.travelled)) {
    announce(escapeFirstWords(kind, step !== undefined));
    return;
  }
  const refresh = (useView.getState().textEdit?.refresh ?? 0) + 1;
  const before = deck.slides[slide]?.slide;
  const table = before && nodeAt(before, path);
  travelHistory(kind);
  const after = useDeck.getState().slides[slide]?.slide;
  const moved = after && table && locateNode(after, path, table);
  const now = after && moved && nodeAt(after, moved);
  if (!moved || table?.kind !== 'table' || now?.kind !== 'table' || useView.getState().current !== slide) return;
  if (!samePath(moved, path)) useView.getState().select([moved]);
  const at = reenterCell(slide, moved, again && kind === 'undo' ? again.from : cellWithSameWords(table, now, cell), refresh);
  working = { on: workingOn(useView.getState()), since };
  reentry = at && again ? { ...again, path: moved, to: kind === 'redo' ? at : again.to, cell: at, held: false, mounted: false, travelled: true } : null;
}

function changeTable(path: NodePath, change: TableChange, at?: number, opened?: TableTarget): boolean {
  const slide = currentSlide();
  if (opened && !targetTable(useView.getState().current, slide, opened)) {
    toast.add({ title: uiText('The table changed while the menu was open, so it was left as it is') });
    return false;
  }
  const node = slide ? nodeAt(slide, path) : undefined;
  if (!node || node.kind !== 'table') return false;
  const what = change === 'addRow' || change === 'removeRow' ? 'row' : 'column';
  const adding = change === 'addRow' || change === 'addColumn';
  const refusal = adding ? tableAddRefusal(node, what) : tableRemoveRefusal(node, what);
  if (refusal) {
    toast.add({ title: refusal });
    return false;
  }
  const rows = node.rows.length;
  const cols = tableLineCount(node, 'column');
  if (adding && operationSplitsMerge(node, what === 'row' ? 'row' : 'col', 'insert-before', at ?? (what === 'row' ? rows : cols))) {
    toast.add({
      title: uiText('Unmerge cells first'),
      description: uiText('This would split a merged cell. Unmerge it first.'),
    });
    return false;
  }
  const label = adding ? (what === 'row' ? uiText('Add row') : uiText('Add column')) : what === 'row' ? uiText('Remove row') : uiText('Remove column');
  const done = changeCurrent(label, (s) =>
    updateNodeAt(s, path, (n) => {
      if (n.kind !== 'table') return n;
      switch (change) {
        case 'addRow':
          return insertTableRow(n, at ?? rows);
        case 'addColumn':
          return insertTableColumn(n, at ?? cols);
        case 'removeRow':
          return removeTableRow(n, at ?? rows - 1);
        case 'removeColumn':
          return removeTableColumn(n, at ?? cols - 1);
      }
    }),
  );
  if (done) announce((adding ? lineWords.added : lineWords.removedOne)(what === 'row'));
  return done;
}

/** Splits a merged cell back into individual cells. */
export function unmergeTableCells(path: NodePath, row: number, col: number): boolean {
  const done = changeCurrent(uiText('Unmerge cells'), (s) =>
    updateNodeAt(s, path, (n) => (n.kind === 'table' ? unmergeTableCell(n, row, col) : n)),
  );
  if (done) {
    toast.add({ title: uiText('Cells unmerged') });
    announce(uiText('Cells unmerged'));
  }
  return done;
}

/** Runs `fn` on the table at `path` once typing in one of its cells has ended (the editor saves first). */
function afterCellTyping(path: NodePath, fn: () => void): void {
  const edit = useView.getState().textEdit;
  if (edit?.cell && samePath(edit.path, path)) {
    useView.getState().endTextEdit();
    setTimeout(fn, 0);
  } else fn();
}

/** Changes the table at `path`; `done` runs when it changed. */
function changeTableAt(path: NodePath, label: string, fn: (table: TableNode) => TableNode, done?: () => void): void {
  afterCellTyping(path, () => {
    if (changeCurrent(label, (s) => updateNodeAt(s, path, (n) => (n.kind === 'table' ? fn(n) : n)))) done?.();
  });
}

/** Moves rows or columns of the table at `path` together at the edge before line `edge`; not where that would pull a merged cell apart. */
export function moveTableLines(path: NodePath, axis: LineAxis, lines: readonly number[], edge: number, done?: () => void): boolean {
  const node = tableAt(path);
  if (!node || !lineMoves(node, axis, lines, edge).length) return false;
  const several = lines.length > 1;
  const label = axis === 'row' ? (several ? uiText('Move rows') : uiText('Move row')) : several ? uiText('Move columns') : uiText('Move column');
  changeTableAt(path, label, (table) => reorderTableLines(table, axis, lineMoves(table, axis, lines, edge)), done);
  return true;
}

/** Removes rows or columns of the table at `path` (at least one of each stays). */
export function deleteTableLines(path: NodePath, axis: LineAxis, lines: readonly number[], done?: () => void): boolean {
  const node = tableAt(path);
  if (!node || !picksPart(node, axis, lines)) return false;
  const several = lines.length > 1;
  const label = axis === 'row' ? (several ? uiText('Remove rows') : uiText('Remove row')) : several ? uiText('Remove columns') : uiText('Remove column');
  changeTableAt(path, label, (table) => removeTableLines(table, axis, lines), done);
  return true;
}

/**
 * The rows or columns picked in the selected table, when they are some of it
 * but not all: what copy, cut and duplicate act on instead of the table.
 */
export function pickedLines(): { path: NodePath; table: TableNode; axis: LineAxis; lines: number[] } | null {
  const { picked } = usePickedLines.getState();
  const [path, ...others] = selectedPaths();
  const table = path && !others.length ? tableAt(path) : null;
  const slide = useView.getState().current;
  if (!picked || !path || !table || !slide || tableStamp(slide, path, table) !== picked.of) return null;
  const axis = picked.axis === 'row' ? 'row' : 'column';
  return picksPart(table, axis, picked.lines) ? { path, table, axis, lines: picked.lines } : null;
}

/** Adds a copy of rows or columns of the table at `path` after the last of them, and picks the copies. */
export function duplicateTableLines(path: NodePath, axis: LineAxis, lines: readonly number[]): void {
  const node = tableAt(path);
  const slide = useView.getState().current;
  const drawn = currentSlide();
  if (!node || !slide || !drawn) return;
  const tooMany = (): string | null => tableAddRefusal(node, axis, lines.length) && uiText('That many copies won\u2019t fit. Select fewer and try again.');
  const refusal = tableAddRefusal(node, axis) ?? tooMany()
    ?? tableChangeRefusal(drawn, updateNodeAt(drawn, path, () => repeatTableLines(node, axis, lines).table), roomForCells());
  if (refusal) {
    toast.add({ title: refusal });
    return;
  }
  let copies: number[] = [];
  const repeat = (table: TableNode): TableNode => {
    const repeated = repeatTableLines(table, axis, lines);
    copies = repeated.lines;
    return repeated.table;
  };
  changeTableAt(path, uiText('Duplicate'), repeat, () => {
    const after = tableAt(path);
    const first = copies[0];
    if (!after || first === undefined) return;
    usePickedLines.setState({ picked: { path: path.join('.'), axis: axis === 'row' ? 'row' : 'col', lines: copies, anchor: first, of: tableStamp(slide, path, after) } });
    announce(lineWords.added(axis === 'row'));
  });
}

/** Turns the first row of the table at `path` into a header row or back. */
export function setTableHeader(path: NodePath, on: boolean, done?: () => void): void {
  changeTableAt(path, on ? uiText('Add header row') : uiText('Remove header row'), (table) => setHeaderRow(table, on), done);
}

/* -------------------------------------------------------------------------- */
/* Inserting                                                                   */
/* -------------------------------------------------------------------------- */

/** A rect of size (w, h) centered on the slide, cascaded by `n` steps. */
export function centeredRect(w: number, h: number, n = 0): Rect {
  return { x: round2((SLIDE_WIDTH - w) / 2 + n * 32), y: round2((SLIDE_HEIGHT - h) / 2 + n * 32), w, h };
}

/**
 * Adds pinned nodes to the current slide (on top of everything) and selects
 * them. Returns their paths.
 */
export function insertPinned(label: string, nodes: readonly SlideNode[], options: {
  /** Keep an asynchronous upload on its original slide. */
  slideId?: string;
  select?: boolean;
  pasted?: boolean;
  faces?: readonly DeckFace[];
  prepare?: (slide: Slide) => Slide;
} = {}): NodePath[] {
  const slide = options.slideId ? editableEntry(options.slideId)?.slide : currentSlide();
  if (!slide || nodes.length === 0) return [];
  if (slideTooFull(slide, nodes)) return [];
  if (options.slideId === undefined) leaveSlideList();
  const taken = slideElementIds(slide);
  const copies = cloneSelection(options.pasted ? nodes : drawableHere(nodes, slide), taken, !options.pasted);
  const at = slide.children.length;
  if (!changeSlide(slide.id, label, (s) => insertNodes(options.prepare?.(s) ?? s, [], at, copies), options.faces ? { faces: options.faces } : {})) return [];
  const paths = copies.map((_, i) => [at + i]);
  if (options.select !== false && slide.id === useView.getState().current) useView.getState().select(paths);
  return paths;
}

const deckSlides = (): Slide[] => Object.values(useDeck.getState().slides).map((entry) => entry.slide);

/** The color to give words added to the slide on stage; empty when the slide's own is the one. */
export function addedTextColor(): { color?: string } {
  const slide = currentSlide();
  const color = slide ? newTextColor(slide, deckSlides()) : undefined;
  return color ? { color } : {};
}

/** Adds a text box at `rect` and starts typing in it. */
export function insertTextBox(rect: Rect = centeredRect(800, 120)): void {
  const id = useView.getState().current;
  const [path] = insertPinned(uiText('Add text'), [newTextBox(rect, DEFAULT_TEXT, { 'font-size': '48px', ...addedTextColor() })]);
  if (path && id) {
    freshTextBox = { slideId: id, path };
    useView.getState().startTextEdit({ slideId: id, path });
  }
}

/** The text box just added and being typed in for the first time. */
let freshTextBox: { slideId: string; path: NodePath } | null = null;

/**
 * When typing ends in the text box just added: removes it if it was left
 * untouched or emptied, and says so.
 */
export function settleFreshTextBox(slideId: string, path: NodePath, typed: boolean): void {
  const fresh = freshTextBox;
  if (!fresh || fresh.slideId !== slideId || fresh.path.join('.') !== path.join('.')) return;
  freshTextBox = null;
  const current = useDeck.getState().slides[slideId]?.slide;
  const box = current ? nodeAt(current, path) : undefined;
  if (!current || !box || box.kind !== 'textbox' || isLocked(current, path)) return;
  const words = nodeText(box).trim();
  if (typed ? words !== '' : words !== DEFAULT_TEXT && words !== '') return;
  changeSlide(slideId, uiText('Remove empty text box'), (slide) => removeNodes(slide, [path]));
  if (useView.getState().selection.some((p) => p.join('.') === path.join('.'))) useView.getState().select([]);
  announce(uiText('Empty text box removed'));
}

/** Adds a table and starts typing in its first cell. Undo from there, before anything is typed, takes the table back out. */
export function insertTable(rows = 3, cols = 3): void {
  // Typing elsewhere ends first: a text box left empty goes then, and the objects after it move up.
  if (useView.getState().textEdit) {
    useView.getState().endTextEdit();
    setTimeout(() => insertTable(rows, cols), 0);
    return;
  }
  const slide = currentSlide();
  if (!slide) return;
  if (countSlideCells(slide) + rows * cols > LIMITS.slideCells) {
    toast.add({ title: uiFormat`A slide holds at most ${LIMITS.slideCells} table cells` });
    return;
  }
  const drawn = stageSlide(slide.id);
  const place = newTablePlace(drawn ? takenAreas(drawn, SLIDE_WIDTH) : [], rows, cols);
  const table: TableNode = { ...newTable(place, rows, cols, 'Column'), colWidths: columnShares(Array.from({ length: cols }, () => 1)) };
  const [path] = insertPinned(uiText('Add table'), [table]);
  if (!path) return;
  useView.getState().startTextEdit({ slideId: slide.id, path, cell: [0, 0] });
  reentry = { slide: slide.id, path, from: [0, 0], to: [0, 0], cell: [0, 0], held: true, mounted: false };
}

/** Shapes the Insert menu and the drawing tools add. */
export type InsertShapeKind = ShapeKind | 'connector';

/** Saturated colors are accent candidates (not greys, not near-white, not near-black). */
function isAccent(color: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return false;
  const n = parseInt(m[1]!, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min > 60 && max > 60 && min < 230;
}

/** The deck's accent: its most used saturated color (falls back to a blue). */
export function deckAccent(): string {
  const counts = new Map<string, number>();
  const add = (value: string | undefined): void => {
    if (!value) return;
    for (const match of value.matchAll(/#[0-9a-f]{6}\b/gi)) {
      const color = match[0].toLowerCase();
      if (isAccent(color)) counts.set(color, (counts.get(color) ?? 0) + 1);
    }
  };
  for (const entry of Object.values(useDeck.getState().slides)) {
    walkNodes(entry.slide, (node) => {
      add(node.style.background);
      add(node.style.color);
      add(node.style.border);
    });
  }
  let best = '#2563eb';
  let most = 0;
  for (const [color, n] of counts) {
    if (n > most) {
      best = color;
      most = n;
    }
  }
  return best;
}

/** A color of the deck that shows where an object is added on the slide on stage. */
function colorHere(rect: Rect, contrast?: number): string | undefined {
  const slide = currentSlide();
  if (!slide) return undefined;
  const drawn = stageSlide(slide.id);
  const scale = drawn ? drawn.getBoundingClientRect().width / SLIDE_WIDTH : 0;
  return newObjectColor(slide, deckSlides(), {
    rect,
    measure: (path) => (drawn && scale > 0 ? (measurePath(drawn, path, scale) ?? undefined) : undefined),
    ...(contrast === undefined ? {} : { contrast }),
  });
}

/** A new shape (or connector) filling `rect`. */
export function newShape(kind: InsertShapeKind, rect: Rect): SlideNode {
  if (kind === 'connector') {
    const px = (value: number) => ({ value: round2(value), unit: 'px' as const });
    return {
      kind: 'connector',
      style: { color: colorHere(rect) ?? deckAccent() },
      points: { x1: px(rect.x), y1: px(rect.y + rect.h / 2), x2: px(rect.x + rect.w), y2: px(rect.y + rect.h / 2) },
      headStart: 'none',
      headEnd: 'filled',
      route: 'straight',
    };
  }
  const slide = currentSlide();
  const style: StylePatch = kind === 'line' ? { border: `4px solid ${slide ? pageInk(slide) : '#1a1a1a'}` } : { background: colorHere(rect) ?? deckAccent() };
  return pinNode({ kind: 'shape', shape: kind, style: style as SlideNode['style'] }, rect);
}

/** Adds a shape on a clear spot of the slide (or at `rect`, from a drawing tool). */
export function insertShape(kind: InsertShapeKind, rect?: Rect): void {
  const line = kind === 'line' || kind === 'connector';
  const size = line ? { w: 480, h: 16 } : { w: 300, h: 300 };
  const box = rect ?? freeRect(size) ?? centeredRect(size.w, size.h);
  insertPinned(kind === 'connector' ? uiText('Add connector') : uiText('Add shape'), [newShape(kind, box)]);
}

/** Side of an icon just added, slide px. */
const NEW_ICON = 120;
/** An icon is read, not only seen. */
const ICON_CONTRAST = 3;

/** Adds an icon where the slide is clear, in a color of the deck that shows there; without one it keeps the text color. */
export function insertIcon(name: IconName): void {
  if (!currentSlide()) return;
  const rect = freeRect({ w: NEW_ICON, h: NEW_ICON }) ?? centeredRect(NEW_ICON, NEW_ICON);
  const color = colorHere(rect, ICON_CONTRAST);
  insertPinned(uiText('Add icon'), [pinNode({ kind: 'icon', name, style: color ? { color } : {} }, rect)]);
}

/**
 * Wraps flow elements into pinned ones at measured rects (dragging out of the
 * flow). Pinned elements live at the section level. The first `pushed` are
 * siblings pinned so that nothing else moves: they take their container's
 * place in the stacking order; the rest go on top.
 */
export function pinAt(slide: Slide, paths: readonly NodePath[], rects: readonly Rect[], pushed = 0): { slide: Slide; paths: NodePath[] } {
  const nodes = paths.map((p, i) => pinNode(dropShift(takenOutOf(nodeAt(slide, p)!, boxesAround(slide, p))), rects[i]!));
  const place = pushedPlace(slide, paths, pushed);
  const under = place === null ? [] : nodes.slice(0, pushed);
  const over = place === null ? nodes : nodes.slice(pushed);
  let next = removeNodes(slide, paths);
  if (place !== null) next = insertNodes(next, [], place, under);
  const at = next.children.length;
  next = insertNodes(next, [], at, over);
  return { slide: next, paths: [...under.map((_, i) => [(place ?? 0) + i]), ...over.map((_, i) => [at + i])] };
}

/** Undo: slides edited elsewhere since are left as they are. */
export function undo(): void {
  travelHistory('undo');
}

/** Redo, same protocol. */
export function redo(): void {
  travelHistory('redo');
}

/** Runs an undo or redo and says what it did: the slides it left alone, else Undone / Redone / Nothing to…. */
function travelHistory(direction: 'undo' | 'redo'): void {
  const view = useView.getState();
  if (view.textEdit) view.endTextEdit();
  const deck = useDeck.getState();
  const outcome = direction === 'undo' ? deck.undoStep() : deck.redoStep();
  if (outcome.spared.length) toast.add({ title: sparedSlidesWords(direction, outcome.spared) });
  else if (outcome.done) announce(direction === 'undo' ? uiText('Undone') : uiText('Redone'));
  else announce(direction === 'undo' ? uiText('Nothing to undo') : uiText('Nothing to redo'));
  if (outcome.done && outcome.focus && outcome.focus !== view.current && useDeck.getState().slides[outcome.focus]) view.showSlide(outcome.focus, { keepSelection: false });
}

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

import { maybeSession } from './session.ts';
import { slideHash } from './location.ts';
import {
  addSectionAtGap,
  addSectionAtSlide,
  boxPaints,
  cloneNode,
  comparePaths,
  DEFAULT_TEXT,
  deleteSection,
  describeSection,
  duplicateNodes,
  duplicateSlide,
  groupNodes,
  isAncestorPath,
  isLocked,
  isPinned,
  LIMITS,
  lockToggle,
  countSlideCells,
  insertTableColumn,
  insertTableRow,
  removeTableColumn,
  removeTableRow,
  tableColumns,
  makeLayout,
  moveIdsToIndex,
  moveNode,
  moveSectionToGap,
  moveSectionsToGap,
  moveSlidesIntoNewSection,
  moveSlidesToSection,
  newSlideId,
  newTable,
  newTextBox,
  nodeAt,
  patchNodeStyle,
  pinNode,
  pinnedRectOf,
  pxValue,
  reconcileSections,
  removeNodes,
  removeSlideFromSections,
  reorderNode,
  round2,
  samePath,
  sectionedDeck,
  sectionsMap,
  sectionsOf,
  setHidden,
  setLocked,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  slideElementIds,
  slideMoveDestination,
  ungroupNode,
  updateNodeAt,
  walkNodes,
  insertNodes,
  type DeckIndex,
  type IconName,
  type LayoutId,
  type NodePath,
  type Rect,
  type SectionedDeck,
  type ShapeKind,
  type Slide,
  type SlideNode,
  type TableNode,
  type StylePatch,
  type ZMove,
} from '@openartifactsai/slides-core';
import { announce } from '@openartifactsai/editor-kit';
import { isComposingKey, toast } from '@openartifactsai/ui';
import { targetTable, type TableTarget } from '../lib/table-target.ts';
import { cellAfterChange, clampCell, type TableChange } from '../lib/cell-reentry.ts';
import { pushedPlace } from '../lib/pin-order.ts';
import { layerAnnouncement, undoRedoKey } from '../lib/shortcut-keys.ts';
import { editablePart, GENERATED_REFUSAL, lockAnnouncement, lockRefusal, refusalGate, selectAllRefusal, sweepTargets, type LockedAction } from '../lib/locks.ts';
import { deckOrder, useDeck, type SlideEntry } from '../state/deck.ts';
import { useView } from '../state/view.ts';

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

/**
 * Changes one slide as one undo step. `fn` returns the new slide, or null /
 * the same slide for "no change". Returns true when something changed.
 */
export function changeSlide(id: string, label: string, fn: (slide: Slide) => Slide | null, options: { coalesce?: string } = {}): boolean {
  const entry = editableEntry(id);
  if (!entry) return false;
  const next = fn(entry.slide);
  if (!next || next === entry.slide) return false;
  useDeck.getState().apply(label, { slides: { [id]: next } }, { ...options, focus: id });
  return true;
}

/** Changes the slide on stage. */
export function changeCurrent(label: string, fn: (slide: Slide) => Slide | null, options: { coalesce?: string } = {}): boolean {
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
export function addSlide(layout: LayoutId = 'blank', after: string | null = useView.getState().current): string | null {
  if (!canChange()) return null;
  const state = useDeck.getState();
  const ids = deckOrder(state);
  if (ids.length >= LIMITS.slides) {
    toast.add({ title: `A deck holds at most ${LIMITS.slides} slides` });
    return null;
  }
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const id = newSlideId(taken);
  const slide = makeLayout(layout, id);
  const at = after ? ids.indexOf(after) + 1 : ids.length;
  const nextOrder = [...ids.slice(0, at), id, ...ids.slice(at)];
  state.apply('Add slide', { slides: { [id]: slide }, index: { ...state.index, order: nextOrder } }, { focus: id });
  useView.getState().showSlide(id);
  return id;
}

/** Duplicates slides; the copies follow the last of them. */
export function duplicateSlides(ids: readonly string[] = targetSlides()): string[] {
  if (!canChange() || ids.length === 0) return [];
  const state = useDeck.getState();
  const all = deckOrder(state);
  if (all.length + ids.length > LIMITS.slides) {
    toast.add({ title: `A deck holds at most ${LIMITS.slides} slides` });
    return [];
  }
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const slides: Record<string, Slide> = {};
  const copies: string[] = [];
  for (const id of ids) {
    const source = state.slides[id];
    if (!source || source.held) continue;
    const copyId = newSlideId(taken);
    taken.add(copyId);
    slides[copyId] = duplicateSlide(source.slide, copyId);
    copies.push(copyId);
  }
  if (copies.length === 0) return [];
  const last = Math.max(...ids.map((id) => all.indexOf(id)));
  const nextOrder = [...all.slice(0, last + 1), ...copies, ...all.slice(last + 1)];
  state.apply(copies.length === 1 ? 'Duplicate slide' : `Duplicate ${copies.length} slides`, { slides, index: { ...state.index, order: nextOrder } });
  useView.getState().showSlide(copies[0]!);
  if (copies.length > 1) useView.getState().selectSlides(copies);
  return copies;
}

/** Inserts slides (already compiled, ids free) after `after`. */
export function insertSlides(slides: readonly Slide[], after: string | null, label: string): string[] {
  if (!canChange() || slides.length === 0) return [];
  const state = useDeck.getState();
  const all = deckOrder(state);
  const room = LIMITS.slides - all.length;
  if (room <= 0) {
    toast.add({ title: `A deck holds at most ${LIMITS.slides} slides` });
    return [];
  }
  const taken = new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]);
  const added: Record<string, Slide> = {};
  const ids: string[] = [];
  for (const slide of slides.slice(0, room)) {
    const id = taken.has(slide.id) ? newSlideId(taken) : slide.id;
    taken.add(id);
    added[id] = id === slide.id ? slide : { ...slide, id };
    ids.push(id);
  }
  const at = after ? all.indexOf(after) + 1 : all.length;
  state.apply(label, { slides: added, index: { ...state.index, order: [...all.slice(0, at), ...ids, ...all.slice(at)] } });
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
    toast.add({ title: 'A deck keeps at least one slide' });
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
  state.apply(doomed.length === 1 ? 'Delete slide' : `Delete ${doomed.length} slides`, { slides, index });
  if (view.current && doomed.includes(view.current)) view.showSlide(remaining[Math.min(firstAt, remaining.length - 1)] ?? null);
  else view.selectSlides(view.current ? [view.current] : []);
  if (doomed.length > 1) toast.add({ title: `Deleted ${doomed.length} slides` });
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
  state.apply(hidden ? (count === 1 ? 'Skip slide' : `Skip ${count} slides`) : count === 1 ? 'Unskip slide' : `Unskip ${count} slides`, { slides });
}

/** Makes a slide the deck's cover thumbnail. */
export function setCoverSlide(id: string): void {
  if (!canChange()) return;
  const state = useDeck.getState();
  if (state.index.cover === id) return;
  state.apply('Set cover slide', { index: { ...state.index, cover: id } });
  toast.add({ title: 'Cover thumbnail set' });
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
  if (applySections(moving.length === 1 ? 'Move slide' : `Move ${moving.length} slides`, next) && moving.length > 1) {
    toast.add({ title: `Moved ${moving.length} slides` });
  }
}

/** Moves slides into an existing section (null: the opening run) at `index` within it. */
export function moveSlidesIntoSection(ids: readonly string[], sectionKey: string | null, index: number): void {
  const deck = sectioned();
  applySections(ids.length === 1 ? 'Move slide' : `Move ${ids.length} slides`, moveSlidesToSection(deck, deck.order.filter((id) => ids.includes(id)), sectionKey, index));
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

/** Moves slides into a new section of their own. */
export function slidesToNewSection(ids: readonly string[] = targetSlides()): void {
  const deck = sectioned();
  const moving = deck.order.filter((id) => ids.includes(id));
  if (moving.length === 0) return;
  const gap = deck.order.indexOf(moving[0]!);
  if (!applySections('Move to new section', moveSlidesIntoNewSection(deck, moving, gap))) {
    toast.add({ title: `A deck holds at most ${LIMITS.sections} sections` });
  }
}

/** Starts a section at a slide. */
export function startSectionAt(slideId: string): void {
  if (!applySections('Add section', addSectionAtSlide(sectioned(), slideId))) toast.add({ title: 'A section already starts here' });
}

/** Adds an empty section at an outline gap. */
export function addSectionAt(gap: number): void {
  if (!applySections('Add section', addSectionAtGap(sectioned(), gap))) toast.add({ title: `A deck holds at most ${LIMITS.sections} sections` });
}

/** Deletes a section (its slides stay where they are). */
export function removeSection(key: string): void {
  applySections('Delete section', deleteSection(sectioned(), key));
}

/** Writes a section's one-sentence description. */
export function setSectionDescription(key: string, text: string): void {
  applySections('Describe section', describeSection(sectioned(), key, text));
}

/**
 * Describes the opening run (the slides before the first section): it
 * becomes a section starting at its first slide, with that description.
 */
export function describeOpeningRun(firstSlideId: string, text: string): void {
  if (!text) return;
  applySections('Describe section', addSectionAtSlide(sectioned(), firstSlideId, text));
}

/** Moves a section and its slides to an outline gap (a gap between rows). */
export function moveSection(key: string, gap: number): void {
  applySections('Move section', moveSectionToGap(sectioned(), key, gap));
}

/** Moves several sections, in their order, to an outline gap. */
export function moveSections(keys: readonly string[], gap: number): void {
  applySections(keys.length > 1 ? 'Move sections' : 'Move section', moveSectionsToGap(sectioned(), keys, gap));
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
  if (id) maybeSession()?.shell?.copySlideLink(slideHash(id));
}

/* -------------------------------------------------------------------------- */
/* Selection rules                                                             */
/* -------------------------------------------------------------------------- */

/** True when a box only lays out its children (no paint): clicks pass through it. */
export function isLayoutOnly(node: SlideNode): boolean {
  return node.kind === 'box' && !node.group && !boxPaints(node.style);
}

/**
 * The element a click on `hit` selects, given the current selection: the
 * outermost manual group above it (unless the selection is already inside
 * that group), else the innermost selectable element at or above it.
 */
export function selectableFor(slide: Slide, hit: NodePath, selection: readonly NodePath[]): NodePath | null {
  // Outermost group ancestor that is not entered.
  for (let depth = 1; depth <= hit.length; depth++) {
    const prefix = hit.slice(0, depth);
    const node = nodeAt(slide, prefix);
    if (node?.kind === 'box' && node.group && depth < hit.length) {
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
  return selectAllRefusal(slide, selectAllCandidates(slide), editableEntry(useView.getState().current) !== null);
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
  view.select(sweepTargets(slide, candidates, editable));
}

/** Tab / Shift+Tab: the next or previous element. */
export function cycleSelection(delta: 1 | -1): void {
  const slide = currentSlide();
  if (!slide) return;
  const view = useView.getState();
  const all = selectableElements(slide);
  if (all.length === 0) return;
  const current = view.selection[view.selection.length - 1];
  const at = current ? all.findIndex((p) => samePath(p, current)) : -1;
  const next = all[(at + delta + all.length) % all.length]!;
  view.select([next]);
}

/** Enter: into a group (its first child) or into the text of a text element. */
export function enterSelection(): void {
  const slide = currentSlide();
  const view = useView.getState();
  const path = view.selection[0];
  if (!slide || !path || !view.current) return;
  const node = nodeAt(slide, path);
  if (!node) return;
  if (node.kind === 'box' && node.children.length) {
    view.select([[...path, 0]]);
    return;
  }
  if ((node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox') && editableEntry(view.current)) {
    view.startTextEdit({ slideId: view.current, path });
  } else if (node.kind === 'table' && editableEntry(view.current)) {
    view.startTextEdit({ slideId: view.current, path, cell: [0, 0] });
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
  view.select(path.length > 1 ? [path.slice(0, -1)] : []);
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
  if (toggle.kind === 'generated') {
    refuse(GENERATED_REFUSAL);
    return;
  }
  const lock = toggle.kind === 'lock';
  const changed = lock ? toggle.paths.filter((p) => !isLocked(slide, p)).length : toggle.paths.length;
  if (!changeCurrent(lock ? 'Lock' : 'Unlock', (s) => setLocked(s, toggle.paths, lock))) return;
  if (lock && useView.getState().cropping) useView.getState().setCropping(null);
  announce(lockAnnouncement(lock, Math.max(changed, 1)));
}

/** Deletes the selection. */
export function deleteSelection(): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!paths?.length) return;
  if (changeCurrent(paths.length === 1 ? 'Delete' : `Delete ${paths.length} elements`, (slide) => removeNodes(slide, paths))) {
    useView.getState().select([]);
  }
}

/** ⌘D: duplicates the selection next to itself. */
export function duplicateSelection(): void {
  const paths = unlockedFor(topmost(selectedPaths()), 'duplicate');
  if (!paths?.length) return;
  const parent = paths[0]!.slice(0, -1);
  const siblings = paths.filter((p) => samePath(p.slice(0, -1), parent));
  let copies: NodePath[] = [];
  if (
    changeCurrent('Duplicate', (slide) => {
      const result = duplicateNodes(slide, siblings);
      copies = result.paths;
      return result.slide;
    })
  ) {
    useView.getState().select(copies);
  }
}

/** Updates every selected node with `fn`. */
export function updateSelection(label: string, fn: (node: SlideNode, path: NodePath) => SlideNode, options: { coalesce?: string } = {}): boolean {
  const paths = selectedPaths();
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
  if (paths.length === 0 || options.slide) return changeCurrent(label, (slide) => patchNodeStyle(slide, [], patch), options);
  return changeCurrent(
    label,
    (slide) => {
      let next = slide;
      for (const path of paths) next = patchNodeStyle(next, path, patch);
      return next;
    },
    options,
  );
}

/** Arrow keys: moves pinned selected elements by (dx, dy) slide px. */
export function nudgeSelection(dx: number, dy: number): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  const slide = currentSlide();
  if (!slide || !paths?.length) return;
  const pinned = paths.filter((p) => {
    const node = nodeAt(slide, p);
    return node && isPinned(node) && pinnedRectOf(node);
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
        'Move',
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
    'Move',
    (s) => {
      let next = s;
      for (const path of pinned) {
        next = updateNodeAt(next, path, (node) => {
          const r = pinnedRectOf(node)!;
          return { ...node, style: { ...node.style, left: pxValue(r.x + dx), top: pxValue(r.y + dy) } } as SlideNode;
        });
      }
      return next;
    },
    { coalesce: 'nudge' },
  );
}

/** Z-order: `]` to front, `[` to back (and one step with the modifier); the outcome is read out. */
export function reorderSelection(move: ZMove): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!paths?.length) return;
  const ordered = move === 'front' || move === 'backward' ? paths : [...paths].reverse();
  let next: NodePath[] = [];
  const changed = changeCurrent(move === 'front' ? 'Bring to front' : move === 'back' ? 'Send to back' : move === 'forward' ? 'Bring forward' : 'Send backward', (slide) => {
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

/** ⌘G: groups selected siblings (at most 24) into a manual group. */
export function groupSelection(): void {
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!paths || paths.length < 2) return;
  if (paths.length > LIMITS.group) {
    toast.add({ title: `A group holds at most ${LIMITS.group} elements` });
    return;
  }
  const parent = paths[0]!.slice(0, -1);
  if (!paths.every((p) => samePath(p.slice(0, -1), parent))) {
    toast.add({ title: 'Only elements side by side in one container can be grouped' });
    return;
  }
  let path: NodePath | null = null;
  changeCurrent('Group', (slide) => {
    const result = groupNodes(slide, paths, { group: true });
    if (!result) return null;
    path = result.path;
    return result.slide;
  });
  if (path) useView.getState().select([path]);
}

/** ⇧⌘G: ungroups the selected group(s). */
export function ungroupSelection(): void {
  const slide = currentSlide();
  const paths = (unlockedFor(topmost(selectedPaths()), 'ungroup') ?? [])
    .filter((p) => {
      const node = slide && nodeAt(slide, p);
      return node?.kind === 'box';
    })
    .sort((a, b) => comparePaths(b, a));
  if (!slide || paths.length === 0) return;
  let selected: NodePath[] = [];
  changeCurrent('Ungroup', (s) => {
    let next = s;
    selected = [];
    for (const path of paths) {
      const result = ungroupNode(next, path);
      next = result.slide;
      selected.push(...result.paths);
    }
    return next;
  });
  useView.getState().select(selected);
}

/** ⌥⌘C: copies the style of the first selected element. */
export function copyStyle(): void {
  const slide = currentSlide();
  const path = selectedPaths()[0];
  const node = slide && path ? nodeAt(slide, path) : undefined;
  if (!node) return;
  const { position: _p, left: _l, top: _t, right: _r, bottom: _b, width: _w, height: _h, ...style } = node.style;
  useView.getState().setStyleClipboard({ style, kind: node.kind });
  toast.add({ title: 'Style copied' });
}

/** ⌥⌘V: pastes the copied style onto the selection (position and size stay). */
export function pasteStyle(): void {
  const copied = useView.getState().styleClipboard;
  if (!copied) return;
  updateSelection('Paste style', (node) => {
    const keep = { position: node.style.position, left: node.style.left, top: node.style.top, right: node.style.right, bottom: node.style.bottom, width: node.style.width, height: node.style.height };
    const style = { ...copied.style };
    for (const [key, value] of Object.entries(keep)) if (value !== undefined) (style as Record<string, string>)[key] = value;
    return { ...node, style } as SlideNode;
  });
}

/** An edge or center line elements align on. */
export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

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
export function alignRefusal(nodes: readonly SlideNode[]): string | undefined {
  if (nodes.length === 0) return 'Select something first';
  return nodes.every((node) => pinnedRectOf(node)) ? undefined : 'Only pinned elements can be aligned';
}

/** Aligns pinned selected elements to the slide or to each other. */
export function alignSelection(edge: AlignEdge): void {
  const slide = currentSlide();
  const paths = unlockedFor(topmost(selectedPaths()));
  if (!slide || !paths?.length) return;
  const rects = paths.map((p) => {
    const node = nodeAt(slide, p);
    return node ? pinnedRectOf(node) : null;
  });
  if (rects.some((r) => !r)) {
    toast.add({ title: 'Only pinned elements can be aligned' });
    return;
  }
  const list = rects as Rect[];
  const bounds =
    list.length === 1
      ? { x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT }
      : (() => {
          const x = Math.min(...list.map((r) => r.x));
          const y = Math.min(...list.map((r) => r.y));
          return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y };
        })();
  changeCurrent('Align', (s) => {
    let next = s;
    paths.forEach((path, i) => {
      const r = list[i]!;
      const x = edge === 'left' ? bounds.x : edge === 'center' ? bounds.x + (bounds.w - r.w) / 2 : edge === 'right' ? bounds.x + bounds.w - r.w : r.x;
      const y = edge === 'top' ? bounds.y : edge === 'middle' ? bounds.y + (bounds.h - r.h) / 2 : edge === 'bottom' ? bounds.y + bounds.h - r.h : r.y;
      next = updateNodeAt(next, path, (node) => pinNode(node, { x: round2(x), y: round2(y), w: r.w, h: r.h }));
    });
    return next;
  });
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                      */
/* -------------------------------------------------------------------------- */

/** Why a row or column cannot be added to a table on the current slide, or null. */
export function tableAddRefusal(table: TableNode, what: 'row' | 'column'): string | null {
  if (what === 'row' && table.rows.length >= LIMITS.tableRows) return `A table holds at most ${LIMITS.tableRows} rows`;
  if (what === 'column' && tableColumns(table) >= LIMITS.tableColumns) return `A table holds at most ${LIMITS.tableColumns} columns`;
  const slide = currentSlide();
  const added = what === 'row' ? Math.max(1, tableColumns(table)) : table.rows.length;
  if (slide && countSlideCells(slide) + added > LIMITS.slideCells) return `A slide holds at most ${LIMITS.slideCells} table cells`;
  return null;
}

/** Why a row or column cannot be removed from a table, or null (the last one stays). */
export function tableRemoveRefusal(table: TableNode, what: 'row' | 'column'): string | null {
  if (what === 'row') return table.rows.length <= 1 ? 'A table keeps at least one row' : null;
  return tableColumns(table) <= 1 ? 'A table keeps at least one column' : null;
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
    if (changeTable(path, change, at, opened) && reenter && opened?.cell) reenterAfterChange(opened, opened.cell, change, at);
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
}

let reentry: CellReentry | null = null;

/**
 * Types in a cell of the table at `path` again, kept inside the table. Not
 * when the deck is read-only, the slide is no longer on stage or the table is
 * gone. Returns the cell, or null.
 */
export function reenterCell(slide: string, path: NodePath, cell: readonly [number, number]): readonly [number, number] | null {
  const view = useView.getState();
  if (view.current !== slide || !editableEntry(slide)) return null;
  const slideNow = currentSlide();
  const node = slideNow ? nodeAt(slideNow, path) : undefined;
  if (node?.kind !== 'table') return null;
  const at = clampCell(cell, { rows: node.rows.length, columns: tableColumns(node) });
  view.startTextEdit({ slideId: slide, path, cell: at });
  return at;
}

function reenterAfterChange(opened: TableTarget, cell: readonly [number, number], change: TableChange, at: number | undefined): void {
  const slide = currentSlide();
  const node = slide ? nodeAt(slide, opened.path) : undefined;
  if (node?.kind !== 'table') return;
  const to = reenterCell(opened.slide, opened.path, cellAfterChange(cell, change, at, { rows: node.rows.length, columns: tableColumns(node) }));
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

/** Runs the deck's undo or redo from a re-entered cell, then types in the cell it came from (undo) or went to (redo). */
export function reentryHistory(kind: 'undo' | 'redo'): void {
  const r = reentry;
  if (!r) return;
  if (kind === 'undo') undo();
  else redo();
  const at = reenterCell(r.slide, r.path, kind === 'undo' ? r.from : r.to);
  reentry = at ? { ...r, cell: at, held: false, mounted: false } : null;
}

function changeTable(path: NodePath, change: TableChange, at?: number, opened?: TableTarget): boolean {
  const slide = currentSlide();
  if (opened && !targetTable(useView.getState().current, slide, opened)) {
    toast.add({ title: 'The table changed while the menu was open, so it was left as it is' });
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
  const cols = tableColumns(node);
  const label = adding ? (what === 'row' ? 'Add row' : 'Add column') : what === 'row' ? 'Remove row' : 'Remove column';
  return changeCurrent(label, (s) =>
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
export function insertPinned(label: string, nodes: readonly SlideNode[], options: { select?: boolean } = {}): NodePath[] {
  const slide = currentSlide();
  if (!slide || nodes.length === 0) return [];
  const pinnedCount = slide.children.filter(isPinned).length;
  if (pinnedCount + nodes.length > LIMITS.pinnedPerHost) {
    toast.add({ title: `A slide holds at most ${LIMITS.pinnedPerHost} pinned elements`, description: 'Group some of them first.' });
    return [];
  }
  const taken = slideElementIds(slide);
  const copies = nodes.map((n) => cloneNode(n, taken));
  const at = slide.children.length;
  if (!changeCurrent(label, (s) => insertNodes(s, [], at, copies))) return [];
  const paths = copies.map((_, i) => [at + i]);
  if (options.select !== false) useView.getState().select(paths);
  return paths;
}

/** Adds a text box at `rect` and starts typing in it. */
export function insertTextBox(rect: Rect = centeredRect(800, 120)): void {
  const id = useView.getState().current;
  const [path] = insertPinned('Add text', [newTextBox(rect, DEFAULT_TEXT, { 'font-size': '48px' })]);
  if (path && id) useView.getState().startTextEdit({ slideId: id, path });
}

/** Adds a table. */
export function insertTable(rows = 3, cols = 3, rect?: Rect): void {
  const height = rows * 72;
  insertPinned('Add table', [newTable(rect ?? centeredRect(Math.min(1664, cols * 320), height), rows, cols, 'Column')]);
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

/** A new shape (or connector) filling `rect`. */
export function newShape(kind: InsertShapeKind, rect: Rect): SlideNode {
  if (kind === 'connector') {
    const px = (value: number) => ({ value: round2(value), unit: 'px' as const });
    return {
      kind: 'connector',
      style: { color: deckAccent() },
      points: { x1: px(rect.x), y1: px(rect.y + rect.h / 2), x2: px(rect.x + rect.w), y2: px(rect.y + rect.h / 2) },
      headStart: 'none',
      headEnd: 'filled',
      route: 'straight',
    };
  }
  const style: StylePatch = kind === 'line' ? { border: '4px solid #1a1a1a' } : { background: deckAccent() };
  return pinNode({ kind: 'shape', shape: kind, style: style as SlideNode['style'] }, rect);
}

/** Adds a shape centered on the slide (or at `rect`, from a drawing tool). */
export function insertShape(kind: InsertShapeKind, rect?: Rect): void {
  const line = kind === 'line' || kind === 'connector';
  const box = rect ?? centeredRect(line ? 480 : 300, line ? 16 : 300);
  insertPinned(kind === 'connector' ? 'Add connector' : 'Add shape', [newShape(kind, box)]);
}

/** Adds an icon. */
export function insertIcon(name: IconName = 'Lightbulb', rect: Rect = centeredRect(160, 160)): void {
  insertPinned('Add icon', [pinNode({ kind: 'icon', name, style: { color: deckAccent() } }, rect)]);
}

/**
 * Wraps flow elements into pinned ones at measured rects (dragging out of the
 * flow). Pinned elements live at the section level. The first `pushed` are
 * siblings pinned so that nothing else moves: they take their container's
 * place in the stacking order; the rest go on top.
 */
export function pinAt(slide: Slide, paths: readonly NodePath[], rects: readonly Rect[], pushed = 0): { slide: Slide; paths: NodePath[] } {
  const nodes = paths.map((p, i) => pinNode(nodeAt(slide, p)!, rects[i]!));
  const place = pushedPlace(slide, paths, pushed);
  const under = place === null ? [] : nodes.slice(0, pushed);
  const over = place === null ? nodes : nodes.slice(pushed);
  let next = removeNodes(slide, paths);
  if (place !== null) next = insertNodes(next, [], place, under);
  const at = next.children.length;
  next = insertNodes(next, [], at, over);
  return { slide: next, paths: [...under.map((_, i) => [(place ?? 0) + i]), ...over.map((_, i) => [at + i])] };
}

/** Undo with the conflict warning protocol (warn first; a second undo runs). */
export function undo(): void {
  const view = useView.getState();
  if (view.textEdit) view.endTextEdit();
  const outcome = useDeck.getState().undoStep();
  if (!outcome.done && outcome.warning) toast.add({ title: outcome.warning });
  if (outcome.done && outcome.focus && outcome.focus !== view.current && useDeck.getState().slides[outcome.focus]) view.showSlide(outcome.focus, { keepSelection: false });
}

/** Redo, same protocol. */
export function redo(): void {
  const view = useView.getState();
  if (view.textEdit) view.endTextEdit();
  const outcome = useDeck.getState().redoStep();
  if (!outcome.done && outcome.warning) toast.add({ title: outcome.warning });
  if (outcome.done && outcome.focus && outcome.focus !== view.current && useDeck.getState().slides[outcome.focus]) view.showSlide(outcome.focus, { keepSelection: false });
}

/**
 * "Paste to replace" over a selection: which elements it takes, what each one
 * becomes, and when the command and its shortcut are on offer. The stage does
 * the measuring and hands it in.
 */

import {
  contentPlace,
  isAncestorPath,
  isLocked,
  keepPictureBox,
  nodeAt,
  replaceWith,
  samePath,
  updateNodeAt,
  withContentOf,
  type NodePath,
  type ReplacedPlace,
  type ShownPicture,
  type Slide,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { fitInto, type CopiedSize } from './replace-fit.ts';

/** What the stage knows about the elements it draws. */
export interface DrawnBoxes {
  /** Null when the element is not drawn. */
  place: (path: NodePath) => ReplacedPlace | null;
  /** Null when the picture has not loaded. */
  picture: (path: NodePath) => ShownPicture | null;
}

/** The elements of a selection that can be replaced: unlocked, and not inside another of them. */
export function replaceableIn(slide: Slide, selected: readonly NodePath[], isLayout: (node: SlideNode) => boolean): NodePath[] {
  return selected.filter((path) => {
    const node = nodeAt(slide, path);
    if (!node || isLocked(slide, path) || selected.some((other) => isAncestorPath(other, path))) return false;
    return path.length > 1 || !isLayout(node);
  });
}

/** Why nothing was replaced: the content to change is locked, or the copies cannot go there. */
export type ReplaceRefusal = 'locked' | 'misfit';

export interface Replacement {
  slide: Slide;
  selection: NodePath[];
}

/** Puts `copies` in place of each target. `targets` are in document order. */
export function replaceTargets(slide: Slide, targets: readonly NodePath[], copies: readonly SlideNode[], sizes: readonly (CopiedSize | undefined)[], drawn: DrawnBoxes): Replacement | ReplaceRefusal {
  const only = copies.length === 1 ? copies[0]! : null;
  let next = slide;
  let selection: NodePath[] = [];
  // From the last one back, so the paths still to come stay valid.
  for (const path of [...targets].reverse()) {
    const old = nodeAt(slide, path);
    if (!old) continue;
    const same = only && contentPlace(slide, path, only);
    if (same) {
      if (isLocked(slide, same)) return 'locked';
      const shown = only.kind === 'image' ? drawn.picture(same) : null;
      next = updateNodeAt(shown ? keepPictureBox(next, same, shown) : next, same, (node) => withContentOf(node, only, slide.dir));
      selection.unshift(path);
      continue;
    }
    const place = drawn.place(path);
    if (!place) continue;
    const placed = replaceWith(next, path, fitInto(slide, copies, sizes, old, place.box), place);
    if (!placed) return 'misfit';
    next = placed.slide;
    selection = [...placed.paths, ...selection.map((at) => shifted(at, path, placed.paths.length - 1))];
  }
  return selection.length > 0 ? { slide: next, selection } : 'misfit';
}

/** Where `at` is once the element at `path` has become `added` more elements. */
function shifted(at: NodePath, path: NodePath, added: number): NodePath {
  const depth = path.length - 1;
  if (!added || at.length < path.length || !samePath(at.slice(0, depth), path.slice(0, depth)) || at[depth]! <= path[depth]!) return at;
  return at.map((index, i) => (i === depth ? index + added : index));
}

/** An empty picture box: a picture pasted or inserted with it selected fills it. */
export function isEmptyPictureBox(node: SlideNode | undefined): boolean {
  return node?.kind === 'image' && !node.src && !node.video && !node.notShown;
}

/** The slide has a box a picture was meant for. */
export const hasEmptyPictureBox = (slide: Slide): boolean => slide.children.some(isEmptyPictureBox);

/** A copy that can fill an empty picture box: one picture, not a clip or a drawing written out in the slide. */
export function fillsPictureBox(copies: readonly SlideNode[]): boolean {
  const [copy, ...more] = copies;
  return more.length === 0 && copy?.kind === 'image' && copy.src !== undefined && !copy.src.startsWith('data:image/svg+xml') && !copy.video;
}

/** What the editor's own clipboard holds. */
export type Copied = 'nothing' | 'elements' | 'slides';

/**
 * The menu row. It needs a copy made here first where there is no paste
 * shortcut to press afterwards.
 */
export function replaceRow(state: { copied: Copied; cellMenu: boolean; replaceable: number; canPressPaste: boolean }): { listed: boolean; needsCopy: boolean } {
  const listed = !state.cellMenu && state.copied !== 'slides' && state.replaceable > 0;
  return { listed, needsCopy: listed && state.copied === 'nothing' && !state.canPressPaste };
}

/** What the shortcut does: nothing (the browser gets it), say that everything is locked, or replace. A held key is only swallowed. */
export function replaceKey(state: { replaceable: number; allLocked: boolean; repeat: boolean }): 'pass' | 'swallow' | 'refuse' | 'replace' {
  if (state.replaceable === 0 && !state.allLocked) return 'pass';
  if (state.repeat) return 'swallow';
  return state.allLocked ? 'refuse' : 'replace';
}

/**
 * Text set in a font this computer lacks: its words are not edited before
 * someone has replaced the font or added its file. Other widths would move
 * every line under their caret.
 */

import { create } from 'zustand';
import { isTextual, nodeAt, nodeText, pathKey, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { stackAbove } from '../lib/font-use.ts';
import { missingAt, slideWithoutMissing, withoutMissing, type MissingFont } from '../lib/missing-fonts.ts';
import { isPhoneSized } from '../lib/present-start.ts';
import { useDeck } from '../state/deck.ts';
import { useView, type TextEdit } from '../state/view.ts';
import { missingNow } from './installed-fonts.ts';

/** What the dialog asks about. */
export interface FontQuestion extends MissingFont {
  path: NodePath;
  /** Goes on with what was being done, unless something changed meanwhile. */
  resume(): void;
}

export const useMissingFont = create<{ question: FontQuestion | null }>(() => ({ question: null }));

export const dropFontQuestion = (): void => useMissingFont.setState({ question: null });

const onPhone = (): boolean => typeof screen !== 'undefined' && isPhoneSized(screen);

const slideOnStage = (): Slide | undefined => useDeck.getState().slides[useView.getState().current ?? '']?.slide;

/** What must stay the same between the question and its answer. */
function standing(path: NodePath): string {
  const slide = slideOnStage();
  const node = slide && nodeAt(slide, path);
  return JSON.stringify([slide?.id, useView.getState().selection.map(pathKey), node ? nodeText(node) : null]);
}

/**
 * Asks about the missing font of an element of the slide on stage. False when
 * it has none; otherwise `next` runs once that font is out of the way, if the
 * slide, the selection and the element's words are still the same.
 */
export function askForMissingFont(path: NodePath, next: () => void): boolean {
  const slide = slideOnStage();
  const found = slide ? missingAt(slide, path, missingNow()) : null;
  if (!found) return false;
  const before = standing(path);
  const resume = (): void => {
    const now = slideOnStage();
    if (now && standing(path) === before && missingAt(now, path, missingNow())?.family !== found.family) next();
  };
  useMissingFont.setState({ question: { ...found, path, resume } });
  return true;
}

/** Starts typing in a text, after asking about a font it is missing. `ready` runs just before typing starts. */
export function openTextEdit(edit: TextEdit, ready?: () => void): void {
  const again = (): void => {
    if (!onPhone()) openTextEdit(edit, ready);
  };
  if (askForMissingFont(edit.path, again)) return;
  ready?.();
  useView.getState().startTextEdit(edit);
}

/** The path of the one text, or the one table, in the element at `path`; null when it holds none or several. */
function onlyOne(slide: Slide, path: NodePath, table: boolean): NodePath | null {
  const found: NodePath[] = [];
  const look = (node: SlideNode | undefined, at: NodePath): void => {
    if (!node) return;
    if (table ? node.kind === 'table' : isTextual(node)) found.push(at);
    else if (node.kind === 'box') node.children.forEach((child, i) => look(child, [...at, i]));
  };
  look(nodeAt(slide, path), path);
  return found.length === 1 ? found[0]! : null;
}

/**
 * Asks before one text or one table takes the place of another whose font is
 * missing. True when it asked: `again` then runs once the font is out of the
 * way, if the same elements are still selected on the same slide.
 */
export function askBeforeReplacing(paths: readonly NodePath[], incoming: readonly SlideNode[], again: () => void): boolean {
  const slide = slideOnStage();
  const only = incoming.length === 1 ? incoming[0]! : undefined;
  if (!slide || !only || !(isTextual(only) || only.kind === 'table')) return false;
  const missing = missingNow();
  const path = paths.map((at) => onlyOne(slide, at, only.kind === 'table')).find((at) => at && missingAt(slide, at, missing));
  return path ? askForMissingFont(path, again) : false;
}

/* -------------------------------------------------------------------------- */
/* What is added                                                               */
/* -------------------------------------------------------------------------- */

/** Elements about to be added to `slide`, set in fonts this computer has. */
export function drawableHere(nodes: readonly SlideNode[], slide: Slide): SlideNode[] {
  const missing = missingNow();
  return nodes.map((node) => withoutMissing(node, slide.style['font-family'], missing));
}

/** A slide about to be added, set in fonts this computer has. */
export const drawableSlide = (slide: Slide): Slide => slideWithoutMissing(slide, missingNow());

/** A shape's first words, which take a font this computer has. */
export function drawableLabel(typed: SlideNode | null, slide: Slide, path: NodePath): SlideNode | null {
  return typed && withoutMissing(typed, stackAbove(slide, path), missingNow());
}

/** Text styles of the selection that are written on other elements: the texts in selected boxes, a text's inner size wrapper. */

import { fontSizeChoices } from '@openartifactsai/ui';
import { noteFontSize, isLockedObject } from '@openartifactsai/design-core';
import { stepTypeSize } from '../lib/number-field.ts';
import { attributeValue, hasDynamicStyle, elementPath, resolveElement, styleMap, type HtmlElement, type StylePatch, type TemplateModel } from '@openartifactsai/dc';
import { contrastVerdict, isLargeText, type ContrastVerdict } from '../lib/contrast.ts';
import { boldWeights, cardTexts, MAX_CARD_TEXTS, sizerOf, textEdits, type StyleOf, type TextPlace } from '../lib/card-texts.ts';
import { shownStyle } from '../lib/css-vars.ts';
import { readingsDiffer, type PanelReading } from '../lib/mixed-panel.ts';
import { clipsToText } from '../lib/paint.ts';
import { hasTextControls } from '../lib/text-controls.ts';
import { useDocument } from '../state/document.ts';
import { useView, type ElementSelection } from '../state/view.ts';
import { templateOf } from './agent.ts';
import { edit, styleSelection } from './commands.ts';
import { boardApi } from './frames.ts';

/** One text as the text controls read it. A size set by an inner wrapper is read there. */
export interface TextReading extends TextPlace, PanelReading {
  inline: Record<string, string>;
  sources: Record<string, string>;
}

export interface TextTargets {
  board: string;
  model: TemplateModel;
  /** The texts are inside the selected boxes, not the selection itself. */
  boxes: boolean;
  places: TextReading[];
  aligned: HtmlElement[];
  /** More texts than a style reaches. */
  over: boolean;
}

function styleReader(board: string, model: TemplateModel): StyleOf {
  const api = boardApi(board);
  const read = new Map<HtmlElement, Record<string, string>>();
  return (element) => {
    let computed = read.get(element);
    if (!computed) read.set(element, (computed = api?.inspect(model.tidOf.get(element)!)?.computed ?? {}));
    return computed;
  };
}

/** `inBox`: a text reached through its box, where a fill clipped to the letters is left alone. */
function readText(board: string, model: TemplateModel, element: HtmlElement, inBox = false): TextReading {
  const api = boardApi(board);
  const sizer = sizerOf(element);
  const at = (one: HtmlElement) => {
    const inspection = api?.inspect(model.tidOf.get(one)!) ?? null;
    const inline = styleMap(attributeValue(one, 'style') ?? '');
    return { inline, computed: inspection?.computed ?? {}, rect: inspection?.rect ?? null, ...shownStyle(inline, inspection?.vars ?? {}) };
  };
  const own = at(element);
  if (sizer) {
    const size = at(sizer);
    for (const key of ['inline', 'computed', 'shown', 'sources'] as const) {
      const value = size[key]['font-size'];
      if (value === undefined) delete own[key]['font-size'];
      else own[key]['font-size'] = value;
    }
  }
  return { element, sizer, clipped: inBox && clipsToText(own.inline, own.computed), ...own };
}

/**
 * The elements the text controls of the selection stand for, or `null` when
 * that is simply the selection. `editing`: words are open for typing, and a
 * style there stays on the open text.
 */
export function textTargets(board: string, model: TemplateModel, items: readonly ElementSelection[], editing = false): TextTargets | null {
  const selected = items.flatMap(({ tid, path }) => resolveElement(model, tid, path) ?? []);
  if (!selected.length) return null;
  const styleOf = styleReader(board, model);
  const found = editing ? null : cardTexts(selected, styleOf);
  if (found) {
    return { board, model, boxes: true, places: found.texts.map((element) => readText(board, model, element, true)), aligned: found.aligned, over: found.over };
  }
  const texts = editing || selected.every((element) => hasTextControls(element, styleOf(element).display));
  if (!texts || !selected.some((element) => sizerOf(element))) return null;
  return { board, model, boxes: false, places: selected.map((element) => readText(board, model, element)), aligned: [], over: false };
}

/** The selected elements as texts, when all of them are texts and nothing is redirected. */
export function ownTexts(board: string, model: TemplateModel, items: readonly ElementSelection[]): TextTargets | null {
  const selected = items.flatMap(({ tid, path }) => resolveElement(model, tid, path) ?? []);
  const styleOf = styleReader(board, model);
  if (!selected.length || !selected.every((element) => hasTextControls(element, styleOf(element).display))) return null;
  return { board, model, boxes: false, places: selected.map((element) => readText(board, model, element)), aligned: [], over: false };
}

/** How well the texts read on what is behind them, as one verdict. */
export function textContrast(targets: TextTargets): ContrastVerdict | null {
  const api = boardApi(targets.board);
  return contrastVerdict(
    targets.places.map((place) => {
      const behind = api?.backdrop(targets.model.tidOf.get(place.element)!);
      const ink = place.computed.color;
      if (!behind || !ink || clipsToText(place.inline, place.computed)) return null;
      return { ink, behind, large: isLargeText(Number.parseFloat(place.computed['font-size'] ?? '0'), Number(place.computed['font-weight'] ?? 400)) };
    }),
  );
}

/** Whether the texts differ in `props`. Past the cap their font and size count as differing. */
export function textsDiffer(targets: TextTargets, ...props: string[]): boolean {
  if (targets.places.length >= MAX_CARD_TEXTS && props.some((prop) => prop === 'font-family' || prop === 'font-size')) return true;
  return readingsDiffer(targets.places, props);
}

const addressOf = (targets: TextTargets, element: HtmlElement) => ({ tid: targets.model.tidOf.get(element)!, path: elementPath(targets.model, element) });

/** Writes a text style on the texts, as one undo step. Returns whether there was a text to take it. */
export function styleTexts(targets: TextTargets, patch: StylePatch, options: { coalesce?: string; fontFaces?: string[]; attrs?: Record<string, string | null> } = {}): boolean {
  const { fontFaces, attrs, ...rest } = options;
  const edits = textEdits(patch, targets.places, targets.aligned);
  if (!edits.length) return false;
  // Added fonts travel with a `style` change: every text takes the same family.
  if (fontFaces?.length || attrs) {
    edit(targets.board, { kind: 'style', targets: targets.places.map((place) => addressOf(targets, place.element)), patch, ...(fontFaces?.length ? { fontFaces } : {}), ...(attrs ? { attrs } : {}) }, rest);
  } else {
    edit(targets.board, { kind: 'styles', edits: edits.map((one) => ({ target: addressOf(targets, one.element), patch: one.patch })) }, rest);
  }
  return true;
}

/** Aligns the selection's words as the toolbar does: the texts in selected boxes, or the selection itself. */
export function alignSelection(align: string): void {
  const patch = { 'text-align': align };
  const { selection } = useView.getState();
  const source = selection.kind === 'elements' ? useDocument.getState().boards[selection.board]?.source : undefined;
  if (selection.kind === 'elements' && source) {
    const targets = textTargets(selection.board, templateOf(source), selection.items);
    if (targets && styleTexts(targets, patch)) return;
  }
  styleSelection(patch);
}

const weightOf = (place: TextReading) => place.inline['font-weight'] ?? place.computed['font-weight'] ?? '400';

/** Whether every text is bold. */
export const allBold = (targets: TextTargets): boolean => boldWeights(targets.places.map(weightOf)).every((weight) => weight === '400');

/** Bold on the texts: all to regular when all are bold, else the rest to bold. Nothing past the cap. */
export function boldTexts(targets: TextTargets): void {
  if (targets.over) return;
  const weights = boldWeights(targets.places.map(weightOf));
  const edits = targets.places.flatMap((place, index) => {
    const weight = weights[index];
    return weight ? [{ target: addressOf(targets, place.element), patch: { 'font-weight': weight } }] : [];
  });
  if (edits.length) edit(targets.board, { kind: 'styles', edits });
}

/**
 * Bold for the selected elements: their own words, or the texts in selected
 * boxes. Returns `false` when the selection has no text to bold. `held`: the
 * key repeats, and only the first press counts.
 */
export function toggleBoldSelection(held = false): boolean {
  const { selection } = useView.getState();
  if (selection.kind !== 'elements' || useDocument.getState().readOnly) return false;
  const source = useDocument.getState().boards[selection.board]?.source;
  if (!source) return false;
  const model = templateOf(source);
  const targets = textTargets(selection.board, model, selection.items) ?? ownTexts(selection.board, model, selection.items);
  if (!targets) return false;
  if (!held) boldTexts(targets);
  return true;
}

/** Move each selected text through the type scale, respecting a size on an inner span. */
export function stepSelectedText(direction: -1 | 1): boolean {
  const { selection, textEdit, noteEdit } = useView.getState();
  const doc = useDocument.getState();
  if (doc.readOnly || textEdit || noteEdit) return false;
  const choices = fontSizeChoices(undefined);
  if (selection.kind === 'objects' && !selection.boards.length && selection.notes.length === 1) {
    const id = selection.notes[0]!;
    const note = doc.canvas.notes[id];
    if (!note || isLockedObject(note) || (note.kind && !['sticky', 'title1', 'rect', 'oval'].includes(note.kind))) return false;
    const old = noteFontSize(note.size, note.kind);
    const size = stepTypeSize(old, direction, choices, 8, 400);
    if (size !== old) doc.updateCanvas(canvas => ({ ...canvas, notes: { ...canvas.notes, [id]: { ...note, size } } }));
    return true;
  }
  if (selection.kind !== 'elements') return false;
  const { board, items } = selection;
  const source = doc.boards[board]?.source;
  if (!source) return false;
  const model = templateOf(source);
  const targets = textTargets(board, model, items) ?? ownTexts(board, model, items);
  if (!targets || targets.over) return false;
  const edits = targets.places.flatMap(place => {
    const node = place.sizer ?? place.element;
    if (hasDynamicStyle(node)) return [];
    const inline = place.inline['font-size'];
    const value = inline?.endsWith('px') ? inline : place.computed['font-size'];
    const old = Number.parseFloat(value ?? '');
    if (!Number.isFinite(old)) return [];
    const size = stepTypeSize(old, direction, choices, 1, 400);
    return old === size ? [] : [{ target: addressOf(targets, node), patch: { 'font-size': size + 'px' } }];
  });
  if (edits.length) edit(board, { kind: 'styles', edits });
  return true;
}

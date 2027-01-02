/** Mirroring the drawn things of the canvas (shapes, lines, arrows, pen strokes, pictures) where they are. */

import type { CanvasNote } from '@openartifactsai/design-core';
import { uiText } from '../i18n/locale.ts';
import { readNodes } from './bezier.ts';
import { noteBounds } from './notes.ts';

export type FlipAxis = 'x' | 'y';

/** Why a selected note could not be mirrored. */
export type FlipRefused = 'note' | 'link' | 'path';

export const ANNOTATION_FLIP_REFUSALS: Record<FlipRefused, { alone: string; rest: string }> = {
  note: { alone: uiText('Notes and titles can\u2019t be flipped.'), rest: uiText('Couldn\u2019t flip notes and titles. The rest flipped.') },
  link: { alone: uiText('Link cards can\u2019t be flipped.'), rest: uiText('Couldn\u2019t flip link cards. The rest flipped.') },
  path: {
    alone: uiText('This drawing\u2019s saved path couldn\u2019t be read, so it can\u2019t be flipped.'),
    rest: uiText('Couldn\u2019t flip a drawing whose saved path couldn\u2019t be read. The rest flipped.'),
  },
};

export const ARTBOARD_FLIP_REFUSAL = uiText('Artboards can\u2019t be flipped. Select what is inside one.');
export const FLIP_CHANGES_NOTHING = uiText('Flipping this way wouldn\u2019t change it');

/** A note after mirroring; `null` when mirroring leaves it as it is (a section always is). */
export type NoteFlip = { note: CanvasNote } | { refused: FlipRefused } | null;

const hundredths = (value: number): number => Math.round(value * 100) / 100;

/** A turn mirrors to its opposite, in whole degrees from -179 to 180. */
function mirroredTurn(rotate: number): number {
  const turn = ((Math.round(-rotate) % 360) + 360) % 360;
  return turn > 180 ? turn - 360 : turn;
}

function withTurn(note: CanvasNote): CanvasNote {
  if (!note.rotate) return note;
  const rotate = mirroredTurn(note.rotate);
  if (rotate) return { ...note, rotate };
  const { rotate: _upright, ...rest } = note;
  return rest;
}

/** A line, arrow or stroke with its points mirrored about the middle of what it draws. */
function flipPath(note: CanvasNote, axis: FlipAxis): NoteFlip {
  const points = note.points;
  if (!points?.length) return { refused: 'path' };
  const index = axis === 'x' ? 0 : 1;
  const bent = note.kind !== 'pen' && note.bendV !== undefined;
  let sum: number;
  if (bent) {
    // The curve reaches past its ends: mirror about what is drawn, so it stays put.
    const bounds = noteBounds(note);
    sum = axis === 'x' ? 2 * (bounds.x - note.x) + bounds.w : 2 * (bounds.y - note.y) + bounds.h;
  } else {
    const values = points.map((point) => point[index]);
    sum = Math.min(...values) + Math.max(...values);
  }
  const mirrored = points.map(([x, y]): [number, number] => (axis === 'x' ? [hundredths(sum - x), y] : [x, hundredths(sum - y)]));
  const turned = withTurn(note);
  const unmoved = mirrored.every((point, i) => point[0] === points[i]![0] && point[1] === points[i]![1]);
  if (unmoved && !(bent && note.bendV) && turned.rotate === note.rotate) return null;
  const next: CanvasNote = { ...turned, points: mirrored };
  if (bent) next.bendV = note.bendV ? -note.bendV : 0;
  const nodes = readNodes(note.nodes);
  if (nodes) {
    const across = (handle: [number, number]): [number, number] => (axis === 'x' ? [-handle[0], handle[1]] : [handle[0], -handle[1]]);
    next.nodes = nodes.map((node) => ({
      x: axis === 'x' ? hundredths(sum - node.x) : node.x,
      y: axis === 'y' ? hundredths(sum - node.y) : node.y,
      ...(node.in ? { in: across(node.in) } : {}),
      ...(node.out ? { out: across(node.out) } : {}),
    }));
  }
  return { note: next };
}

export function flipAnnotation(note: CanvasNote, axis: FlipAxis): NoteFlip {
  switch (note.kind) {
    case 'section':
      return null;
    case 'link':
      return { refused: 'link' };
    case 'pen':
    case 'line':
    case 'arrow':
      return flipPath(note, axis);
    case 'rect':
    case 'oval':
    case 'image': {
      const key = axis === 'x' ? 'flipX' : 'flipY';
      const next = withTurn({ ...note });
      if (note[key]) delete next[key];
      else next[key] = true;
      return { note: next };
    }
    default:
      return { refused: 'note' };
  }
}

const DRAWN: ReadonlySet<string> = new Set(['rect', 'oval', 'line', 'arrow', 'pen', 'image']);

/** Whether any of these notes is something drawn, which can be mirrored. */
export const hasDrawing = (notes: Readonly<Record<string, CanvasNote>>, ids: readonly string[]): boolean => ids.some((id) => DRAWN.has(notes[id]?.kind ?? ''));

export interface AnnotationFlips {
  notes: [id: string, note: CanvasNote][];
  /** The first reason a note could not be mirrored. */
  refused: FlipRefused | null;
  /** Nothing was refused, but mirroring would change none of them. */
  unchanged: boolean;
}

export function flipAnnotations(notes: readonly (readonly [string, CanvasNote])[], axis: FlipAxis): AnnotationFlips {
  const out: AnnotationFlips = { notes: [], refused: null, unchanged: false };
  for (const [id, note] of notes) {
    const flip = flipAnnotation(note, axis);
    if (!flip) continue;
    if ('refused' in flip) out.refused ??= flip.refused;
    else out.notes.push([id, flip.note]);
  }
  out.unchanged = notes.length > 0 && !out.notes.length && !out.refused;
  return out;
}

/**
 * Transient state of a gesture on the stage: the slide as it would be if
 * the gesture ended now, snap guides, the marquee and the shape being
 * drawn, and the keys held over the stage (Space to pan, Alt to measure).
 * Nothing here is saved; a gesture commits through the commands.
 */

import { create } from 'zustand';
import type { NodePath, Rect, Slide } from '@openartifactsai/slides-core';
import type { Tool } from '../../state/view.ts';
import type { Gap } from '../../lib/distances.ts';
import type { TableTarget } from '../../lib/table-target.ts';
import type { ShownLook } from '../../services/theme/look-plan.ts';

/** A move preview: the moving elements are drawn shifted by (dx, dy). */
export interface MovePreview {
  keys: string[];
  dx: number;
  dy: number;
}

/** Where a dragged child of a row, a column or a grid lands: its container and its place there. */
export interface DropPlace {
  host: Rect;
  slot: Rect | null;
  /** The children stand side by side, so the mark in the place is upright. */
  upright: boolean;
}

/** A shape being drawn by a draw tool. */
export interface DrawPreview {
  tool: Exclude<Tool, 'select'>;
  /** Start and current point (lines and connectors draw between them). */
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** An artifact card dragged over the slide list: the gap a drop puts it in, and where the pointer is. */
export interface CarryPreview {
  href: string;
  gap: number;
  x: number;
  y: number;
}

interface StageGestureState {
  /** The slide with the gesture applied (resize, rotate, crop, endpoints). */
  draft: { slideId: string; slide: Slide } | null;
  move: MovePreview | null;
  guides: { x: number[]; y: number[] } | null;
  /** Equal gaps a moving element stands between. */
  gaps: Gap[] | null;
  drop: DropPlace | null;
  marquee: Rect | null;
  draw: DrawPreview | null;
  carry: CarryPreview | null;
  /** A slide shown in a look the pointer rests on (look-preview.ts). */
  look: ShownLook | null;
  /** The element under the pointer (hover outline). */
  hover: NodePath | null;
  /** The pointer is over the slide itself (not the stage around it). */
  pointerOnSlide: boolean;
  /** Alt (Option) is held: distances from the selection show. */
  altHeld: boolean;
  /** Distances are drawn on the stage right now. */
  measuring: boolean;
  /** Space is held: a press on the stage drags it instead of selecting. */
  spaceHeld: boolean;
  /** The stage is being dragged to scroll it. */
  panning: boolean;
  /** Where the stage was last pressed or right-clicked, client px (null before that). */
  pressedAt: { x: number; y: number } | null;
  /** The table cell an open context menu's row and column commands act on (outlined while it stays put). */
  menuCell: TableTarget | null;
  /** Bumped whenever the overlay should re-measure (fonts, images, resizes). */
  layoutTick: number;
  set(patch: Partial<Omit<StageGestureState, 'set' | 'reset' | 'relayout'>>): void;
  /** Ends any gesture preview. */
  reset(): void;
  relayout(): void;
}

const AT_REST = {
  draft: null, move: null, guides: null, gaps: null, drop: null, marquee: null, draw: null, carry: null, look: null, hover: null, pressedAt: null, menuCell: null,
  pointerOnSlide: false, altHeld: false, measuring: false, spaceHeld: false, panning: false,
  layoutTick: 0,
};

/** The stage gesture store. */
export const useStageGesture = create<StageGestureState>()((set, get) => ({
  ...AT_REST,
  set(patch) {
    set(patch);
  },
  reset() {
    set({ draft: null, move: null, guides: null, gaps: null, drop: null, marquee: null, draw: null, carry: null });
  },
  relayout() {
    set({ layoutTick: get().layoutTick + 1 });
  },
}));

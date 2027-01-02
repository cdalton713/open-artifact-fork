/**
 * The grid of every slide in a show: which keys move through it or pick,
 * the tile above or below another, and what each tile is called.
 */

import { slideTitle, type Slide } from '@openartifactsai/slides-core';
import type { BuildPhase, BuildPhases } from '../render/SlideView.tsx';
import { pagerText } from './inline-view.ts';

/** Where a tile starts on screen: its reading-side edge and its top, px. */
export interface TileCorner {
  x: number;
  y: number;
}

/** What a key does in the grid: go to a tile, pick the one it is on, or nothing (null leaves it to the show). */
export type GridKeyAction = { tile: number } | 'pick' | 'stay' | null;

/** The fields of a keydown read here. */
export interface GridKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The nearest tile in the rows above (-1) or below (1); undefined at the edge. */
export function tileAcrossRows(corners: readonly TileCorner[], from: number, rows: 1 | -1): number | undefined {
  const start = corners[from];
  if (!start) return undefined;
  let nearest: number | undefined;
  let least = Infinity;
  corners.forEach(({ x, y }, tile) => {
    const down = (y - start.y) * rows;
    if (down < 1) return;
    // A closer row always wins over a closer column.
    const far = down * 1000 + Math.abs(x - start.x);
    if (far >= least) return;
    least = far;
    nearest = tile;
  });
  return nearest;
}

/** What `event` does with the grid at tile `at`; `corners` are read only for the up and down arrows. */
export function gridKey(event: GridKey, at: number, count: number, corners: () => readonly TileCorner[]): GridKeyAction {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const target = (): number | undefined => {
    switch (event.key) {
      case 'Home':
        return 0;
      case 'End':
        return count - 1;
      case 'ArrowLeft':
        return at - 1;
      case 'ArrowRight':
        return at + 1;
      case 'ArrowUp':
        return tileAcrossRows(corners(), at, -1);
      default:
        return tileAcrossRows(corners(), at, 1);
    }
  };
  if (event.key === 'Enter' || event.key === ' ') return 'pick';
  if (!['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return null;
  const tile = target();
  return tile === undefined || tile < 0 || tile >= count || tile === at ? 'stay' : { tile };
}

/** A tile's words: under it, and for a screen reader. `number` and `last` count the whole deck. */
export function tileText(slide: Slide, number: number, last: number): { name: string; title: string | undefined } {
  const title = slideTitle(slide);
  return { name: pagerText(number - 1, last, title).announcement, title };
}

/** The slide as its builds leave it on screen, for the current tile's words. An object that comes in part by part is there from its first part. */
export function slideOnScreen(slide: Slide, phases: BuildPhases): Slide {
  const isAway = (phase: BuildPhase | undefined): boolean => phase === 'before' || phase === 'gone';
  const away = (child: number): boolean => {
    const state = phases.get(child);
    if (typeof state !== 'object') return isAway(state);
    return isAway(state.whole) || [...state.parts.values()].every(isAway);
  };
  return { ...slide, children: slide.children.filter((_, child) => !away(child)) };
}

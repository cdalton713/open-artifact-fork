/**
 * Where everything sits in the Canvas view, in world units (canvas pixels at
 * 100%): each outline section's label on the left, then its slides, wrapped
 * into as many rows as they need.
 *
 * The DOM board places its elements with these numbers. The engine board
 * (CanvasEngineBoard.tsx) also hit-tests, finds drop gaps and culls with
 * them, since it has no tile elements to measure. Pure, so it is unit-tested
 * directly.
 */

import type { SectionEntry, SectionGroup } from '@openartifactsai/slides-core';

/** Width of one slide tile. */
export const TILE_W = 480;
/** Height of the caption line under a slide (its number and title). */
export const CAPTION_H = 28;
/** Space between tiles in a row. */
export const GAP_X = 48;
/** Space between rows. */
export const GAP_Y = 96;
/** Width of the label column on the left of each row. */
export const LABEL_W = 320;
/** Slides in a row, unless a deck with sections shows larger with more. */
export const ROW_SLIDES = 6;
/** The view a deck is fitted into is taken to be this many times wider than tall. */
const VIEW_ASPECT = 2;

/** A rectangle in world units. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One slide on the canvas: `x, y, w, h` is the slide itself, the caption is below it. */
export interface TileBox extends Box {
  id: string;
  /** Place in the deck order (0-based). */
  index: number;
  /** Row it sits in. */
  row: number;
}

/** One row of slides: a section (or the opening run), or the next part of one that wrapped. */
export interface RowBox {
  row: number;
  /** Place of its section in the outline (0-based). */
  group: number;
  /** A further row of the section above: it has no label of its own. */
  continuation: boolean;
  /** The section, or null for the opening run. */
  section: SectionEntry | null;
  /** Section key, or null for the opening run. */
  key: string | null;
  /** Top of the row's tiles. */
  top: number;
  /** Deck index of its first slide. */
  first: number;
  /** The slides in this row. */
  ids: readonly string[];
  /** Every slide of its section. */
  run: readonly string[];
  /** The "drop slides here" box of an empty section, else null. */
  empty: Box | null;
}

/** The whole canvas. */
export interface CanvasLayout {
  tiles: TileBox[];
  byId: ReadonlyMap<string, TileBox>;
  rows: RowBox[];
  /** Slide height of a tile (16:9 or 4:3). */
  slideH: number;
  /** Tile height: the slide plus its caption. */
  tileH: number;
  width: number;
  height: number;
}

/** Rows a section takes; an empty one keeps a row for its drop box. */
const rowsOf = (group: SectionGroup, columns: number): number => Math.max(1, Math.ceil(group.ids.length / columns));

/**
 * How many slides go in a row: with sections, the number that lets the whole
 * deck show largest, as short sections waste the width of a wide row. The view
 * asks once when it opens, so slides do not move to other rows while editing.
 */
export function rowSlides(groups: readonly SectionGroup[], slideWidth: number, slideHeight: number): number {
  if (groups.every((group) => group.section === null)) return ROW_SLIDES;
  const pitch = (TILE_W * slideHeight) / slideWidth + CAPTION_H + GAP_Y;
  const extent = (columns: number): number =>
    Math.max((columns * (TILE_W + GAP_X)) / VIEW_ASPECT, groups.reduce((rows, group) => rows + rowsOf(group, columns), 0) * pitch);
  const longest = Math.max(...groups.map((group) => group.ids.length));
  let best = ROW_SLIDES;
  for (let columns = ROW_SLIDES + 1; columns <= longest; columns++) if (extent(columns) < extent(best)) best = columns;
  return best;
}

/** Lays out the outline for slides of `slideWidth` × `slideHeight`, `columns` to a row. */
export function canvasLayout(groups: readonly SectionGroup[], slideWidth: number, slideHeight: number, columns = ROW_SLIDES): CanvasLayout {
  const slideH = (TILE_W * slideHeight) / slideWidth;
  const tileH = slideH + CAPTION_H;
  const tiles: TileBox[] = [];
  const byId = new Map<string, TileBox>();
  const rows: RowBox[] = [];
  groups.forEach(({ section, ids: run }, group) => {
    for (let part = 0; part < rowsOf({ section, ids: run }, columns); part++) {
      const row = rows.length;
      const top = row * (tileH + GAP_Y);
      const ids = run.slice(part * columns, (part + 1) * columns);
      rows.push({
        row,
        group,
        continuation: part > 0,
        section,
        key: section?.key ?? null,
        top,
        first: tiles.length,
        ids,
        run,
        empty: run.length === 0 ? { x: LABEL_W, y: top, w: TILE_W, h: slideH } : null,
      });
      ids.forEach((id, i) => {
        const tile: TileBox = { id, index: tiles.length, row, x: LABEL_W + i * (TILE_W + GAP_X), y: top, w: TILE_W, h: slideH };
        tiles.push(tile);
        byId.set(id, tile);
      });
    }
  });
  const widest = Math.max(1, ...rows.map((row) => row.ids.length));
  return {
    tiles,
    byId,
    rows,
    slideH,
    tileH,
    width: LABEL_W + widest * TILE_W + (widest - 1) * GAP_X,
    height: Math.max(1, rows.length) * (tileH + GAP_Y) - GAP_Y,
  };
}

/** One section's extent, all its rows together. */
export interface GroupBox {
  /** Its first row, the one with the label. */
  head: RowBox;
  rows: readonly RowBox[];
  top: number;
  height: number;
}

/** The sections (and the opening run), top to bottom. */
export function groupBoxes(layout: CanvasLayout): GroupBox[] {
  const heads = layout.rows.filter((row) => !row.continuation);
  return heads.map((head, i) => {
    const rows = layout.rows.slice(head.row, heads[i + 1]?.row);
    return { head, rows, top: head.top, height: (rows.length - 1) * (layout.tileH + GAP_Y) + layout.tileH };
  });
}

/** Where the line for a section dropped before the section at `gap` goes; past the last one it is under the deck. */
export function sectionLineY(layout: CanvasLayout, gap: number): number {
  const next = layout.rows.find((row) => row.group === gap);
  return (next ? next.top : layout.height + GAP_Y) - GAP_Y / 2;
}

const inside = (b: Box, x: number, y: number): boolean => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;

/** The row whose band (tiles and the half gaps around them) holds world y, clamped to the first and last rows. */
function rowAt(layout: CanvasLayout, y: number): RowBox | undefined {
  const pitch = layout.tileH + GAP_Y;
  const n = Math.floor((y + GAP_Y / 2) / pitch);
  return layout.rows[Math.min(layout.rows.length - 1, Math.max(0, n))];
}

/** The slide at a world point, and whether the point is on its caption rather than the slide. */
export function tileAt(layout: CanvasLayout, x: number, y: number): { tile: TileBox; caption: boolean } | null {
  const row = rowAt(layout, y);
  if (!row || !row.ids.length) return null;
  const i = Math.floor((x - LABEL_W) / (TILE_W + GAP_X));
  const id = row.ids[i];
  const tile = id === undefined ? undefined : layout.byId.get(id);
  if (!tile) return null;
  if (inside(tile, x, y)) return { tile, caption: false };
  if (inside({ x: tile.x, y: tile.y + tile.h, w: tile.w, h: CAPTION_H }, x, y)) return { tile, caption: true };
  return null;
}

/** The empty section whose drop box holds a world point, or null. */
export function emptySectionAt(layout: CanvasLayout, x: number, y: number): string | null {
  for (const row of layout.rows) if (row.empty && row.key && inside(row.empty, x, y)) return row.key;
  return null;
}

/**
 * The drop gap (index into the deck order) for a world point: next to the
 * nearest tile, rows weighing more than columns, on the side of its middle
 * the point is on. As the grid's `gapAt` (useSlideDrag.ts) does with tile
 * elements.
 */
export function dropGapAt(layout: CanvasLayout, x: number, y: number): number {
  let best: TileBox | null = null;
  let bestD = Infinity;
  for (const tile of layout.tiles) {
    const bottom = tile.y + layout.tileH;
    const dx = x < tile.x ? tile.x - x : x > tile.x + tile.w ? x - tile.x - tile.w : 0;
    const dy = y < tile.y ? tile.y - y : y > bottom ? y - bottom : 0;
    const d = dy * 4 + dx;
    if (d < bestD) {
      best = tile;
      bestD = d;
    }
  }
  if (!best) return 0;
  return best.index + (x > best.x + best.w / 2 ? 1 : 0);
}

/**
 * Where the insertion lines for a drop gap go: left of the slide at `gap`,
 * and right of the slide before it when that one ends its row (a gap between
 * rows shows on both, as the DOM board draws it).
 */
export function dropLineBoxes(layout: CanvasLayout, gap: number): Box[] {
  const out: Box[] = [];
  const before = layout.tiles[gap];
  const after = layout.tiles[gap - 1];
  if (before) out.push({ x: before.x - GAP_X / 2 - 2, y: before.y, w: 4, h: layout.tileH });
  if (after && (!before || before.row !== after.row)) out.push({ x: after.x + after.w + GAP_X / 2 - 2, y: after.y, w: 4, h: layout.tileH });
  return out;
}

/** Tiles (slide and caption) meeting a world rectangle. */
export function tilesIn(layout: CanvasLayout, view: Box): TileBox[] {
  const out: TileBox[] = [];
  for (const tile of layout.tiles) {
    if (tile.x < view.x + view.w && tile.x + tile.w > view.x && tile.y < view.y + view.h && tile.y + layout.tileH > view.y) out.push(tile);
  }
  return out;
}

/** True when a slide lies wholly inside a world rectangle. */
export function showsWhole(view: Box, tile: Box): boolean {
  return tile.x >= view.x && tile.y >= view.y && tile.x + tile.w <= view.x + view.w && tile.y + tile.h <= view.y + view.h;
}

/** A world rectangle grown by `fraction` of its size on every side. */
export function grow(box: Box, fraction: number): Box {
  return { x: box.x - box.w * fraction, y: box.y - box.h * fraction, w: box.w * (1 + fraction * 2), h: box.h * (1 + fraction * 2) };
}

/** Extents of the selected tiles, ignoring slides that have left since selection. */
export function tileBounds(layout: CanvasLayout, selected: readonly string[]): Box | null {
  const tiles = selected.flatMap((id) => layout.byId.get(id) ?? []);
  if (!tiles.length) return null;
  const x = Math.min(...tiles.map((t) => t.x));
  const y = Math.min(...tiles.map((t) => t.y));
  const w = Math.max(...tiles.map((t) => t.x + t.w)) - x;
  const h = Math.max(...tiles.map((t) => t.y + t.h)) - y;
  return { x, y, w, h };
}

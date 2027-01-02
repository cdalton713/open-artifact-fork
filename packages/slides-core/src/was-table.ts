/**
 * Grids that were tables (`data-was-table`): where each cell stands, the
 * paint that hides the seams between equal cells, and deleting cells without
 * pulling the ones after them out of their columns.
 */

import { toRgba } from './css/color.ts';
import { formatTracks, parseBackground, parseTracks, splitTopLevel } from './css/values.ts';
import { removeMembers, type DrawnRect } from './group-frame.ts';
import { samePath, type NodePath } from './ids.ts';
import { isPinned, type BoxNode, type Slide, type SlideNode, type StyleMap, type TextNode } from './model.ts';

/** How far a cell's color runs under the cell beside it, in px. */
const SEAM_REACH = 10;

/** The first row and column of a cell, and how many it takes of each. */
interface CellSpot {
  row: number;
  column: number;
  down: number;
  across: number;
}

const spanOf = (value: string | undefined): number => Number(/^span (\d+)$/.exec(value ?? '')?.[1] ?? 1);

function trackList(value: string | undefined) {
  const tracks = value ? parseTracks(value) : undefined;
  return tracks?.ok ? tracks.value : [];
}

/** Where the browser puts each child of a grid of `columns`; null for a pinned one, which takes no place. */
function cellSpots(grid: BoxNode, columns: number): Array<CellSpot | null> {
  const taken = new Set<number>();
  let place = 0;
  return grid.children.map((cell) => {
    if (isPinned(cell)) return null;
    const across = Math.min(columns, spanOf(cell.style['grid-column']));
    const down = spanOf(cell.style['grid-row']);
    const places = (from: number): number[] => Array.from({ length: across }, (_, i) => from + i);
    while ((place % columns) + across > columns || places(place).some((at) => taken.has(at))) place += 1;
    for (let r = 0; r < down; r += 1) for (const at of places(place + r * columns)) taken.add(at);
    const spot = { row: Math.floor(place / columns), column: place % columns, down, across };
    place += across;
    return spot;
  });
}

/* -------------------------------------------------------------------------- */
/* Seams                                                                       */
/* -------------------------------------------------------------------------- */

const SELF_PLACED = ['opacity', 'transform', 'max-width', 'max-height', 'align-self', 'justify-self', 'margin'] as const;

/** The one opaque color a plain cell is filled with. */
function flatFill(cell: SlideNode): string | null {
  if (cell.kind !== 'box' || cell.style.display === 'grid' || cell.buildIn || cell.buildOut || cell.timing || !cell.style.background) return null;
  if (SELF_PLACED.some((property) => cell.style[property] !== undefined && !(property === 'opacity' && Number(cell.style.opacity) === 1))) return null;
  const fill = parseBackground(cell.style.background);
  if (!fill.ok || fill.value.gradient || fill.value.image || !fill.value.color) return null;
  return toRgba(fill.value.color)?.a === 1 ? fill.value.color : null;
}

/** Corners are counted as `border-radius` lists them: top left, top right, bottom right, bottom left. */
function square(style: StyleMap, corners: readonly [number, number]): boolean {
  const radii = splitTopLevel(style['border-radius'] ?? '0', 'space');
  return corners.every((corner) => Number.parseFloat(radii[corner] ?? radii[corner % 2] ?? radii[0]!) === 0);
}

/**
 * The shadows that carry each child's color over the seam to an equal
 * neighbor, so the background does not show between them at a fractional
 * zoom. For drawing only: undefined where a child needs none.
 */
export function seamShadows(grid: BoxNode, rtl = false): Array<string | undefined> {
  const columns = trackList(grid.style['grid-template-columns']).length;
  if (!grid.wasTable || columns === 0) return grid.children.map(() => undefined);
  const spots = cellSpots(grid, columns);
  const starts = new Map(spots.flatMap((spot, i) => (spot ? [[spot.row * columns + spot.column, i] as const] : [])));
  const [rowGap, columnGap = rowGap] = splitTopLevel(grid.style.gap ?? '0', 'space').map((gap) => Number.parseFloat(gap));
  const [startCorners, endCorners]: Array<[number, number]> = rtl ? [[1, 2], [0, 3]] : [[0, 3], [1, 2]];
  return grid.children.map((cell, i) => {
    const spot = spots[i];
    const fill = spot ? flatFill(cell) : null;
    if (!spot || !fill) return undefined;
    const meets = (row: number, column: number, side: 'down' | 'across', mine: [number, number], theirs: [number, number]): boolean => {
      const next = column < columns ? starts.get(row * columns + column) : undefined;
      return next !== undefined && spots[next]![side] === spot[side] && flatFill(grid.children[next]!) === fill
        && square(cell.style, mine) && square(grid.children[next]!.style, theirs);
    };
    const shadows = [
      ...(columnGap === 0 && meets(spot.row, spot.column + spot.across, 'down', endCorners!, startCorners!) ? [`${rtl ? -SEAM_REACH : SEAM_REACH}px 0`] : []),
      ...(rowGap === 0 && meets(spot.row + spot.down, spot.column, 'across', [2, 3], [0, 1]) ? [`0 ${SEAM_REACH}px`] : []),
    ];
    return shadows.length ? shadows.map((offset) => `${offset} 0 -1px ${fill}`).join(', ') : undefined;
  });
}

/* -------------------------------------------------------------------------- */
/* Deleting cells                                                              */
/* -------------------------------------------------------------------------- */

const isPainted = (style: StyleMap): boolean => Object.keys(style).some((property) => /^(?:background|border(?!-radius)|box-shadow)/.test(property));

function firstWords(cell: SlideNode): TextNode | undefined {
  if (cell.kind === 'text') return cell;
  if (cell.kind !== 'box') return undefined;
  for (const child of cell.children) {
    const words = isPainted(child.style) ? undefined : firstWords(child);
    if (words) return words;
  }
  return undefined;
}

/** The cell with nothing in it but a line to type on, which looks like the words it had. */
function emptied(cell: SlideNode, like: TextNode | undefined): SlideNode {
  const own = firstWords(cell);
  const words = own ?? like;
  const line: TextNode | undefined = words && {
    kind: 'text',
    tag: words.tag,
    style: words.style,
    runs: [],
    ...(words.dir && { dir: words.dir }),
    ...(words.lang && { lang: words.lang }),
    ...(own?.origin !== undefined && { origin: own.origin }),
  };
  if (cell.kind === 'text') return { ...line!, ...(cell.id && { id: cell.id }) };
  const placed: StyleMap = {};
  for (const property of ['grid-column', 'grid-row'] as const) if (cell.style[property]) placed[property] = cell.style[property];
  if (cell.kind !== 'box') return { kind: 'box', style: placed, children: line ? [line] : [] };
  const { link: _link, buildIn: _in, buildOut: _out, timing: _timing, ...box } = cell;
  return { ...box, children: line ? [line] : [] };
}

/** The grid without the cells marked in `gone`; null when its cells do not fill its columns. */
function takeCells(grid: BoxNode, gone: readonly boolean[]): BoxNode | null {
  const tracks = trackList(grid.style['grid-template-columns']);
  const spots = tracks.length ? cellSpots(grid, tracks.length) : [];
  const area = spots.reduce((sum, spot) => sum + (spot ? spot.down * spot.across : 0), 0);
  if (!tracks.length || area % tracks.length !== 0) return null;

  const cells = grid.children.map((node, i) => {
    const spot = spots[i];
    const lines = (from: number, count: number): number[] => Array.from({ length: count }, (_, n) => from + n);
    return {
      node,
      gone: gone[i]!,
      blank: node.kind === 'box' && node.children.length === 0 && !isPainted(node.style),
      rows: spot ? lines(spot.row, spot.down) : [],
      columns: spot ? lines(spot.column, spot.across) : [],
    };
  });
  const taken = cells.filter((cell) => cell.gone);
  const kept = cells.filter((cell) => !cell.gone && !cell.blank && cell.rows.length > 0);

  const rows = new Set(taken.flatMap((cell) => cell.rows));
  for (const cell of kept) for (const row of cell.rows) rows.delete(row);
  // A cell that reaches past the rows that go keeps all of its own.
  for (let size = -1; size !== rows.size; ) {
    size = rows.size;
    for (const cell of cells) if (cell.rows.some((row) => !rows.has(row))) for (const row of cell.rows) rows.delete(row);
  }
  const columns = new Set(taken.flatMap((cell) => cell.columns));
  for (const cell of kept) if (cell.columns.every((column) => columns.has(column))) for (const column of cell.columns) columns.delete(column);

  const children = cells.flatMap((cell): SlideNode[] => {
    if (cell.rows.length === 0) return cell.gone ? [] : [cell.node];
    const across = cell.columns.filter((column) => !columns.has(column)).length;
    if (across === 0 || rows.has(cell.rows[0]!)) return [];
    const fill = cell.node.style.background;
    const like = grid.children.filter((other) => other.style.background === fill).map(firstWords).filter((words) => words !== undefined).at(-1);
    const node = cell.gone ? emptied(cell.node, like) : cell.node;
    if (across === cell.columns.length) return [node];
    const { 'grid-column': _span, ...style } = node.style;
    return [{ ...node, style: across > 1 ? { ...style, 'grid-column': `span ${across}` } : style }];
  });
  const style: StyleMap = { ...grid.style, 'grid-template-columns': formatTracks(tracks.filter((_, column) => !columns.has(column))) };
  const rowTracks = trackList(style['grid-template-rows']);
  if (rowTracks.length) {
    const left = rowTracks.filter((_, row) => !rows.has(row));
    if (left.length) style['grid-template-rows'] = formatTracks(left);
    else delete style['grid-template-rows'];
  }
  return { ...grid, style, children };
}

/**
 * Deletes the nodes at `paths`. In a grid that was a table a cell is emptied
 * and stays, a whole row or column goes, and a cell across a column that goes
 * gets narrower; anywhere else the nodes are removed and the groups they
 * were in fit what is left.
 */
export function deleteNodes(slide: Slide, paths: readonly NodePath[], drawn?: DrawnRect): Slide {
  const chosen = new Set(paths.filter((path) => path.length > 0).map((path) => path.join('.')));
  const goes = (node: SlideNode, path: NodePath): boolean =>
    chosen.has(path.join('.')) || (node.kind === 'box' && node.children.length > 0 && node.children.every((child, i) => goes(child, [...path, i])));
  const whole: NodePath[] = [];
  const settled: NodePath[] = [];
  const settle = (children: SlideNode[], parent: NodePath): SlideNode[] => {
    const next = children.map((node, i): SlideNode => {
      const path = [...parent, i];
      if (node.kind !== 'box' || chosen.has(path.join('.'))) return node;
      if (node.wasTable) {
        if (goes(node, path)) {
          whole.push(path);
          return node;
        }
        const gone = node.children.map((cell, n) => goes(cell, [...path, n]));
        const grid = gone.includes(true) ? takeCells(node, gone) : null;
        if (grid) {
          settled.push(path);
          return grid;
        }
      }
      const inner = settle(node.children, path);
      return inner === node.children ? node : { ...node, children: inner };
    });
    return next.every((node, i) => node === children[i]) ? children : next;
  };
  const children = settle(slide.children, []);
  const left = paths.filter((path) => path.length > 0 && !settled.some((grid) => grid.length < path.length && samePath(grid, path.slice(0, grid.length))));
  return removeMembers(children === slide.children ? slide : { ...slide, children }, [...left, ...whole], drawn);
}

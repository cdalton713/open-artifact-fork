import { invertMatrix, matrixAreaScale, type LayerBox, type SvgMatrix } from '@openartifactsai/whiteboard-core';

export interface CutPath {
  layer: string;
  order?: string;
  matrix: SvgMatrix;
  width: number;
  xy: readonly number[];
}

interface Sweep {
  path: CutPath;
  box: LayerBox;
  xScale: number;
  yScale: number;
  length: number;
}

export function lineDistance(xy: readonly number[]): number {
  let result = 0;
  for (let i = 2; i < xy.length; i += 2) result += Math.hypot(xy[i] - xy[i - 2], xy[i + 1] - xy[i - 1]);
  return result;
}

function measure(path: CutPath): Sweep {
  const { xy, width, matrix: [a, b, c, d, e, f] } = path;
  let x0 = xy[0], x1 = x0, y0 = xy[1], y1 = y0;
  for (let i = 2; i < xy.length; i += 2) {
    x0 = Math.min(x0, xy[i]);
    y0 = Math.min(y0, xy[i + 1]);
    x1 = Math.max(x1, xy[i]);
    y1 = Math.max(y1, xy[i + 1]);
  }
  const centerX = a * (x0 + x1) / 2 + c * (y0 + y1) / 2 + e;
  const centerY = b * (x0 + x1) / 2 + d * (y0 + y1) / 2 + f;
  const halfWidth = (x1 - x0 + width) / 2, halfHeight = (y1 - y0 + width) / 2;
  const dx = Math.abs(a) * halfWidth + Math.abs(c) * halfHeight;
  const dy = Math.abs(b) * halfWidth + Math.abs(d) * halfHeight;
  return {
    path, box: [centerX - dx, centerY - dy, centerX + dx, centerY + dy],
    xScale: Math.hypot(a, c), yScale: Math.hypot(b, d), length: lineDistance(xy),
  };
}

/** Keep connected regions in drawing order, including a common floor under three or more overlapping cuts. */
function touchingRegions(sweeps: Sweep[]): Map<number, Set<string>> {
  const parents = sweeps.map((_, index) => index);
  function root(i: number): number {
    while (parents[i] !== i) i = parents[i];
    return i;
  }
  const active = new Set<number>();
  const connected = new Set<number>();
  const byLeft = [...parents].sort((x, y) => sweeps[x].box[0] - sweeps[y].box[0]);
  for (const i of byLeft) {
    const { path, box } = sweeps[i];
    for (const j of active) {
      const other = sweeps[j];
      if (other.box[2] <= box[0]) {
        active.delete(j);
        continue;
      }
      if (path.layer === other.path.layer || other.box[1] >= box[3] || other.box[3] <= box[1]) continue;
      connected.add(i);
      connected.add(j);
      const one = root(i), two = root(j);
      parents[Math.max(one, two)] = Math.min(one, two);
    }
    active.add(i);
  }
  const regions = new Map<number, Set<string>>();
  for (let i = 0; i < sweeps.length; i++) {
    if (!connected.has(i)) continue;
    const id = root(i);
    const region = regions.get(id) ?? new Set<string>();
    region.add(sweeps[i].path.layer);
    regions.set(id, region);
  }
  for (let i = sweeps.length - 1; i >= 0; i--) if (!connected.has(i)) sweeps.splice(i, 1);
  return regions;
}

interface Coverage {
  left: number;
  top: number;
  step: number;
  side: number;
  pixels: Uint32Array;
}

function coverageFor(lines: Sweep[]): Coverage {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  let smallest = Infinity, work = 0;
  for (const { box, path, length, xScale, yScale } of lines) {
    left = Math.min(left, box[0]);
    top = Math.min(top, box[1]);
    right = Math.max(right, box[2]);
    bottom = Math.max(bottom, box[3]);
    const stretch = Math.hypot(xScale, yScale);
    const diameter = path.width;
    const minor = diameter * matrixAreaScale(path.matrix) / stretch;
    smallest = Math.min(smallest, minor / 2);
    const stamps = 1 + 4 * length * stretch / (Math.min(xScale, yScale) * diameter);
    work += diameter ** 2 * xScale * yScale * stamps;
  }
  const span = Math.max(right - left, bottom - top);
  const resolution = Math.max(128, Math.ceil(span / smallest));
  const affordable = Math.floor(1000 * span / Math.sqrt(work));
  const side = Math.min(512, resolution, Math.max(16, affordable));
  return { left, top, step: span / side, side, pixels: new Uint32Array(side ** 2) };
}

function stampLine({ path, xScale, yScale }: Sweep, bit: number, grid: Coverage): void {
  const { left, top, step, side, pixels } = grid;
  const { matrix, width, xy } = path;
  const [a, b, c, d, e, f] = matrix;
  const [u, v, p, q] = invertMatrix(matrix);
  const radius = Math.max(0.71 * Math.hypot(u, v, p, q), width / (2 * step));
  const advance = Math.max(1, radius * Math.min(xScale, yScale) / 2);
  function stamp(x: number, y: number) {
    const y0 = Math.max(0, Math.ceil(y - radius * yScale));
    const y1 = Math.min(side - 1, Math.floor(y + radius * yScale));
    const x0 = Math.max(0, Math.ceil(x - radius * xScale));
    const x1 = Math.min(side - 1, Math.floor(x + radius * xScale));
    for (let row = y0; row <= y1; row++) {
      const offset = row * side;
      const dyX = (row - y) * p, dyY = (row - y) * q;
      for (let col = x0; col <= x1; col++) {
        const dx = col - x;
        if ((dx * u + dyX) ** 2 + (dx * v + dyY) ** 2 <= radius ** 2) pixels[offset + col] |= bit;
      }
    }
  }
  let x = 0, y = 0;
  for (let i = 0; i < xy.length; i += 2) {
    const nextX = (a * xy[i] + c * xy[i + 1] + e - left) / step - 0.5;
    const nextY = (b * xy[i] + d * xy[i + 1] + f - top) / step - 0.5;
    const travel = i ? Math.hypot(nextX - x, nextY - y) : 0;
    if (i && travel < advance && i + 2 < xy.length) continue;
    const count = Math.ceil(travel / advance);
    for (let j = 1; j < count; j++) {
      const t = j / count;
      stamp((1 - t) * x + t * nextX, (1 - t) * y + t * nextY);
    }
    stamp(nextX, nextY);
    x = nextX;
    y = nextY;
  }
}

/** Area is estimated in a small bitmap. Each bit records a layer erased at that pixel. */
export function crossingKeys(paths: readonly CutPath[]): string[] {
  const lines = paths.filter(path => path.layer && path.xy.length && path.width > 0 && matrixAreaScale(path.matrix) > 0).map(measure);
  const regions = touchingRegions(lines);
  if (!regions.size) return [];
  const order = Array.from(new Set(lines.map(line => line.path.layer)));
  const keys = new Set(Array.from(regions.values(), region => order.filter(id => region.has(id)).join('\n')));
  if (order.length <= 2) return [...keys];
  const grid = coverageFor(lines);
  const slots = order.slice(0, 30);
  const flags = new Map(slots.map((id, index) => [id, 2 ** index]));
  for (const line of lines) {
    const flag = flags.get(line.path.layer);
    if (flag) stampLine(line, flag, grid);
  }
  const hits = new Map<number, number>();
  for (const cell of grid.pixels) {
    if (cell && (cell & (cell - 1))) hits.set(cell, 1 + (hits.get(cell) ?? 0));
  }
  const popular = [...hits].sort((a, b) => b[1] - a[1]);
  for (const [mask] of popular) keys.add(slots.filter((_, index) => mask & (1 << index)).join('\n'));
  return [...keys];
}

export interface UnderlayKeys {
  singles: string[];
  groups: string[];
}

export function chooseUnderlays(paths: readonly CutPath[], extra: readonly string[] = []): UnderlayKeys {
  const byAge = [...paths].sort((a, b) => {
    const first = a.order ?? '', second = b.order ?? '';
    return first === second ? 0 : first < second ? -1 : 1;
  });
  const chronological = new Set([...byAge.map(p => p.layer), ...extra.filter(id => !id.includes('\n'))]);
  const crossing = new Set([...crossingKeys(paths), ...extra.filter(id => id.includes('\n'))]);
  return { singles: [...chronological].filter(Boolean).slice(0, 6), groups: [...crossing].slice(0, 4) };
}

export interface UnderlayCount {
  singles: number;
  groups: number;
}

export interface RequestedUnderlays extends UnderlayCount {
  rank: number;
  held: number;
}

export function screenQuotas(requests: ReadonlyMap<string, RequestedUnderlays>): Map<string, UnderlayCount> {
  const result = new Map<string, UnderlayCount>();
  let left = 24;
  const queue = Array.from(requests).reverse().sort(([, a], [, b]) => b.rank - a.rank || b.held - a.held);
  for (const selected of [true, false]) {
    for (const part of ['singles', 'groups'] as const) {
      for (const [id, request] of queue) {
        if ((request.rank > 0) !== selected) continue;
        const entry = result.get(id) ?? { singles: 0, groups: 0 };
        const capacity = request.rank === 2 ? Infinity : Math.max(0, left);
        entry[part] = Math.min(capacity, request[part]);
        left -= entry[part];
        result.set(id, entry);
      }
    }
  }
  return result;
}

export function exportQuota() {
  let singles = 24, groups = 12;
  return (keys: UnderlayKeys): string[] => {
    const first = keys.singles.slice(0, singles);
    const extra = first.length === keys.singles.length ? keys.groups.slice(0, groups) : [];
    singles -= first.length;
    groups -= extra.length;
    return first.concat(extra);
  };
}

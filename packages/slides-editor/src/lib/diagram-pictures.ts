/** A small picture of each kind of diagram: its cells and lines as the kind lays out a few steps. */

import { bendHandle, layOutDiagram, type DiagramKind, type StepTree } from '@openartifactsai/slides-core';

/** Drawn this many times larger than it shows, where the gaps between steps stay whole. */
const SCALE = 10;
export const DIAGRAM_PICTURE = { width: 18, height: 15 } as const;
const ROOM = { w: DIAGRAM_PICTURE.width * SCALE, h: DIAGRAM_PICTURE.height * SCALE };

export interface DiagramPicture {
  viewBox: string;
  cells: Array<{ x: number; y: number; w: number; h: number; round: boolean; outline?: string; strength: number }>;
  /** Path data of the lines between the cells. */
  lines: string[];
}

const plain = (count: number): StepTree[] => Array.from({ length: count }, () => ({ steps: [] }));

function sample(kind: DiagramKind): StepTree[] {
  switch (kind) {
    case 'hub':
      return [{ steps: plain(5) }];
    case 'tree':
      return [{ steps: plain(3) }];
    case 'grid':
    case 'cycle':
      return plain(4);
    default:
      return plain(3);
  }
}

export function diagramPicture(kind: DiagramKind): DiagramPicture {
  const { cells, wires } = layOutDiagram(kind, sample(kind), ROOM);
  return {
    viewBox: `0 0 ${ROOM.w} ${ROOM.h}`,
    cells: cells.map(({ place, box, outline, sheer }) => ({
      ...box,
      round: outline === 'ellipse',
      ...(outline.startsWith('M') ? { outline } : {}),
      // The step the others are around, or under, stands out.
      strength: sheer ? 0.45 : place.length > 1 ? 0.55 : 1,
    })),
    lines: wires.map(({ ends: [from, to], bend, turn }) => {
      const start = `M${from.join(' ')}`;
      if (turn === 'v') return `${start}V${(from[1] + to[1]) / 2}H${to[0]}V${to[1]}`;
      if (turn === 'h') return `${start}H${(from[0] + to[0]) / 2}V${to[1]}H${to[0]}`;
      if (!bend) return `${start}L${to.join(' ')}`;
      const [x, y] = bendHandle([...from], [...to], bend);
      return `${start}Q${2 * x - (from[0] + to[0]) / 2} ${2 * y - (from[1] + to[1]) / 2} ${to.join(' ')}`;
    }),
  };
}

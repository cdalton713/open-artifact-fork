/** Tells what kind of letters a font has by drawing a few. */

import { formatFamilies } from '@openartifactsai/slides-core';
import type { Generic } from './fonts.ts';

/** What some drawn letters measure: widths of narrow and wide ones, and the ink across an H at its foot and further up. */
export interface DrawnLetters {
  narrow: number;
  wide: number;
  foot: number;
  stem: number;
}

/** Letters of one width are monospaced; an H that spreads at its foot has serifs. */
export function letterKind({ narrow, wide, foot, stem }: DrawnLetters): Generic {
  if (narrow === wide) return 'monospace';
  return foot > stem * 1.3 ? 'serif' : 'sans-serif';
}

const SIZE = 160;
const FOOT = { x: 20, y: 180 };
const BOARD = 200;

/** The kind of letters `family` has, as this page draws it. */
export function drawnGeneric(family: string): Generic {
  const board = Object.assign(document.createElement('canvas'), { width: BOARD, height: BOARD });
  const pen = board.getContext('2d', { willReadFrequently: true });
  if (!pen) return 'sans-serif';
  pen.font = `${SIZE}px ${formatFamilies([family])}`;
  pen.fillText('H', FOOT.x, FOOT.y);
  const tall = pen.measureText('H').actualBoundingBoxAscent;
  const inkAcross = (part: number): number => {
    const { data } = pen.getImageData(0, Math.round(FOOT.y - tall * part), BOARD, 1);
    let ink = 0;
    for (let at = 3; at < data.length; at += 4) if (data[at]! > 127) ink += 1;
    return ink;
  };
  return letterKind({ narrow: pen.measureText('iii').width, wide: pen.measureText('MMM').width, foot: inkAcross(0.02), stem: inkAcross(0.25) });
}

/** The same for a font file nothing on the page uses yet. */
export async function fileGeneric(file: Blob): Promise<Generic> {
  const face = new FontFace('added-font-sample', await file.arrayBuffer());
  try {
    document.fonts.add(await face.load());
    return drawnGeneric(face.family);
  } catch {
    return 'sans-serif';
  } finally {
    document.fonts.delete(face);
  }
}

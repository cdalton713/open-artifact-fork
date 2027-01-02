/** An SVG file as PowerPoint takes it: a sharp picture, with the drawing beside it where PowerPoint can draw that. */

import { STILL_CSS, stillSvgText } from '@openartifactsai/editor-kit';
import { canvasBlob, decodePicture, drawScaled } from '@openartifactsai/export-kit';
import type { OfficePicture } from './assets.ts';
import { pictureScale } from './pptx-shapes.ts';
import { plainSvg } from './svg-vector.ts';

const SVG = 'image/svg+xml';
/** How long a drawing may take to load, ms. */
const DECODE_WAIT = 10_000;
/** What stands a drawing still: CSS, which PowerPoint does not read. */
const STILL_RULES = `<style xmlns="http://www.w3.org/2000/svg">${STILL_CSS}</style>`;

async function loaded(svg: Blob): Promise<Awaited<ReturnType<typeof decodePicture>>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), DECODE_WAIT); });
  return Promise.race([decodePicture(svg), late]).finally(() => clearTimeout(timer));
}

/** The drawing as it looks at rest, its size the one the file gives. */
export async function drawingPicture(file: Blob): Promise<OfficePicture | null> {
  const still = stillSvgText(await file.text());
  const image = (await loaded(new Blob([still], { type: SVG }))) ?? (await loaded(new Blob([file], { type: SVG })));
  if (!image) return null;
  const { width, height } = image;
  const canvas = drawScaled(image, width, height, pictureScale(width, height));
  const png = canvas && (await canvasBlob(canvas, 'image/png'));
  if (!png) return null;
  const plain = plainSvg(still.replace(STILL_RULES, ''), width, height);
  return { data: new Uint8Array(await png.arrayBuffer()), type: 'png', width, height, vector: plain === null ? undefined : new TextEncoder().encode(plain) };
}

/** Reads the types of uploads before slides that crop them are drawn: a crop is not for an SVG. */

import type { Slide } from '@openartifactsai/slides-core';
import { svgPicture } from '../../lib/svg-files.ts';
import type { AssetCache } from './assets.ts';
import { forEachNode } from './job.ts';

export async function readPictureTypes(slides: readonly { slide: Slide }[], assets: Pick<AssetCache, 'blob'>): Promise<void> {
  const unknown = new Set<string>();
  for (const { slide } of slides) {
    forEachNode(slide, (node) => {
      if (node.kind === 'image' && node.src && node.crop && svgPicture(node.src) === undefined) unknown.add(node.src);
    });
  }
  await Promise.all([...unknown].map((src) => assets.blob(src)));
}

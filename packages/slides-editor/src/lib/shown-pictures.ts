/** The picture files a set of objects shows. */

import { svgPictures, type SlideNode } from '@openartifactsai/slides-core';

/** Where a picture's address is written: on the picture itself, and on a line of text it marks. */
const PICTURE_KEYS = new Set(['src', 'image']);
/** Parts of an object that hold no pictures of the slide: a clip's file, and the page an embed runs. */
const LEFT_OUT = new Set(['video', 'html']);

/**
 * The picture files `nodes` show, once each: pictures, the markers of lists,
 * the pictures in table cells and in inline drawings, at any depth. Pictures
 * on the web are left out, and pictures written into the slide, but for
 * drawings, which may name other files.
 */
export function pictureSources(nodes: readonly SlideNode[]): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    for (const [key, part] of Object.entries(value)) {
      if (LEFT_OUT.has(key)) continue;
      if (typeof part !== 'string') visit(part);
      else if (key === 'markup') for (const src of svgPictures(part)) found.add(src);
      else if (PICTURE_KEYS.has(key) && part && !/^(?:https?:|data:(?!image\/svg))/i.test(part)) found.add(part);
    }
  };
  visit(nodes);
  return [...found];
}

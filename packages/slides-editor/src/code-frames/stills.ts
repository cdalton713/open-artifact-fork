/** The pictures last drawn of code frames on thumbnails, for copies of them. */

import { canStandIn } from '../lib/frame-picture.ts';

const KEPT = 60;
const drawn = new Map<string, string>();

const keyOf = (slideId: string, html: string): string => `${slideId} ${html}`;

/** Remembers the picture `capture` ends in. One that failed leaves the last one; one too long to go along in a copy leaves none. */
export async function keepStill(slideId: string, html: string, capture: Promise<string | null>): Promise<void> {
  const picture = await capture.catch(() => null);
  if (!picture) return;
  const key = keyOf(slideId, html);
  drawn.delete(key);
  if (canStandIn(picture)) drawn.set(key, picture);
  if (drawn.size > KEPT) drawn.delete(drawn.keys().next().value!);
}

/** The picture of a frame with this code on this slide, as a `data:` URL. */
export const stillOf = (slideId: string, html: string): string | undefined => drawn.get(keyOf(slideId, html));

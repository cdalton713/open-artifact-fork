/** Copies of code frames: the picture a frame showed, stored as a file of this deck, takes the place of its code. */

import { nodeAt, updateNodeAt, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { stillOf } from '../code-frames/stills.ts';
import { copiedNode, isCodeFrame } from '../lib/frame-picture.ts';
import { dataUrlBlob } from '../lib/media-download.ts';
import { maybeSession } from './session.ts';

/** How long a copy waits for its picture before it takes the frame itself. */
const PATIENCE = 4000;

/** Drawn picture to its address in this deck; null when it could not be stored. */
const stored = new Map<string, string | null>();
const storing = new Map<string, Promise<void>>();

/** The picture to stand in for a copy of `node`, as a `data:` URL. */
export const frameStill = (slideId: string, node: SlideNode): string | undefined => (isCodeFrame(node) ? stillOf(slideId, node.html) : undefined);

function store(drawn: string): Promise<void> | undefined {
  const assets = maybeSession()?.assets;
  if (stored.has(drawn) || !assets) return undefined;
  const under = storing.get(drawn);
  if (under) return under;
  const upload = assets.upload(dataUrlBlob(drawn), { name: 'code-frame.png' }).then((record) => record.url, () => null);
  const late = new Promise<null>((resolve) => setTimeout(resolve, PATIENCE, null));
  void upload.then((src) => stored.set(drawn, src));
  const done = Promise.race([upload, late]).then(() => {
    if (!stored.has(drawn)) stored.set(drawn, null);
    storing.delete(drawn);
  });
  storing.set(drawn, done);
  return done;
}

/** Stores these pictures here. Undefined when there is nothing to wait for. */
export function storeStills(stills: readonly (string | null | undefined)[]): Promise<void> | undefined {
  const waits = stills.flatMap((drawn) => (drawn && store(drawn)) || []);
  return waits.length ? Promise.all(waits).then(() => undefined) : undefined;
}

/** Stores the pictures of the code frames at `paths`, before they are copied within the deck. Undefined when there is nothing to wait for. */
export function framesStored(slide: Slide, paths: readonly NodePath[]): Promise<void> | undefined {
  return storeStills(
    paths.map((path) => {
      const node = nodeAt(slide, path);
      return node && frameStill(slide.id, node);
    }),
  );
}

/** The address here of a drawn picture, once stored. */
export const storedStill = (drawn: string): string | undefined => stored.get(drawn) ?? undefined;

/** What a copy of `node` is, given the picture it showed. */
export function standIn(node: SlideNode, drawn: string | null | undefined): SlideNode {
  return drawn ? copiedNode(node, { drawn, src: storedStill(drawn) }) : node;
}

/** Copies made of elements of slide `from`, at `paths` of `slide`, with pictures for their code frames. */
export function withFramePictures(slide: Slide, from: string, paths: readonly NodePath[]): Slide {
  return paths.reduce((next, path) => {
    const node = nodeAt(next, path);
    const drawn = node && frameStill(from, node);
    return drawn ? updateNodeAt(next, path, (copy) => standIn(copy, drawn)) : next;
  }, slide);
}

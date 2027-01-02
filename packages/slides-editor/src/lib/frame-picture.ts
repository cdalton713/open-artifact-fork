/** A code frame draws from its own slide's code, so a copy of one is the picture it showed. */

import { patchStyle, type EmbedNode, type ImageNode, type SlideNode } from '@openartifactsai/slides-core';

/** The longest picture, as a `data:` URL, that goes along inside a copy. */
export const LONGEST_INLINE_PICTURE = 71_680;

export const isCodeFrame = (node: SlideNode): node is EmbedNode => node.kind === 'embed' && node.scene === true;

/** The picture last drawn for a code frame: as a `data:` URL, and as a file of the deck once stored. */
export interface FramePicture {
  drawn: string;
  src?: string;
}

/** Whether a drawn picture is short enough to stand in for its frame. */
export const canStandIn = (drawn: string): boolean => drawn.length <= LONGEST_INLINE_PICTURE;

/** What a copy of `node` is: the picture of a code frame that has one, else the node itself. */
export function copiedNode(node: SlideNode, picture: FramePicture | undefined): SlideNode {
  if (!isCodeFrame(node) || picture?.src === undefined || !canStandIn(picture.drawn)) return node;
  const { html: _html, scene: _scene, ariaLabel, kind: _kind, ...frame } = node;
  const still: ImageNode = { ...frame, kind: 'image', src: picture.src, style: patchStyle(node.style, { 'object-fit': 'fill' }) };
  return ariaLabel === undefined ? still : { ...still, alt: ariaLabel };
}

const placeholder = (index: number): string => `/_blob/${index.toString(16).padStart(32, '0')}`;

/** The pictures a clipboard brings along, each at its place; '' for one that is not a picture this short. */
export function readStills(value: unknown): string[] {
  const listed: unknown[] = Array.isArray(value) ? value : [];
  return listed.map((drawn) => (typeof drawn === 'string' && drawn.startsWith('data:image/') && canStandIn(drawn) ? drawn : ''));
}

/** Copied objects as they travel: code frames as pictures, each picture kept beside the objects until it is stored where they are pasted. */
export function packPictures(nodes: readonly SlideNode[], pictureOf: (node: SlideNode) => string | undefined): { nodes: SlideNode[]; stills: string[] } {
  const stills: string[] = [];
  const packed = nodes.map((node) => {
    const drawn = pictureOf(node);
    const copy = drawn === undefined ? node : copiedNode(node, { drawn, src: placeholder(stills.length) });
    if (drawn !== undefined && copy !== node) stills.push(drawn);
    return copy;
  });
  return { nodes: packed, stills };
}

/** The objects of {@link packPictures} with the stored address of each picture; a picture that has none leaves its frame empty. */
export function unpackPictures(nodes: readonly SlideNode[], stills: readonly string[], srcOf: (drawn: string) => string | undefined): SlideNode[] {
  const drawnFor = new Map(stills.map((drawn, i) => [placeholder(i), drawn]));
  return nodes.map((node) => {
    const drawn = node.kind === 'image' && node.src !== undefined ? drawnFor.get(node.src) : undefined;
    if (drawn === undefined || node.kind !== 'image') return node;
    const { src: _placeholder, ...frame } = node;
    const src = srcOf(drawn);
    return src === undefined ? frame : { ...frame, src };
  });
}

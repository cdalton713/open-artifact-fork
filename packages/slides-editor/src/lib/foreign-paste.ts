/** What objects copied in another deck leave behind when they come into this one. */

import { patchStyle, type ImageNode, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { LONGEST_INLINE_PICTURE } from './frame-picture.ts';

const isUploadedClip = (node: SlideNode): boolean => node.kind === 'image' && node.video?.src !== undefined;

const partsOf = (node: SlideNode): readonly SlideNode[] => {
  if (node.kind === 'box') return node.children;
  if (node.kind === 'textbox') return node.blocks;
  return node.kind === 'shape' && node.label ? [node.label] : [];
};

/** Whether any clip in `nodes` is a file of the deck it came from. */
export function holdsUploadedClip(nodes: readonly SlideNode[]): boolean {
  return nodes.some((node) => isUploadedClip(node) || holdsUploadedClip(partsOf(node)));
}

const isOversized = (src: string | undefined): boolean => src !== undefined && src.startsWith('data:') && src.length > LONGEST_INLINE_PICTURE;

function pictureHere(node: ImageNode): ImageNode {
  if (!isUploadedClip(node) && !isOversized(node.src)) return node;
  const { video, src, crop, ...frame } = node;
  return {
    ...frame,
    ...(isOversized(src) ? {} : { ...(src === undefined ? {} : { src }), ...(crop && { crop }) }),
    ...(video?.src === undefined ? video && { video } : video.link === undefined ? {} : { video: { link: video.link } }),
  };
}

/** Letters painted with a picture too long to carry go back to their colour. */
function lettersHere(style: StyleMap): StyleMap {
  if (style['background-clip'] !== 'text') return style;
  const picture = /url\(\s*["']?([^"')]*)/.exec(style.background ?? '')?.[1];
  return isOversized(picture) ? patchStyle(style, { background: undefined, 'background-clip': undefined, '-webkit-text-fill-color': undefined }) : style;
}

/** A node from another deck without its uploaded clips and without pictures written into it that are too long to carry. */
export function cleanForeign<T extends SlideNode>(node: T): T;
export function cleanForeign(node: SlideNode): SlideNode {
  const style = lettersHere(node.style);
  if (node.kind === 'image') return pictureHere(node);
  if (node.kind === 'box') return { ...node, style, children: node.children.map((child) => cleanForeign(child)) };
  if (node.kind === 'textbox') return { ...node, style, blocks: node.blocks.map((block) => cleanForeign(block)) };
  if (node.kind === 'shape' && node.label) return { ...node, style, label: cleanForeign(node.label) };
  return style === node.style ? node : { ...node, style };
}

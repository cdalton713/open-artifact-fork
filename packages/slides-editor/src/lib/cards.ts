import {
  SLIDE_HEIGHT, SLIDE_WIDTH, cardLink, countSlideEmbeds, isUnderlined, nodeAt, pinNode,
  type ArtifactCard, type BoxNode, type NodePath, type Rect, type Slide, type SlideNode, type TextNode,
} from '@openartifactsai/slides-core';
import { linkedFrame, type CardHost } from '@openartifactsai/editor-kit/linked-frame';
import type { LinkedArtifact } from '@openartifactsai/runtime';
import { CARD_SIZE, isStandardFace, reshapeCard } from './card-face.ts';
import { FRAME_SIZES, fillsSlide } from './card-place.ts';

export { showsLive, type CardHost } from '@openartifactsai/editor-kit/linked-frame';

/** A host-resolved link can be opened in its own window. A live preview
 * points back to that host, carries only a validated place and starts read-only. */
export function cardDestination(card: ArtifactCard, host: CardHost | undefined, info?: LinkedArtifact) {
  const address = cardLink(card.href);
  return address && host && info ? linkedFrame(address, host, info.type, card.live === 'edit') : undefined;
}

export function previewAllowed(slide: Slide): boolean {
  return countSlideEmbeds(slide) === 0;
}

function firstText(nodes: readonly SlideNode[]): TextNode | undefined {
  for (const node of nodes) {
    const text = node.kind === 'text' ? node : node.kind === 'box' ? firstText(node.children) : undefined;
    if (text) return text;
  }
  return undefined;
}

/** True when the slide's own title line of a card is underlined, so the title shown in its place is too. */
export function cardTitleUnderlined(card: BoxNode): boolean {
  const title = firstText(card.children);
  return Boolean(title && (/underline/.test(title.style['text-decoration'] ?? '') || title.runs.some((run) => isUnderlined(run.marks))));
}

/** An artifact's address without its place: what the host knows of an artifact is the same wherever a link points. */
export const bareAddress = (href: string): string => href.replace(/#.*$/s, '');

/** The place a link names in its artifact (`#…`), or ''. */
export const placeIn = (href: string): string => href.slice(bareAddress(href).length);

/** A box that stands for an artifact. */
export type CardNode = BoxNode & { artifact: ArtifactCard };
export const isCard = (node: SlideNode | null | undefined): node is CardNode => node?.kind === 'box' && node.artifact !== undefined;

/** The artifact card at `path` when it is an object of its own on the slide, not part of a group or of the text. */
export function cardAt(slide: Slide, path: NodePath): CardNode | undefined {
  const node = path.length === 1 ? nodeAt(slide, path) : undefined;
  return isCard(node) && node.style.position === 'absolute' ? node : undefined;
}

/** Where a card is, by whichever of its sides and sizes are written; null for one in the flow of the slide. */
export function cardRect(node: SlideNode): Rect | null {
  if (node.style.position !== 'absolute') return null;
  const across = span(node.style.left, node.style.right, node.style.width, SLIDE_WIDTH);
  const down = span(node.style.top, node.style.bottom, node.style.height, SLIDE_HEIGHT);
  return across && down && { x: across[0], y: down[0], w: across[1], h: down[1] };
}

/** The start and length of one side, of `full` px. */
function span(start: string | undefined, end: string | undefined, size: string | undefined, full: number): [number, number] | null {
  const read = (value: string | undefined): number | undefined => {
    const [, number, unit] = /^(-?[\d.]+)(px|%)?$/.exec(value ?? '') ?? [];
    if (number === undefined || (!unit && Number(number) !== 0)) return undefined;
    return unit === '%' ? (Number(number) * full) / 100 : Number(number);
  };
  const [from, to, length] = [read(start), read(end), read(size)];
  if (from !== undefined && length !== undefined) return [from, length];
  if (to !== undefined && length !== undefined) return [full - to - length, length];
  return from !== undefined && to !== undefined ? [from, full - to - from] : null;
}

/** Whether a card is laid over the whole slide. */
export function coversSlide(node: SlideNode): boolean {
  const rect = cardRect(node);
  return !!rect && fillsSlide(rect);
}

/** The live artifact that is a slide of its own, on a slide that shows it live. */
export function wholeSlideArtifact(slide: Slide): ArtifactCard | undefined {
  if (!previewAllowed(slide)) return;
  return slide.children.filter(isCard).find(node => node.artifact.live && coversSlide(node))?.artifact;
}

/** How a frame was shown before it was turned into a card. */
export interface LiveLook { live: NonNullable<ArtifactCard['live']>; size?: { w: number; h: number } }

/** What to remember of a live frame that is about to be shown as a card. */
export function liveLook(node: BoxNode): LiveLook | undefined {
  const live = node.artifact?.live;
  if (!live) return;
  const rect = cardRect(node);
  return rect && rect.w > 0 && rect.h > 0 && !fillsSlide(rect) ? { live, size: { w: rect.w, h: rect.h } } : { live };
}

/** A card taller than this, laid out by hand, is large enough to show its artifact as it is. */
const TALL_CARD = CARD_SIZE.h * 2;

/** The frame a card opens into for the first time, inside the margins of a narrow slide. */
const newFrame = () => ({ w: Math.min(FRAME_SIZES[0].w, SLIDE_WIDTH - 256), h: FRAME_SIZES[0].h });

/**
 * The card shown live (`live`) or as a card. View and edit leave the frame as it is; a card a person laid out keeps its
 * size and place; the others change to a frame of `size`, or back to the card they were, about the same middle.
 */
export function setCardMode(node: BoxNode, live?: ArtifactCard['live'], size?: LiveLook['size']): BoxNode {
  const card = node.artifact;
  if (!card || card.live === live) return node;
  const rect = cardRect(node);
  const next: BoxNode = { ...node, artifact: live ? { ...card, live } : { href: card.href } };
  if (!!card.live === !!live) return next;
  if (!rect) return reshapeCard(next, live ? 'frame' : 'row');
  const standard = isStandardFace(node);
  if (live && fillsSlide(rect)) return reshapeCard(next, 'slide');
  if (live ? !standard && rect.h > TALL_CARD : !standard) return next;
  if (live) next.artifact!.size = [rect.w, rect.h];
  const [cardWidth, cardHeight] = card.size ?? [CARD_SIZE.w, CARD_SIZE.h];
  const { w, h } = live ? size ?? newFrame() : { w: cardWidth, h: cardHeight };
  const x = Math.max(0, Math.min(SLIDE_WIDTH - w, rect.x + (rect.w - w) / 2));
  const y = Math.max(0, Math.min(SLIDE_HEIGHT - h, rect.y + (rect.h - h) / 2));
  return pinNode(reshapeCard(next, live ? 'frame' : 'row'), { x, y, w, h }, false) as BoxNode;
}

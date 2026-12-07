/**
 * The board's side of following the agent (the follower itself is
 * `createFollower` in `@openartifactsai/editor-kit`): which elements can be
 * followed and their boxes, the camera in the follower's terms, and the
 * words of the banner and of the announcements.
 */

import { arrowBoundsBox, elementBounds, isPageMintedElementId, type BoardElement, type ElementMeasures, type ElementsById } from '@openartifactsai/whiteboard-core';
import type { FollowCamera, FollowRect, Heading } from '@openartifactsai/editor-kit';
import type { Camera } from './camera.ts';

/** Arrow keys start with this, so arrows count as minor items. */
const ARROW_KEY_PREFIX = '~';

/** The follower's key for an element. */
export const followKey = (element: BoardElement): string => (element.type === 'arrow' ? ARROW_KEY_PREFIX : '') + element.id;

/** True for an arrow's key. */
export const isArrowKey = (key: string): boolean => key.startsWith(ARROW_KEY_PREFIX);

/**
 * The boxes of the elements that can be followed, in board order: everything
 * but what a person added on a page (a page-minted id without the agent as
 * author).
 */
export function followBoxes(elements: readonly BoardElement[], byId: ElementsById, measures?: ElementMeasures, now = Date.now()): Map<string, FollowRect> {
  const boxes = new Map<string, FollowRect>();
  for (const element of elements) {
    const byAgent = 'by' in element && element.by === 'agent';
    if (!byAgent && isPageMintedElementId(element.id, now)) continue;
    const box = element.type === 'arrow' ? arrowBoundsBox(element, byId, measures) : elementBounds(element, measures);
    if (box) boxes.set(followKey(element), box);
  }
  return boxes;
}

/** Chrome over the top and bottom of the viewport, px. */
export interface FollowInsets {
  top: number;
  bottom: number;
}

/**
 * The board camera in the follower's terms. The board camera names the board
 * point at the viewport's top-left; the follower's offsets the board into the
 * part of the viewport clear of the top and bottom chrome.
 */
export function toFollowCamera(camera: Camera, insets: FollowInsets): FollowCamera {
  return { x: -camera.x * camera.zoom, y: -camera.y * camera.zoom - insets.top, zoom: camera.zoom };
}

/** The board camera for a follower camera (the inverse of {@link toFollowCamera}). */
export function fromFollowCamera(camera: FollowCamera, insets: FollowInsets): Camera {
  return { x: -camera.x / camera.zoom, y: -(camera.y + insets.top) / camera.zoom, zoom: camera.zoom };
}

/** The part of a viewport clear of the top and bottom chrome. */
export function followScreen(width: number, height: number, insets: FollowInsets): { w: number; h: number } {
  return { w: width, h: Math.max(1, height - insets.top - insets.bottom) };
}

const WHERE: Record<Heading, string> = { n: 'above', e: 'to the right', s: 'below', w: 'to the left' };

/** The banner's words. */
export const FOLLOW_AGENT_LABELS = {
  following: 'Following the agent',
  stop: 'Stop',
  stopTip: 'Stop following the agent. Touching the board stops it too.',
  chip: 'New while the agent works',
  count: (count: number): string => `${count} new`,
  go: (count: number, heading: Heading): string =>
    count === 1
      ? `Go to the new item ${WHERE[heading]}, and follow the agent for the rest of this ask.`
      : `Go to the ${count} new items ${WHERE[heading]}, and follow the agent for the rest of this ask.`,
  hide: 'Hide',
  hideTip: 'Hide this. The view stays where it is.',
} as const;

/** What a screen reader hears. */
export const FOLLOW_AGENT_ANNOUNCEMENTS = {
  began: 'Following the agent.',
  beganHere: 'Following the agent. Press Escape to stop.',
  ended: 'No longer following the agent.',
  /** "3 new items to the right, out of view.", after `first` when given. */
  outOfView(count: number, heading: Heading, first = ''): string {
    const line = `${count} new ${count === 1 ? 'item' : 'items'} ${WHERE[heading]}, out of view.`;
    return first === '' ? line : `${first} ${line}`;
  },
} as const;

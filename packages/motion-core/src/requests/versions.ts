import type { VideoAgentRequest } from './common.ts';
import type { FilmShape } from './scenes.ts';

const KEEP_HAND_EDITS = ' Read it as it is now first, and keep what was changed by hand.';

/** `a`, `a and b`, `a, b, and c`. */
function listOf(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')}${items.length > 2 ? ',' : ''} and ${items[items.length - 1]}`;
}

/** What is said back for adding shapes: "Add the 9:16 aspect ratio to this". */
export function addRatiosSay(shapes: readonly FilmShape[]): string {
  return `Add the ${listOf(shapes.map((shape) => shape.ratio))} aspect ${shapes.length === 1 ? 'ratio' : 'ratios'} to this`;
}

/** Lay the film out in more aspect ratios, beside its own. */
export function addRatiosRequest(shapes: readonly FilmShape[]): VideoAgentRequest {
  const [first] = shapes;
  const text =
    shapes.length === 1 && first !== undefined
      ? `Add another aspect ratio to this video: ${first.ratio}, ${first.width} by ${first.height} pixels.`
      : `Add other aspect ratios to this video: ${listOf(shapes.map((shape) => `${shape.ratio} (${shape.width} by ${shape.height} pixels)`))}.`;
  return { title: addRatiosSay(shapes), text: text + KEEP_HAND_EDITS };
}

export const MORE_VERSIONS_SAY = 'three more variants';

/** Make three more variants of the film. */
export function moreVersionsRequest(): VideoAgentRequest {
  return { title: MORE_VERSIONS_SAY, text: 'Make three more variants of this video, each clearly different.' };
}

const COUNTED = ' of this video, counting the original as 1.';

/** What is said back for finishing a variant: "Finish variant 3". */
export const finishVersionSay = (place: number): string => `Finish variant ${place}`;

/** Finish the variant at `place` of `total`, the first counted as 1. */
export function finishVersionRequest(place: number, total: number): VideoAgentRequest {
  return { title: finishVersionSay(place), text: `Finish variant ${place} of ${total}${COUNTED}` };
}

/** What is said back for variations: "Make variations of variant 2". */
export const varyVersionSay = (place: number): string => `Make variations of variant ${place}`;

/** Make variations of the variant at `place` of `total` (the page has already copied it), the first counted as 1. */
export function varyVersionRequest(place: number, total: number): VideoAgentRequest {
  return { title: varyVersionSay(place), text: `${varyVersionSay(place)} of ${total}${COUNTED}` };
}

/** The start of a request for one more variant, for the person to finish. */
export const DIFFERENT_VERSION_START = 'Make a different variant of this video: ';

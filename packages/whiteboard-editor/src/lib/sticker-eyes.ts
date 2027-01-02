/**
 * The eyes of the emoji stickers that have some, so they can look around.
 *
 * Noto draws the eyes as shapes of their own over a whole face. {@link splitEyes}
 * takes the still art apart by where its shapes lie: the face without its
 * eyes, the eyes alone, and the eyes shut. Laid over one another at rest, the
 * first two are the art as Noto drew it.
 *
 * {@link STICKER_EYES} says where the eyes of each emoji are and how far they
 * may go. An emoji that is not listed, or whose art does not load or has
 * changed, keeps its still art.
 */

import { flattenSvgShape, IDENTITY_MATRIX, parseSvgTransform, type SvgShapeSource } from '@openartifactsai/whiteboard-core';
import { notoEmojiArt } from './noto-emoji.ts';

/** Side of the square Noto draws in. */
export const EYE_BOX = 128;

/** Share of a sticker's side its art covers on the board. */
export const STICKER_ART_SHARE = 0.78;

/** One eye: the box around what moves of it, `[left, top, right, bottom]`. */
export type Eye = readonly [number, number, number, number];

/** The eyes of a sticker, in the {@link EYE_BOX} box unless `box` says another. */
export interface StickerEyes {
  eyes: readonly Eye[];
  /** Side of the box they are in, when the art is drawn here in its own SVG (they then move in its units). */
  box?: number;
  /** They go from place to place this far apart (beads on their pegs) instead of gliding. */
  step?: number;
  /** How far they go from looking ahead, across and down. */
  reach: readonly [number, number];
  /** From where they are drawn to looking ahead, for eyes drawn looking aside. */
  ahead?: readonly [number, number];
  /** Pupils in whites of their own: they do not blink, for the whites would stay open. */
  pupils?: true;
}

/** The two eyes most Noto faces share, `down` below the smiley's. */
const faceEyes = (down = 0): readonly Eye[] => [
  [36.8, 42 + down, 52.8, 60.9 + down],
  [75.2, 42 + down, 91.2, 60.9 + down],
];

export const STICKER_EYES: Readonly<Record<string, StickerEyes>> = {
  '🙂': { eyes: faceEyes(), reach: [9, 8] },
  '🙁': { eyes: faceEyes(), reach: [9, 8] },
  '😮': { eyes: faceEyes(), reach: [9, 8] },
  '😀': { eyes: faceEyes(), reach: [9, 8] },
  '😐': { eyes: faceEyes(1), reach: [9, 8] },
  '😃': { eyes: [[37.8, 34.7, 53.3, 64.7], [75.7, 34.7, 90.2, 64.7]], reach: [8, 4] },
  '😢': { eyes: faceEyes(6), reach: [6, 5] },
  '🤔': { eyes: [[38.5, 31.2, 54.6, 49.7], [73.2, 40.2, 89.2, 58.8]], reach: [7, 4] },
  '🤯': { eyes: [[34.8, 73.4, 48.2, 86.9], [79.8, 73.4, 93.2, 86.9]], reach: [7.5, 7.5], pupils: true },
  '👀': { eyes: [[9.5, 46.7, 35.5, 82.1], [69.2, 46.7, 95.2, 82.1]], reach: [11, 18], ahead: [11.7, -0.4], pupils: true },
  '👻': { eyes: [[70.7, 28.9, 80.7, 39]], reach: [5, 5], pupils: true },
  '🤖': { eyes: [[31.1, 55.3, 54.1, 78.3], [73.5, 55.3, 96.5, 78.3]], reach: [4, 4] },
  '🦉': { eyes: [[43.1, 34.9, 55.8, 47.2], [72.9, 35.9, 85.2, 48]], reach: [2.7, 2.7], pupils: true },
  '🐶': { eyes: [[36.4, 63.8, 47.9, 78.2], [79.7, 63.7, 91.6, 78.2]], reach: [6, 5] },
  '🐱': { eyes: [[32, 59, 46, 75.6], [81.4, 57.8, 96.1, 74.9]], reach: [6, 6] },
  '🐷': { eyes: [[30.6, 61.9, 42.7, 76.9], [83.7, 61.9, 95.8, 77.1]], reach: [3, 4] },
  '🐭': { eyes: [[36.9, 70.8, 47.9, 84.6], [80.4, 70.8, 91, 84.7]], reach: [3.5, 4] },
  '🐼': { eyes: [[34.4, 55.5, 50, 72.8], [79.8, 55.6, 94.7, 73.2]], reach: [4.5, 5] },
  '🐻': { eyes: [[35.3, 52, 48.4, 67.4], [79.6, 51.9, 92.9, 67.3]], reach: [5, 5] },
  '🐸': { eyes: [[26.2, 32.3, 41.9, 51.6], [87.2, 32.8, 103.1, 51.9]], reach: [5, 5] },
  '🦁': { eyes: [[44.5, 44.6, 53, 53.3], [74.9, 45.4, 83.3, 53.6]], reach: [3, 3] },
  '🦊': { eyes: [[42.3, 65.7, 53.8, 79.2], [75, 65.5, 86.2, 79.3]], reach: [4, 4] },
  '🦄': { eyes: [[45.4, 53.5, 53.8, 63.9]], reach: [2.5, 2.5] },
  '🐘': { eyes: [[37, 46.8, 43.7, 53.6]], reach: [2, 2] },
  '🐟': { eyes: [[28, 65.3, 35.6, 72.8]], reach: [2.5, 2.5] },
  '🐦': { eyes: [[28.2, 39.3, 36.2, 48]], reach: [2.5, 2.5] },
  '🐢': { eyes: [[13.6, 61, 22.8, 71.2], [32, 61.5, 41.2, 71.9]], reach: [2.5, 2.5] },
};

/** The eyes of an emoji, if it is one that looks around. */
export function stickerEyes(emoji: string | undefined): StickerEyes | undefined {
  return emoji !== undefined && Object.hasOwn(STICKER_EYES, emoji) ? STICKER_EYES[emoji] : undefined;
}

/** The point between the eyes, in the {@link EYE_BOX} box. */
export function betweenEyes({ eyes }: StickerEyes): { x: number; y: number } {
  const middle = (low: 0 | 1): number => eyes.reduce((sum, eye) => sum + (eye[low] + eye[low + 2]!) / 2, 0) / eyes.length;
  return { x: middle(0), y: middle(1) };
}

/** The art of an emoji taken apart, each part a whole SVG. */
export interface EyeParts {
  face: string;
  open: string;
  shut: string;
}

/** How far outside its box a shape of an eye may reach. */
const EYE_SLACK = 1;
/** How much of its height a shut eye keeps. */
const SHUT = 0.12;
/** A drawn shape: its name and attributes, with its end tag when it has one. */
const SHAPE = /<(path|circle|ellipse|rect|polygon|polyline|line)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(?:\/>|>\s*<\/\1\s*>)/g;

/** The bounds of a shape as written, or `undefined` when they cannot be told. */
function shapeBounds(localName: string, attributes: string): Eye | undefined {
  const values = new Map([...attributes.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, name, double, single]) => [name!, double ?? single ?? '']));
  const source: SvgShapeSource = { localName, getAttribute: (name) => values.get(name) ?? null };
  const matrix = parseSvgTransform(IDENTITY_MATRIX, values.get('transform') ?? '');
  const points = matrix && flattenSvgShape(source, matrix)?.flat();
  if (points === undefined || points.length === 0) return undefined;
  const along = (axis: 0 | 1): number[] => points.filter((_, index) => index % 2 === axis);
  return [Math.min(...along(0)), Math.min(...along(1)), Math.max(...along(0)), Math.max(...along(1))];
}

/** Takes the art of an emoji apart (`undefined` when an eye is not where `eyes` says). */
export function splitEyes(svg: string, { eyes }: StickerEyes): EyeParts | undefined {
  const found = new Set<Eye>();
  const eyeOf = (name: string, attributes: string): Eye | undefined => {
    const bounds = shapeBounds(name, attributes);
    if (bounds === undefined) return undefined;
    const eye = eyes.find(([left, top, right, bottom]) => bounds[0] >= left - EYE_SLACK && bounds[1] >= top - EYE_SLACK && bounds[2] <= right + EYE_SLACK && bounds[3] <= bottom + EYE_SLACK);
    if (eye !== undefined) found.add(eye);
    return eye;
  };
  const drawn = (draw: (shape: string, eye: Eye | undefined) => string): string => svg.replace(SHAPE, (shape: string, name: string, attributes: string) => draw(shape, eyeOf(name, attributes)));
  const face = drawn((shape, eye) => (eye === undefined ? shape : ''));
  if (found.size < eyes.length) return undefined;
  return {
    face,
    open: drawn((shape, eye) => (eye === undefined ? '' : shape)),
    shut: drawn((shape, eye) => (eye === undefined ? '' : `<g transform="matrix(1 0 0 ${SHUT} 0 ${((1 - SHUT) * (eye[1] + eye[3])) / 2})">${shape}</g>`)),
  };
}

/** The parts of each emoji by its glyph, as object URLs (loaded once, kept while the page is open). */
const loaded = new Map<string, Promise<EyeParts | undefined>>();

/** Loads an SVG as an object URL that draws at once. */
async function pictureUrl(svg: string): Promise<string> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const image = new Image();
  image.src = url;
  await image.decode();
  return url;
}

/** The parts of an emoji's art as picture URLs; `undefined` when it has no eyes to move or does not load. */
export function loadEyeParts(emoji: string): Promise<EyeParts | undefined> {
  const eyes = stickerEyes(emoji);
  const art = notoEmojiArt(emoji);
  if (eyes === undefined || art === undefined) return Promise.resolve(undefined);
  let parts = loaded.get(emoji);
  if (parts === undefined) {
    parts = fetch(art.svg, { mode: 'cors', credentials: 'omit' })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then(async (svg) => {
        const split = splitEyes(svg, eyes);
        if (split === undefined) return undefined;
        const [face, open, shut] = await Promise.all([split.face, split.open, split.shut].map(pictureUrl));
        return { face: face!, open: open!, shut: shut! };
      })
      .catch(() => {
        // Asked for again by the next sticker of this emoji.
        loaded.delete(emoji);
        return undefined;
      });
    loaded.set(emoji, parts);
  }
  return parts;
}

/** Small pictures of the embeds on show, by their place: a page just changed shows its old one until it is photographed again. */
import { betterPhoto } from './embed-photos.ts';

/** A small picture's sides against the embed's. */
export const KEPT_SCALE = 1 / 6;
export const KEPT_QUALITY = 0.8;
export const KEPT_MAX_CHARS = 100_000;
export const KEPT_TOTAL_CHARS = 500_000;
/** The longest an old picture stands in for a changed page, ms. */
export const STAND_IN_MS = 15_000;

/** The place of an embed: which one of its slide's it is. */
export interface EmbedPlace {
  slideId: string;
  index: number;
  /** Embeds on the slide. */
  count: number;
}

export interface KeptStill {
  /** A small raster picture as a `data:` address. */
  url: string;
  html: string;
  atRest: boolean;
  look: string;
}

export interface KeptStills {
  keep(place: EmbedPlace, still: KeptStill): void;
  /** The picture to show at `place` until one of `html` is taken. None once the slide has more embeds, or fewer. */
  standIn(place: EmbedPlace, html: string): KeptStill | null;
  drop(place: EmbedPlace, still: KeptStill): void;
}

const isRaster = (url: string): boolean => ['webp', 'jpeg', 'png'].some((type) => url.startsWith(`data:image/${type};base64,`));

export function createKeptStills(): KeptStills {
  /** The oldest first, those in use last. */
  const byPlace = new Map<string, { still: KeptStill; count: number }>();
  const nameOf = (place: EmbedPlace): string => `${place.slideId} ${place.index}`;

  const put = (name: string, still: KeptStill, count: number): void => {
    byPlace.delete(name);
    byPlace.set(name, { still, count });
  };

  return {
    keep(place, still) {
      const name = nameOf(place);
      const old = byPlace.get(name)?.still;
      if (still.url.length > KEPT_MAX_CHARS || !isRaster(still.url)) return;
      if (old?.html === still.html && !betterPhoto(still, old)) return;
      put(name, still, place.count);
      let chars = 0;
      for (const kept of byPlace.values()) chars += kept.still.url.length;
      for (const [oldest, kept] of byPlace) {
        if (chars <= KEPT_TOTAL_CHARS) break;
        byPlace.delete(oldest);
        chars -= kept.still.url.length;
      }
    },
    standIn(place, html) {
      const name = nameOf(place);
      const kept = byPlace.get(name);
      if (!kept) return null;
      if (kept.still.html !== html && kept.count !== place.count) {
        byPlace.delete(name);
        return null;
      }
      put(name, kept.still, place.count);
      return kept.still;
    },
    drop(place, still) {
      const name = nameOf(place);
      if (byPlace.get(name)?.still === still) byPlace.delete(name);
    },
  };
}

/** Whether a picture is all of one color: a page that has drawn nothing yet. */
export function oneColor(pixels: Uint8ClampedArray): boolean {
  const colors = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
  return colors.every((color) => color === colors[0]);
}

/** Small pieces the providers share. */

import type { ImageRequest, MediaKind, MediaSecondsRange, MediaSourceSettings } from '@openartifactsai/protocol';

/** A non-empty trimmed string, or undefined. */
export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The model of a kind: `config.<kind>.model`, else the provider's default. */
export function modelOf(config: MediaSourceSettings, kind: MediaKind, fallback: string): string {
  return text(config[kind]?.model) ?? fallback;
}

/** A request's model by its quality: the person's model for it (`<kind>.models`), else `<kind>.model`, else the default. */
export function qualityModelOf(config: MediaSourceSettings, kind: 'image' | 'video', quality: ImageRequest['quality'], fallback: string): string {
  return text(config[kind]?.models?.[quality ?? 'standard']) ?? text(config[kind]?.model) ?? fallback;
}

/** An image request's model: the person's model for its quality, else `image.model`, else the provider's default. */
export function imageModelOf(config: MediaSourceSettings, quality: ImageRequest['quality'], fallback: string): string {
  return qualityModelOf(config, 'image', quality, fallback);
}

/** `seconds` within `range`. */
export function clampSeconds(seconds: number, range: MediaSecondsRange): number {
  return Math.min(range.max, Math.max(range.min, seconds));
}

/** The whole number of seconds nearest `seconds` within `range` (whose ends are whole). */
export function wholeSeconds(seconds: number, range: MediaSecondsRange): number {
  return Math.round(clampSeconds(Math.round(seconds), range));
}

/** The resolution tiers by the pixels of their shorter side (`720p` → 720, `4k` → 2160). */
export function tierPixels(tier: string): number {
  if (/^4k$/i.test(tier)) return 2160;
  const match = /^(\d+)p$/i.exec(tier);
  return match ? Number(match[1]) : 0;
}

/**
 * The resolution tier to ask for among `tiers` (lowest first): the one nearest the shorter side of `size`; with no size,
 * `draft` the lowest, `standard` 720p, `high` 1080p (or the nearest the model has).
 */
export function tierFor(size: { w: number; h: number } | undefined, quality: ImageRequest['quality'], tiers: readonly string[]): string {
  const want = size ? Math.min(size.w, size.h) : quality === 'draft' ? 0 : quality === 'high' ? 1080 : 720;
  let best = tiers[0]!;
  for (const tier of tiers) if (Math.abs(tierPixels(tier) - want) < Math.abs(tierPixels(best) - want)) best = tier;
  return best;
}

/** A list without repeats, in order, without empty entries. */
export function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => !!value))];
}

/** A Blob of bytes (a copy, which the DOM types take). */
export function blobOf(bytes: Uint8Array, type: string): Blob {
  return new Blob([new Uint8Array(bytes)], { type });
}

/** A request option as a form field's value. */
export function formValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** The width over height a request asks for (`aspect`, else `size`), or null. */
export function ratioOf(request: Pick<ImageRequest, 'aspect' | 'size'>): number | null {
  if (request.size) return request.size.w / request.size.h;
  const match = request.aspect ? /^(\d{1,2}):(\d{1,2})$/.exec(request.aspect) : null;
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return w > 0 && h > 0 ? w / h : null;
}

/** The choice whose width over height is nearest `ratio` (on a log scale, so 2:1 and 1:2 are as far from 1:1). */
export function nearest<T>(ratio: number, choices: readonly T[], ratioOfChoice: (choice: T) => number): T {
  let best = choices[0] as T;
  let distance = Number.POSITIVE_INFINITY;
  for (const choice of choices) {
    const d = Math.abs(Math.log(ratioOfChoice(choice)) - Math.log(ratio));
    if (d < distance - 1e-9) {
      best = choice;
      distance = d;
    }
  }
  return best;
}

/** `16:9` → 16/9. */
export const aspectRatio = (aspect: string): number => {
  const [w, h] = aspect.split(':').map(Number);
  return w! / h!;
};

/** `1536x1024` → 1.5. */
export const sizeRatio = (size: string): number => {
  const [w, h] = size.split('x').map(Number);
  return w! / h!;
};

/**
 * The status section's words for music, sound effects and video clips: what a source of each can do, in a few words,
 * and the tables `status.ts` keys by kind. Kept apart so the section's shared code only names them.
 */

import type { MediaKindOffer, MediaSecondsRange } from '@openartifactsai/protocol';

/** The kinds this file speaks for. */
export type ClipKind = 'music' | 'sfx' | 'video';

/** `3–600 s`, or `30 s` for a source with one length. */
function secondsText(range: MediaSecondsRange | undefined): string | null {
  if (!range || !(range.max > 0)) return null;
  const n = (v: number): string => String(Math.round(v * 10) / 10);
  return range.min === range.max ? `${n(range.max)} s` : `${n(range.min)}–${n(range.max)} s`;
}

/** What one kind's source can do, as the parts of its line. */
export function clipCapsParts(kind: ClipKind, offer: MediaKindOffer): string[] {
  const parts: string[] = [];
  if (kind === 'music') {
    const caps = offer.music;
    if (!caps) return parts;
    const most = caps.maxCount ?? 1;
    if (most > 1) parts.push(`Up to ${most} clips a call`);
    const length = secondsText(caps.seconds);
    if (length) parts.push(length);
    if (caps.instrumental) parts.push('can be instrumental only');
    return parts;
  }
  if (kind === 'sfx') {
    const caps = offer.sfx;
    if (!caps) return parts;
    const most = caps.maxCount ?? 1;
    if (most > 1) parts.push(`Up to ${most} a call`);
    const length = secondsText(caps.seconds);
    if (length) parts.push(length);
    if (caps.loop) parts.push('seamless loops');
    return parts;
  }
  const caps = offer.video;
  parts.push('Takes minutes (answered as a task)');
  if (!caps) return parts;
  const length = secondsText(caps.seconds);
  if (length) parts.push(length);
  if (caps.aspects?.length) parts.push(caps.aspects.join(', '));
  if (caps.resolutions?.length) parts.push(`up to ${caps.resolutions.at(-1)}`);
  if (caps.firstFrame) parts.push('starts on a picture you give');
  if (caps.references) parts.push('follows a reference picture');
  if (caps.audio) parts.push(caps.silent ? 'with sound or silent' : 'always with sound');
  else if (caps.audio === false) parts.push('no sound');
  return parts;
}

/** The tool a kind is made with, in words. */
export const CLIP_TOOL: Record<ClipKind, string> = { music: 'music', sfx: 'sound-effect', video: 'video' };
/** What a source may do that an app's own tool often cannot: when to fall back on it. */
export const CLIP_BEYOND: Record<ClipKind, string> = {
  music: 'a set length, instrumental only',
  sfx: 'a set length, a seamless loop',
  video: 'a first frame you give, a set length and aspect',
};
/** What a kind makes, in words. */
export const CLIP_MADE: Record<ClipKind, string> = { music: 'piece of music', sfx: 'sound effect', video: 'video clip' };
/** Each kind's arguments, as short as a call needs them. */
export const CLIP_SHAPES: Record<ClipKind, string> = {
  music: '{kind: "music", prompt, seconds?, instrumental?}',
  sfx: '{kind: "sfx", prompt, seconds?, loop?}',
  video: '{kind: "video", prompt, seconds?, aspect?, firstFrame?}',
};

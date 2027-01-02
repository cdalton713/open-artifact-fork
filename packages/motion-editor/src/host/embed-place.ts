import { frameHeight } from '@openartifactsai/editor-kit/frame-height';
import { readMoment, withinVersion } from '@openartifactsai/motion-core';

export function placeFrom(input: unknown): string | null {
  if (!input || typeof input !== 'object' || !('place' in input) || typeof input.place !== 'string') return null;
  const hash = input.place.startsWith('#') ? input.place : '#' + input.place;
  if (readMoment(hash)) return hash;
  return /^#(?:page|version)-[a-z][a-z0-9]{0,15}(?:-(?:watch|(?:watch-)?t\d{1,6}(?:\.\d{1,3})?))?$/.test(hash) ? hash : null;
}

export function placeAvailable(hash: string, duration: number | null): boolean | null {
  if (duration === null) return null;
  const at = readMoment(withinVersion(hash));
  return !at || at.t <= duration + 0.001;
}

export function embedLayout(width: number, height: number, shape: number, screenHeight: number, rem: number, footer = 0) {
  const foot = 2.75 * rem + (width < 32 * rem ? footer : 0);
  return {
    height: frameHeight({ width, shape, screenHeight, foot }),
    tall: shape > 0.75 && width > 0 ? { shape, across: 0, room: (height - foot) / width } : undefined,
  };
}

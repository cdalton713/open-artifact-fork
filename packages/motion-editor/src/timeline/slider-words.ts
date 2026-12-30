import { useSyncExternalStore } from 'react';
import { uiText } from '../i18n/labels.ts';

export function touchDevice(device: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
  const ua = device.userAgent;
  if (['iPhone', 'Android', 'iPad', 'iPod'].some((platform) => ua.includes(platform))) return true;
  return device.maxTouchPoints >= 2 && (ua.includes('Macintosh') || ua.includes('X11; Linux'));
}

function onPointerChange(notify: () => void) {
  const match = window.matchMedia('(pointer: coarse)');
  match.addEventListener('change', notify);
  return () => match.removeEventListener('change', notify);
}

const usingTouch = () => touchDevice(navigator) || window.matchMedia('(pointer: coarse)').matches;
export const useSpokenTips = (): boolean => useSyncExternalStore(onPointerChange, usingTouch, () => false);

/** Mobile screen readers can skip a slider's separate description. */
export function sliderText(touch: boolean, value: string, note?: string): string {
  return touch && note ? uiText('{0}, {1}', value, note) : value;
}

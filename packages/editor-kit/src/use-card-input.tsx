import { useEffect, useEffectEvent } from 'react';
import type { CardKey, CardTakes } from '@openartifactsai/runtime';
import { watchCardInput } from './card-input.ts';

/** For a live card's frame at `url`: the board takes what its page has no use for of `takes` (see `watchCardInput`). */
export function useCardInput(frame: HTMLIFrameElement | null, url: string | null | undefined, takes: CardTakes, onKey?: (key: CardKey) => void, follows?: () => Element | null): void {
  const { keys, wheel, zoom, drag } = takes;
  const pressed = useEffectEvent((key: CardKey) => onKey?.(key));
  const dragged = useEffectEvent(() => follows?.() ?? null);
  useEffect(() => {
    if (frame && url) return watchCardInput(frame, url, { keys, wheel, zoom, drag }, pressed, dragged);
  }, [frame, url, keys, wheel, zoom, drag]);
}

/**
 * Full screen during a show: asking for it, leaving it, and waiting to go
 * back. The browser grants it only for a press in this window, so a show
 * that lost it to the notes window, or started beside that window, waits
 * for the next press on the slide or key.
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';

/** Full screen as the show sees it. */
export interface ShowFullscreen {
  on: boolean;
  /** The browser refused it. */
  denied: boolean;
  /** The next press goes to full screen. */
  waits: boolean;
  /** It was asked for and has not come yet. */
  entering: RefObject<boolean>;
  enter: () => void;
  toggle: () => void;
  wait: (waits: boolean) => void;
  /** Goes to full screen when it waits for a press; false when it does not. */
  resume: () => boolean;
}

/** `onLeft` runs each time full screen ends while the show goes on. */
export function useShowFullscreen(root: RefObject<HTMLElement | null>, onLeft: () => void): ShowFullscreen {
  const [on, setOn] = useState(false);
  const [denied, setDenied] = useState(false);
  const [waits, setWaits] = useState(false);
  const entering = useRef(false);

  const left = useEffectEvent(onLeft);
  useEffect(() => {
    const change = (): void => {
      const now = Boolean(document.fullscreenElement);
      setOn(now);
      if (now) setWaits(false);
      else left();
    };
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  const enter = useCallback(() => {
    setWaits(false);
    const el = root.current;
    if (!el?.requestFullscreen) return;
    entering.current = true;
    const settled = (): void => {
      entering.current = false;
    };
    el.requestFullscreen().then(settled, () => {
      settled();
      setDenied(true);
    });
  }, [root]);

  const toggle = useCallback(() => {
    setWaits(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else enter();
  }, [enter]);

  const resume = useCallback(() => {
    if (!waits || document.fullscreenElement) return false;
    enter();
    return true;
  }, [waits, enter]);

  return { on, denied, waits, entering, enter, toggle, wait: setWaits, resume };
}

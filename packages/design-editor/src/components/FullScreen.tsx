/**
 * Full screen: the button in the toolbar of Prototype view, and the bar with
 * the way out where the browser would not go full screen (and so shows no
 * hint of its own). The bar fades while nothing moves and comes back with the
 * pointer or the keyboard; on a touch screen it stays.
 */

import { uiText } from '../i18n/locale.ts';
import { Maximize, Minimize } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@openartifactsai/ui';
import { Card, ChromeButton, Tip } from '@openartifactsai/editor-kit/react';
import { useComments } from '../services/comments.ts';
import { leaveFullScreen, onScreenPointerMove, toggleFullScreen } from '../services/full-screen.ts';
import { useFullScreen } from '../state/full-screen.ts';
import { useView } from '../state/view.ts';

/** The bar fades this long after the last movement. */
const IDLE_MS = 2_000;

export function FullScreenButton() {
  const screen = useView((s) => s.screen !== null);
  const commenting = useComments((s) => s.on && s.available);
  const on = useFullScreen((s) => s.state !== 'off');
  if (!screen || commenting) return null;
  const label = on ? uiText('Exit full screen') : uiText('Full screen');
  const Icon = on ? Minimize : Maximize;
  return (
    <Tip label={label}>
      <ChromeButton
        square
        className="mx-0.5"
        aria-label={label}
        data-testid="toggle-full-screen"
        // The keyboard stays in the artboard it plays in.
        onMouseDown={(event) => {
          if (document.activeElement?.tagName === 'IFRAME') event.preventDefault();
        }}
        onClick={(event) => toggleFullScreen(event.detail === 0)}
      >
        <Icon className="size-5" strokeWidth={1.5} />
      </ChromeButton>
    </Tip>
  );
}

const TOUCH = '(any-pointer: coarse)';
const hasTouch = (): boolean => matchMedia(TOUCH).matches;
function watchTouch(listener: () => void): () => void {
  const list = matchMedia(TOUCH);
  list.addEventListener('change', listener);
  return () => list.removeEventListener('change', listener);
}

export function FullScreenBar() {
  const shown = useFullScreen((s) => s.state === 'window');
  return shown ? createPortal(<ExitBar />, document.body) : null;
}

function ExitBar() {
  const touch = useSyncExternalStore(watchTouch, hasTouch);
  const bar = useRef<HTMLDivElement>(null);
  const [idle, setIdle] = useState(false);
  const wake = useRef<() => void>(() => {});

  useEffect(() => {
    if (touch) {
      setIdle(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rest = (): void => {
      const element = bar.current;
      if (!element) return;
      if (element.matches(':hover, :has(:focus-visible)') || document.querySelector('[role="dialog"]:not([data-toast]), [role="menu"]')) {
        timer = setTimeout(rest, IDLE_MS);
        return;
      }
      // A click left the focus on a button about to disappear.
      if (element.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      setIdle(true);
    };
    const back = (): void => {
      clearTimeout(timer);
      timer = setTimeout(rest, IDLE_MS);
      setIdle(false);
    };
    wake.current = back;
    back();
    window.addEventListener('pointermove', back, { passive: true });
    const stop = onScreenPointerMove(back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', back);
      stop();
    };
  }, [touch]);

  return (
    <>
      {/* Over an artboard whose pointer the page cannot hear, the corner still brings the bar back. */}
      <div aria-hidden className="fixed right-0 top-0 z-[60] size-3" onPointerEnter={() => wake.current()} />
      <div
        ref={bar}
        role="toolbar"
        aria-label={uiText('Full screen')}
        data-testid="full-window-bar"
        className={cn('fixed right-3 top-3 z-[60] transition-opacity duration-200 motion-reduce:transition-none', idle && 'pointer-events-none opacity-0')}
        onFocus={() => wake.current()}
      >
        <Card className="p-1">
          <Tip label={uiText('Exit full screen')} shortcut="esc">
            <ChromeButton square aria-label={uiText('Exit full screen')} data-testid="leave-full-screen" onClick={leaveFullScreen}>
              <Minimize className="size-5" strokeWidth={1.5} />
            </ChromeButton>
          </Tip>
        </Card>
      </div>
    </>
  );
}

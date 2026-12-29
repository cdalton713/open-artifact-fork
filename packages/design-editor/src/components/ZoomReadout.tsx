import { useEffect, useRef, useState } from 'react';
import { cn } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { announce } from '../services/announce.ts';
import { zoomTo } from '../services/viewport.ts';
import { useView } from '../state/view.ts';

const phone = '(max-width: 599px)';

/** A temporary zoom control beside the toolbar when space permits. */
export function ZoomReadout() {
  const [visible, setVisible] = useState(false);
  const [show, setShow] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const previous = useRef(-Infinity);
  const held = useRef(false);
  const leave = useRef<() => void>(() => {});
  const finding = useView(s => s.findOpen);
  const screen = useView(s => s.screen);
  const percent = useView(s => Math.max(1, Math.round(100 * s.camera.zoom)));
  const top = useView(s => s.toolbarTop);

  useEffect(() => {
    let fade = 0;
    let close = 0;
    let layout = 0;
    const compact = matchMedia(phone);
    const tablet = matchMedia('(any-pointer: coarse)');
    const place = () => {
      const bar = document.querySelector<HTMLElement>('[data-focus-region="tools"]');
      const bounds = bar?.getBoundingClientRect();
      const room = useView.getState().toolbarTop
        ? document.querySelectorAll<HTMLElement>('[data-play-bar="top"]')[1]?.getBoundingClientRect().left
        : window.innerWidth;
      const edge = bounds && room && room - bounds.right >= 80 ? bounds.right + 8 : null;
      setLeft(compact.matches ? null : edge);
      if (!compact.matches && !tablet.matches) setShow(false);
    };
    const reveal = () => {
      if (!compact.matches && !tablet.matches) return;
      place();
      clearTimeout(fade);
      clearTimeout(close);
      setVisible(true);
      setShow(true);
      fade = window.setTimeout(() => {
        if (held.current) return;
        setVisible(false);
        close = window.setTimeout(() => setShow(false), 200);
      }, 3000);
    };
    leave.current = reveal;
    const unsubscribe = useView.subscribe((view, prior) => {
      if (view.camera.zoom !== prior.camera.zoom) reveal();
      if (view.panelOpen !== prior.panelOpen || view.toolbarTop !== prior.toolbarTop) {
        cancelAnimationFrame(layout);
        layout = requestAnimationFrame(place);
      }
    });
    window.addEventListener('resize', place);
    place();
    return () => {
      clearTimeout(fade);
      clearTimeout(close);
      cancelAnimationFrame(layout);
      window.removeEventListener('resize', place);
      unsubscribe();
    };
  }, []);

  if (!show || screen || (left === null && finding)) return null;
  const percentLabel = uiFormat`Zoom ${percent}%`;
  const keep = () => { held.current = true; leave.current(); };
  const release = () => { held.current = false; leave.current(); };
  return (
    <button
      type="button"
      data-zoom-readout=""
      aria-label={percentLabel}
      title={uiText('Double-click for 100%')}
      onPointerEnter={keep}
      onPointerLeave={release}
      onFocus={keep}
      onBlur={release}
      onMouseDown={event => event.preventDefault()}
      onClick={event => {
        const reset = !event.detail || event.detail > 1 || event.timeStamp - previous.current < 500;
        previous.current = event.timeStamp;
        if (!reset) return;
        zoomTo(1);
        announce(uiFormat`Zoom ${100}%`);
      }}
      style={left === null ? undefined : { left }}
      className={cn('pointer-events-auto fixed z-40 h-8 w-[60px] touch-manipulation rounded-lg bg-surface text-xs text-fg tabular-nums shadow-popup transition-opacity duration-200 motion-reduce:transition-none',
        left === null ? 'right-2 top-14' : top ? 'top-4' : 'bottom-4', !visible && 'opacity-0')}
    >
      {percent}%
    </button>
  );
}

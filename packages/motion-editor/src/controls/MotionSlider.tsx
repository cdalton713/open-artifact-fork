import { useLayoutEffect, useRef, type PointerEvent as ReactPointer, type ReactElement } from 'react';
import { SliderInput, type SliderInputProps } from '@openartifactsai/ui';
import { TrackGesture, touchTrack, trackValue } from './slider-track.ts';

function thumbOf(node: Element): Element | null {
  const thumb = node.closest('[data-index], [role="slider"]');
  return node.closest('[data-motion-slider]')?.contains(thumb) ? thumb : null;
}

export function onTouchTrack(event: Pick<PointerEvent, 'target' | 'pointerType'>): boolean {
  return event.target instanceof Element && touchTrack(event.pointerType, navigator.maxTouchPoints, !!thumbOf(event.target));
}

/** Let the shared slider handle its keys, mouse and thumb. Touching its track can also scroll the panel. */
export function MotionSlider({ onGrab, ...props }: SliderInputProps & { onGrab?: (track: Element) => void }): ReactElement {
  const live = useRef({ props, onGrab });
  live.current = { props, onGrab };
  const end = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (props.disabled) end.current?.();
    return () => end.current?.();
  }, [props.disabled]);

  const start = (event: ReactPointer<HTMLDivElement>) => {
    if (event.button !== 0 || props.disabled || !onTouchTrack(event.nativeEvent)) return;
    event.stopPropagation();
    if (!event.isPrimary && props.mixed) end.current?.();
    if (end.current || !event.isPrimary) return;
    const root: HTMLDivElement = event.currentTarget;
    const control = root.firstElementChild?.firstElementChild;
    const thumb = root.querySelector('[data-index]') ?? root.querySelector('[role="slider"]')?.parentElement;
    if (!control || !thumb) return;
    const bounds = control.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const knob = thumb.getBoundingClientRect().width;
    const rtl = getComputedStyle(control).direction === 'rtl';
    const { clientX, clientY, pointerId } = event;
    const press = new TrackGesture({ clientX, clientY, pointerId }, props.mixed);
    const abort = new AbortController();
    const options = { signal: abort.signal, capture: true };
    const stop = () => {
      if (abort.signal.aborted) return;
      abort.abort();
      end.current = null;
      if (control.hasPointerCapture(press.id)) control.releasePointerCapture(press.id);
      if (last !== undefined) live.current.props.onCommit?.(last);
    };
    let last: number | undefined;
    const change = (x: number) => {
      const value = trackValue(x - bounds.left, bounds.width, knob, props, rtl);
      if (value === (last ?? props.value)) return;
      if (last === undefined) live.current.onGrab?.(root);
      last = value;
      live.current.props.onChange(value);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== press.id) return;
      if (props.mixed && e.pointerType === 'touch' && !press.sliding) return;
      press.move(e);
      if (press.dropped) stop();
      else if (press.sliding) change(e.clientX);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== press.id) return;
      if (e.type === 'pointerup' && press.tap && !(props.mixed && e.pointerType === 'touch')) change(clientX);
      stop();
    };
    end.current = stop;
    try {
      control.setPointerCapture(press.id);
    } catch {
      // A synthesized pointer may have no device capture. The window still receives its events.
    }
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', finish, options);
    window.addEventListener('pointercancel', finish, options);
    control.addEventListener('lostpointercapture', (e) => {
      if (e instanceof PointerEvent && e.pointerId === pointerId) stop();
    }, options);
    window.addEventListener('blur', stop, { signal: abort.signal });
    root.addEventListener('touchcancel', stop, options);
    root.addEventListener('touchend', stop, options);
    root.addEventListener('touchmove', (e) => {
      if (e.touches?.length > 1) {
        stop();
        return;
      }
      const finger = e.touches?.[0];
      if (finger && props.mixed && !press.sliding) {
        press.move({ pointerId, clientX: finger.clientX, clientY: finger.clientY });
        if (press.dropped) stop();
        else if (press.sliding) change(finger.clientX);
      }
      if (press.sliding && e.cancelable) e.preventDefault();
    }, { ...options, passive: false });
  };

  return (
    <div
      className="contents [&_[data-index]]:touch-none [&>div>div]:touch-pan-y!"
      data-motion-slider=""
      onPointerDownCapture={start}
      onTouchStartCapture={(event) => { if (end.current) event.stopPropagation(); }}
      onContextMenu={(event) => { if (event.nativeEvent instanceof PointerEvent && onTouchTrack(event.nativeEvent)) event.preventDefault(); }}
    >
      <SliderInput {...props} thumbAlignment={props.thumbAlignment ?? 'edge-client-only'} />
    </div>
  );
}

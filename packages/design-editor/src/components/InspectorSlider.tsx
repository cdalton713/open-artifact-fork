import { useEffect, useRef, useState, type ComponentProps, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { SliderInput } from '@openartifactsai/ui';
import { slideIntent, slideValue } from '../lib/slider-motion.ts';

/** Mouse and keyboard keep the shared slider behavior. Direct manipulation can also be a vertical scroll. */
export function InspectorSlider(props: ComponentProps<typeof SliderInput>): ReactElement {
  const [preview, setPreview] = useState<number | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  useEffect(() => () => cancel.current?.(), []);

  function start(press: ReactPointerEvent<HTMLDivElement>): void {
    if (props.disabled || press.button !== 0 || !['touch', 'pen'].includes(press.pointerType)) return;
    const target = press.target;
    if (!(target instanceof Element) || target.closest('textarea,input:not([type=range])')) return;
    press.stopPropagation();
    if (!press.isPrimary || cancel.current) return;
    const rail = press.currentTarget.querySelector('.design-slider-track')?.getBoundingClientRect();
    const knob = press.currentTarget.querySelector('.design-slider-handle')?.getBoundingClientRect();
    if (!rail || !rail.width || !knob) return;
    const track = !target.closest('.design-slider-handle');
    const { min, max, step = 1, value, thumbAlignment } = props;
    const edge = thumbAlignment?.startsWith('edge') ? knob.width / 2 : 0;
    const width = Math.max(1, rail.width - 2 * edge);
    const { pointerId, clientX: x, clientY: y } = press;
    const ratio = (clientX: number): number => track ? (clientX - rail.left - edge) / width :
      (value - min) / (max - min || 1) + (clientX - x) / width;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let sliding = false;
    const clear = (): void => {
      listeners.abort();
      cancel.current = null;
      setPreview(null);
    };
    cancel.current = clear;
    const move = (point: { clientX: number; clientY: number }): void => {
      if (!sliding) {
        const intent = slideIntent(point.clientX - x, point.clientY - y, track);
        if (intent === 'scroll') return clear();
        if (intent === 'undecided') return;
        sliding = true;
      }
      setPreview(slideValue(ratio(point.clientX), min, max, step));
    };
    window.addEventListener('pointermove', event => {
      if (event.pointerId === pointerId) move(event);
    }, options);
    window.addEventListener('touchmove', event => {
      if (event.touches.length !== 1) return clear();
      move(event.touches[0]!);
      if (sliding && event.cancelable) event.preventDefault();
    }, { ...options, passive: false });
    window.addEventListener('pointerdown', clear, options);
    window.addEventListener('pointercancel', clear, options);
    window.addEventListener('touchcancel', clear, options);
    window.addEventListener('blur', clear, { signal: listeners.signal });
    window.addEventListener('pointerup', event => {
      if (event.pointerId !== pointerId) return clear();
      const changed = sliding || track;
      const result = slideValue(ratio(sliding ? event.clientX : x), min, max, step);
      clear();
      if (!changed || callbacks.current.disabled) return;
      callbacks.current.onChange(result);
      callbacks.current.onCommit?.(result);
    }, options);
  }
  return (
    <div className="contents [&_*]:touch-pan-y!" onPointerDownCapture={start}>
      <SliderInput {...props} value={preview ?? props.value} look={{
        ...props.look,
        track: `design-slider-track ${props.look?.track ?? 'h-1 w-full rounded-full bg-line-strong'}`,
        thumb: `design-slider-handle ${props.look?.thumb ?? 'size-3.5 rounded-full bg-white shadow'}`,
      }} />
    </div>
  );
}

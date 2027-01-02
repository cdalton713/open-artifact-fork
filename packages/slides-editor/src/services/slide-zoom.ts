import { watchCanvasPinches, watchTouchZoom, type TouchZoomView } from '@openartifactsai/editor-kit';
import { useView } from '../state/view.ts';
import { slidesComments } from './comments.ts';

/** The one-slide stage and the DOM canvas handle their own wheels. A pinch over
 * the floating controls uses the same view, including the annotation toolbar.
 * The WebGL canvas has its own Safari pinch tracking in the canvas engine. */
export function watchSlideZoom(surface: HTMLElement, view: Omit<TouchZoomView, 'enabled' | 'native'> & {
  wheel(event: WheelEvent): void;
  zoomTo(scale: number, clientX: number, clientY: number): void;
}): () => void {
  // In canvas edit the corner controls can extend over the neighbouring slide columns.
  const area = surface.closest('main') ?? surface;
  // A mark being drawn goes on while another finger rests on the slide.
  const enabled = (target: EventTarget | null): boolean =>
    !useView.getState().presenting && !slidesComments.annotate?.store.getState().gesture && !(target instanceof Element && target.closest('[data-canvas-neighbours]'));
  const touch = watchTouchZoom(area, { ...view, enabled });
  let pinch: { from: number; at: number } | null = null;
  const wheel = (event: WheelEvent): void => {
    // Safari can send wheels with a pinch. A missing gestureend must not block later scrolling.
    if (pinch && event.timeStamp - pinch.at <= 1000) event.preventDefault();
    else view.wheel(event);
  };
  const onSurface = (event: WheelEvent): void => {
    if (!event.defaultPrevented) wheel(event);
  };
  surface.addEventListener('wheel', onSurface, { passive: false });
  const stop = watchCanvasPinches(area, area, {
    enabled,
    wheel,
    gesture(event) {
      if (touch.pinching()) return;
      if (event.type === 'gesturestart') pinch = { from: view.scale(), at: event.timeStamp };
      else if (event.type === 'gestureend') pinch = null;
      else if (pinch && Number.isFinite(event.scale) && event.scale > 0) {
        pinch.at = event.timeStamp;
        view.zoomTo(pinch.from * event.scale, event.clientX, event.clientY);
      }
    },
  });
  return () => {
    stop();
    touch.stop();
    surface.removeEventListener('wheel', onSurface);
  };
}

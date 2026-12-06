/** How big the page is drawn: a step from the zoom menu, or "fit" (the text as wide as the space beside the panels). */
import { create } from 'zustand';

export type Zoom = number | 'fit';

/** The zoom menu's steps, in percent. */
export const ZOOM_STEPS: readonly number[] = [50, 75, 90, 100, 125, 150, 200];

const MIN = 0.5;
const MAX = 2;

interface ZoomState {
  zoom: Zoom;
  /** The factor "fit" works out to for the space the page has now. */
  fit: number;
}

export const useZoom = create<ZoomState>()(() => ({ zoom: 100, fit: 1 }));

export function setZoom(zoom: Zoom): void {
  useZoom.setState({ zoom });
}

/** The factor that makes text `natural` pixels wide fill `room` pixels, between 50% and 200%. */
export function fitFactor(room: number, natural: number): number {
  if (!(room > 0) || !(natural > 0)) return 1;
  return Math.round(Math.min(MAX, Math.max(MIN, room / natural)) * 100) / 100;
}

/** The scale the text is drawn at. */
export function zoomFactor(zoom: Zoom, fit: number): number {
  return zoom === 'fit' ? fit : zoom / 100;
}

/** What the zoom control reads: the percent the text is drawn at. */
export function zoomLabel(zoom: Zoom, fit: number): string {
  return `${Math.round(zoomFactor(zoom, fit) * 100)}%`;
}

export const useZoomFactor = (): number => useZoom(state => zoomFactor(state.zoom, state.fit));

/** Keeps "fit" worked out while the page's scrolling area changes size; the returned function stops it. */
export function watchFit(scroller: HTMLElement, page: HTMLElement): () => void {
  const measure = () => {
    const style = getComputedStyle(page);
    const natural = parseFloat(style.getPropertyValue('--doc-width'));
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const fit = fitFactor(scroller.clientWidth - padding, natural);
    if (fit !== useZoom.getState().fit) useZoom.setState({ fit });
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(scroller);
  observer.observe(page);
  return () => observer.disconnect();
}

/**
 * How wide a drawn diagram asks to be, and whether some of it is hidden. A diagram takes up to its own width, past the
 * text into the page's margin; where even that would shrink its words too far, it keeps most of its size and its pane
 * scrolls sideways (code.css). Its drawing is also copied from here to be shown on its own (DiagramView.tsx).
 */
import type { Size } from './diagram-zoom.ts';
import { withoutMarks } from './drawn-marks.ts';

/** The width a drawn diagram has at its full size: its view box's, or else the most its style lets it grow to. */
export function diagramWidth(viewBox: string | null, style: string | null): number | null {
  const box = (viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && Number.isFinite(box[2]) && box[2]! > 0) return box[2]!;
  const most = Number.parseFloat(/max-width:\s*([\d.]+)px/.exec(style ?? '')?.[1] ?? '');
  return most > 0 ? most : null;
}

/** A drawn diagram's full size, from its view box, or as it is on the page when it has none. */
export function diagramSize(svg: SVGSVGElement): Size | null {
  const { width: w, height: h } = svg.viewBox?.baseVal ?? {};
  if (w && h) return { w, h };
  const box = svg.getBoundingClientRect();
  return box.width && box.height ? { w: box.width, h: box.height } : null;
}

/** A copy of a drawn diagram that fills the box it is put in, with ids of its own (its styles and arrowheads go by them). */
export function largerDrawing(svg: SVGSVGElement, { w, h }: Size): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  withoutMarks(copy);
  // Without a view box only its frame would grow.
  if (!copy.hasAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${w} ${h}`);
  copy.style.maxWidth = 'none';
  copy.setAttribute('width', '100%');
  copy.setAttribute('height', '100%');
  return svg.id ? copy.outerHTML.replaceAll(svg.id, `${svg.id}-larger`) : copy.outerHTML;
}

/** Marks `pane` with `data-clip="right"` while more of its drawing lies beyond its right edge; returns how to stop. */
export function watchClip(pane: HTMLElement, drawing: Element): () => void {
  const check = () => {
    const more = pane.scrollWidth - pane.clientWidth - pane.scrollLeft > 1;
    if (more === (pane.dataset.clip === 'right')) return;
    if (more) pane.dataset.clip = 'right';
    else delete pane.dataset.clip;
  };
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
  resize?.observe(pane);
  resize?.observe(drawing);
  pane.addEventListener('scroll', check, { passive: true });
  check();
  return () => {
    resize?.disconnect();
    pane.removeEventListener('scroll', check);
    delete pane.dataset.clip;
  };
}

/** Whether a press at `y` (on screen) is on the scrollbar under `pane`, not on what it shows. */
export function onScrollbar(pane: HTMLElement, y: number): boolean {
  const box = pane.getBoundingClientRect();
  // The text may be drawn zoomed: the press and the box are measured on screen, the pane in the text's own pixels.
  const zoom = pane.offsetHeight > 0 ? box.height / pane.offsetHeight : 1;
  return pane.offsetHeight > pane.clientHeight && y > box.top + (pane.clientTop + pane.clientHeight) * zoom;
}

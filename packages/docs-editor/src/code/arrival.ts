/**
 * The first drawing of a block takes the place of the box that stood for it: the box fades and glides to the drawing's
 * size, and a small flowchart comes in part by part, along the way it runs.
 */
interface Point {
  x: number;
  y: number;
}

/** The box a block waits in, as it is on screen. */
export interface WaitingBox {
  bounds: DOMRect;
  fill: string;
  cornersHidden: boolean;
}

const EASING = 'cubic-bezier(.165,.84,.44,1)';
const ARRIVE = 200;
/** How long the parts of a flowchart take to start one after the other, from its first edge to its last. */
const SPREAD = 200;
const RADIUS = '12px';
/** A flowchart of more parts than this comes in as one. */
const MOST_PARTS = 120;
const CORNERS = ':scope > .code-block-bar :is(.code-block-lead, .code-block-head)';

/** The box as it stands, or null where nothing should move: it wasn't in sight yet, or motion is not wanted. */
export function waitingBox(block: HTMLElement, pane: HTMLElement): WaitingBox | null {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const { opacity, backgroundColor } = getComputedStyle(pane);
  if (!(Number.parseFloat(opacity) > 0.99)) return null;
  const corner = block.querySelector(CORNERS);
  return { bounds: block.getBoundingClientRect(), fill: backgroundColor, cornersHidden: corner !== null && Number.parseFloat(getComputedStyle(corner).opacity) < 0.5 };
}

const centre = (element: Element): Point => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
};

const appear = (element: Element, duration = ARRIVE, delay = 0): void => void element.animate([{ opacity: 0, easing: duration === ARRIVE ? EASING : 'linear' }, { opacity: 1 }], { duration, delay, fill: 'backwards' });

const isDashed = (dashes: string): boolean => dashes !== 'none' && dashes.split(/[\s,]+/).some(dash => Number.parseFloat(dash) !== 0);

/** Draws a link from its start; its arrowhead comes with the end of the line. */
function drawLink(path: SVGPathElement, delay: number): void {
  const duration = 190;
  const { strokeDasharray, markerEnd, markerStart } = getComputedStyle(path);
  if (isDashed(strokeDasharray)) {
    appear(path, duration, delay);
    return;
  }
  const length = path.getTotalLength();
  const timing = { duration, delay, fill: 'backwards' } as const;
  const whole = `${length} ${length}`;
  path.animate([{ strokeDasharray: whole, strokeDashoffset: length, easing: EASING }, { strokeDasharray: whole, strokeDashoffset: 0 }], timing);
  if (markerEnd && markerEnd !== 'none') path.animate([{ markerEnd: 'none' }, { markerEnd: 'none', offset: 0.9 }, { markerEnd }], timing);
  if (markerStart && markerStart !== 'none') path.animate([{ markerStart: 'none' }, { markerStart, offset: 0.01 }, { markerStart }], timing);
}

function startOf(path: SVGPathElement): Point {
  const { x, y } = path.getPointAtLength(0);
  const matrix = path.getScreenCTM();
  return matrix ? new DOMPoint(x, y).matrixTransform(matrix) : centre(path);
}

/** How far a point is along the way the nodes run, from 0 to 1. */
export function alongNodes(nodes: readonly Point[], { left, top, width, height }: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): (point: Point) => number {
  const span = (values: number[]) => Math.max(...values) - Math.min(...values);
  const across = span(nodes.map(node => node.x)) > span(nodes.map(node => node.y));
  return ({ x, y }) => Math.min(1, Math.max(0, across ? (x - left) / (width || 1) : (y - top) / (height || 1)));
}

/** Brings a small flowchart in part by part; returns whether it is one. */
function arriveInParts(svg: SVGSVGElement): boolean {
  if (!svg.getAttribute('aria-roledescription')?.startsWith('flowchart')) return false;
  const nodes = [...svg.querySelectorAll('g.node, g.cluster')];
  const links = [...svg.querySelectorAll<SVGPathElement>('g.edgePaths path, path.flowchart-link')].filter(path => path.getTotalLength() > 0);
  const labels = [...svg.querySelectorAll('g.edgeLabel')];
  if (!nodes.length || nodes.length + links.length + labels.length > MOST_PARTS) return false;
  // All places are read before anything moves.
  const centres = nodes.map(centre);
  const along = alongNodes(centres, svg.getBoundingClientRect());
  const starts = links.map(startOf).map(along);
  const middles = labels.map(centre).map(along);
  nodes.forEach((node, index) =>
    node.animate([{ opacity: 0, translate: '0 4px', easing: EASING }, { opacity: 1, translate: '0 0' }], { duration: ARRIVE, delay: along(centres[index]!) * SPREAD, fill: 'backwards' }),
  );
  links.forEach((link, index) => drawLink(link, starts[index]! * SPREAD + 60));
  labels.forEach((label, index) => appear(label, 80, middles[index]! * SPREAD + 170));
  return true;
}

export function playArrival(block: HTMLElement, pane: HTMLElement, { bounds: before, fill, cornersHidden }: WaitingBox): void {
  if (typeof pane.animate !== 'function') return;
  const now = block.getBoundingClientRect();
  const svg = pane.querySelector<SVGSVGElement>(':scope > svg');
  const timing = { duration: ARRIVE };
  if (now.height <= before.height * 3) pane.animate([{ backgroundColor: fill, borderRadius: RADIUS, easing: EASING }, { backgroundColor: 'transparent', borderRadius: RADIUS }], timing);
  if (cornersHidden) for (const corner of block.querySelectorAll(CORNERS)) corner.animate([{ opacity: 0, easing: EASING }, { opacity: 1 }], timing);
  if (!svg || !arriveInParts(svg)) appear(svg ?? pane.firstElementChild ?? pane);
  if (Math.abs(now.height - before.height) > 1) {
    const { boxSizing, paddingTop, paddingBottom } = getComputedStyle(pane);
    const room = boxSizing === 'border-box' ? 0 : Number.parseFloat(paddingTop) + Number.parseFloat(paddingBottom);
    const height = pane.getBoundingClientRect().height - room;
    const glide = pane.animate([{ height: `${Math.max(0, height + before.height - now.height)}px`, easing: EASING }, { height: `${Math.max(0, height)}px` }], timing);
    pane.style.overflow = 'clip';
    const settle = () => void pane.style.removeProperty('overflow');
    glide.finished.then(settle, settle);
  }
  if (Math.abs(now.width - before.width) <= 1 && Math.abs(now.left - before.left) <= 1) return;
  // On the way to its width the diagram is squeezed, not cut.
  block.toggleAttribute('data-gliding', true);
  const glide = block.animate([{ width: `${before.width}px`, transform: `translateX(${before.left - now.left}px)`, easing: EASING }, { width: `${now.width}px`, transform: 'translateX(0)' }], timing);
  const settle = () => block.removeAttribute('data-gliding');
  glide.finished.then(settle, settle);
}

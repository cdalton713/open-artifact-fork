/** Extra CSS needed even when a value agrees with a bare element of this type. */
export function paintDependency(name: string, read: (key: string) => string | undefined, defaults: ReadonlyMap<string, string>): boolean {
  const changed = (key: string) => read(key) !== defaults.get(key);
  if (name === 'perspective-origin') return changed('perspective');
  if (name === 'transform-origin') return ['rotate', 'transform', 'offset-path', 'scale'].some(changed);
  const at = name.lastIndexOf('-');
  const line = name.slice(0, at);
  if (!['border-bottom', 'border-right', 'border-top', 'border-left', 'outline', 'text-decoration', 'row-rule', 'column-rule'].includes(line)) return false;
  switch (name.slice(at + 1)) {
    case 'color': return read(name) !== read('color');
    case 'width': return changed(`${line}-style`);
    default: return false;
  }
}

const px = (value: string): number => parseFloat(value) || 0;

export type Mirror = readonly [number, number];

/** Project the local axes through 2D transforms. An outer reflection can undo the one in the selection. */
export function selectionMirror(root: Element, read = getComputedStyle): Mirror | undefined {
  let x = 1, y = 0, reversed = false;
  let candidate: Mirror | undefined;
  for (let el: Element | null = root; el; el = el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as ShadowRoot).host) {
    const css = read(el);
    if (css.display === 'contents') continue;
    if (css.display === 'inline' && !(el as SVGElement).ownerSVGElement && !el.matches('img, video, canvas, svg, iframe, button, input, select, textarea')) continue;
    if (css.offsetPath && css.offsetPath !== 'none') return;
    const { transform, rotate } = css;
    if (rotate?.includes(' ') || (transform && transform !== 'none' && !transform.startsWith('matrix('))) return;
    const values = css.scale && css.scale !== 'none' ? css.scale.split(' ').map(Number) : [1];
    if (values.length > 2) return;
    const [sx = 1, sy = sx] = values;
    const [a = 1, b = 0, c = 0, d = 1] = transform?.startsWith('matrix(') ? transform.slice(7, -1).split(',').map(Number) : [];
    const angle = px(rotate) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const u = (a * x + c * y) * sx;
    const v = (b * x + d * y) * sy;
    x = cos * u - sin * v;
    y = sin * u + cos * v;
    const determinant = (a * d - b * c) * sx * sy;
    if (!determinant) return;
    if (determinant < 0) reversed = !reversed;
    if (el === root) {
      if (reversed) candidate = x > 1e-6 ? [1, -1] : [-1, 1];
      else if (x < 0 && Math.abs(y) + Math.abs(cos * sx * c - sin * sy * d) < 1e-6) candidate = [-1, -1];
      if (!candidate) return;
    }
  }
  return candidate && (candidate[0] === candidate[1] ? !reversed && x < 1e-6 : reversed) ? candidate : undefined;
}

/** Choose a group's own paint. A local panel that doesn't cover the viewport must keep its size. */
export function sizePagePaint(drawing: Element, page: Document, area: { x: number; y: number; width: number; height: number }): void {
  const layer = '[data-stacking-layer="rootBackgroundAndBorders"]';
  const direct = (name: string) => {
    const group = drawing.querySelector(`g[data-tag="${name}"]`);
    return group?.querySelector(`:scope > rect, :scope > ${layer} > rect`);
  };
  let paint = direct('html') ?? direct('body');
  if (!paint) {
    const back = drawing.querySelector(`${layer} > rect`);
    if (!back) return;
    const viewport = page.documentElement;
    const height = Math.min(viewport.clientHeight, page.defaultView?.innerHeight ?? Infinity);
    if (!(Number(back.getAttribute('width')) + 1 >= viewport.clientWidth && Number(back.getAttribute('height')) + 1 >= height)) return;
    paint = back;
  }
  for (const key of ['x', 'y', 'height', 'width'] as const) paint.setAttribute(key, String(area[key]));
}

/** The CSS viewport of the outer SVG, including the parts outside its content box. */
export function svgSize(style: CSSStyleDeclaration, bounds: Pick<DOMRect, 'width' | 'height'>) {
  const zoom = px(style.zoom) || 1;
  const side = (name: 'width' | 'height', edges: string[]) => {
    const value = style.getPropertyValue(name);
    if (!value?.endsWith('px')) return bounds[name];
    const box = style.boxSizing === 'border-box' ? 0 : edges.reduce((total, edge) =>
      total + px(style.getPropertyValue(`border-${edge}-width`)) + px(style.getPropertyValue(`padding-${edge}`)), 0);
    return Math.round((px(value) + box) * zoom) || bounds[name];
  };
  return { width: side('width', ['left', 'right']), height: side('height', ['top', 'bottom']) };
}

/** A stroke projects onto each axis independently. The editor and the template definitions don't contribute ink. */
export function paintRoom(element: Element, width: number, height: number, read = getComputedStyle) {
  const style = read(element);
  const edge = style.outlineStyle === 'auto' || style.outlineStyle === 'none' ? 0 : Math.max(0, px(style.outlineWidth) + px(style.outlineOffset));
  let x = edge, y = edge;
  if (element.localName === 'svg' && style.overflowX === 'visible' && style.overflowY === 'visible') {
    const shapes = element.querySelectorAll<SVGGraphicsElement>('rect, circle, path, polygon, ellipse, polyline, line');
    const offsetX = px(style.borderLeftWidth) + px(style.paddingLeft);
    const offsetY = px(style.borderTopWidth) + px(style.paddingTop);
    const unplaced = !!style.getPropertyValue('-moz-appearance') && ['rotate', 'translate', 'scale', 'transform'].some(name => style.getPropertyValue(name) !== 'none');
    for (let index = 0; index < Math.min(500, shapes.length); index++) {
      const shape = shapes[index]!;
      if (shape.ownerSVGElement !== element || !shape.getClientRects().length || shape.closest('defs, clipPath, pattern, symbol, marker, mask, [data-dc-svg-mark]')) continue;
      const ink = read(shape);
      if (ink.visibility !== 'visible' || ink.opacity === '0' || ink.strokeOpacity === '0' || ink.stroke === 'none' || ink.stroke === 'transparent' || (ink.stroke.startsWith('rgba(') && ink.stroke.endsWith(', 0)')) || ink.strokeWidth.includes('%')) continue;
      const matrix = shape.getCTM();
      if (!matrix) continue;
      const bounds = shape.getBBox();
      const marker = [ink.markerStart, ink.markerEnd].some(value => value && value !== 'none');
      const extent = px(ink.strokeWidth) * (marker ? 2.5 : ink.strokeLinecap === 'square' ? Math.SQRT1_2 : 0.5);
      const reach = (u: number, v: number, t: number, total: number) => {
        const stroke = ink.vectorEffect === 'non-scaling-stroke' ? extent : extent * Math.hypot(u, v);
        const middle = u * (bounds.x + bounds.width / 2) + v * (bounds.y + bounds.height / 2) + t;
        const span = (Math.abs(u) * bounds.width + Math.abs(v) * bounds.height) / 2;
        const space = unplaced ? 0 : Math.max(0, Math.min(middle, total - middle) - span);
        return Math.min(100, stroke - space);
      };
      x = Math.max(x, reach(matrix.a, matrix.c, matrix.e + offsetX, width));
      y = Math.max(y, reach(matrix.b, matrix.d, matrix.f + offsetY, height));
    }
  }
  return { x: Math.ceil(x), y: Math.ceil(y) };
}

/** Isolate a positioned box without losing its stacking context or its children's containing block. */
export function localPosition(style: CSSStyleDeclaration): string[] {
  const out: string[] = [];
  if (style.position !== 'static' && style.display !== 'inline') out.push('position:relative');
  if (style.zIndex === 'auto' && ['fixed', 'sticky'].includes(style.position)) out.push('z-index:0');
  if (['scale', 'translate', 'rotate', 'transform'].some(key => (style.getPropertyValue(key) || 'none') !== 'none')) out.push('transform:translate(0)');
  return out;
}

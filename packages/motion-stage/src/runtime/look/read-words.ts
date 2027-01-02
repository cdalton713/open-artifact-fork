import { colorAlpha } from './boxes.ts';
import { lineOwner, visibility } from './frame-checks.ts';
import type { ReadingSample } from './reading.ts';

type Edges = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
function meet(area: Edges, { left, top, right, bottom }: Edges): Edges {
  return {
    left: Math.max(left, area.left),
    right: Math.min(right, area.right),
    top: Math.max(top, area.top),
    bottom: Math.min(bottom, area.bottom),
  };
}

/** Bounds of the common CSS reveals, in viewport coordinates. Ignore an unrecognised shape. */
function reveal(element: Element, path: string): Edges | null {
  const match = /^(inset|polygon|circle|ellipse)\((.*)\)$/.exec(path);
  if (!match) return null;
  const rect = element.getBoundingClientRect();
  const [w, h] = element instanceof HTMLElement ? [element.offsetWidth || rect.width, element.offsetHeight || rect.height] : [rect.width, rect.height];
  const dist = (length: string | undefined, reference: number): number => {
    if (!length || !/^-?[\d.]+(?:%|px)?$/.test(length)) return NaN;
    return parseFloat(length) * (length.endsWith('%') ? reference / 100 : 1);
  };
  const sx = rect.width / w;
  const sy = rect.height / h;
  const body = match[2]!.split(/\s+round\s+/)[0]!;
  let limits: number[];
  if (match[1] === 'inset') {
    const [a, b = a, c = a, d = b] = body.split(/\s+/);
    limits = [dist(d, w), dist(a, h), w - dist(b, w), h - dist(c, h)];
  } else if (match[1] === 'polygon') {
    const points = body.split(',').filter((p) => !/^(?:evenodd|nonzero)$/.test(p.trim())).map((p) => p.trim().split(/\s+/));
    const xs = points.map(([x]) => dist(x, w));
    const ys = points.map(([,y]) => dist(y, h));
    limits = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  } else {
    const [radii, pivot = '50% 50%'] = body.split(/\s+at\s+/);
    const [a, b] = pivot.split(/\s+/);
    const [x, y] = [dist(a, w), dist(b, h)];
    const [rx, ry] = radii!.split(/\s+/);
    const radius = dist(rx, match[1] === 'circle' ? Math.hypot(w, h) / Math.SQRT2 : w);
    const vertical = match[1] === 'circle' ? radius : dist(ry, h);
    limits = [x - radius, y - vertical, x + radius, y + vertical];
  }
  if (!limits.every(Number.isFinite)) return null;
  return { left: rect.left + sx * limits[0]!, top: rect.top + sy * limits[1]!, right: rect.left + sx * limits[2]!, bottom: rect.top + sy * limits[3]! };
}

function visibleArea(owner: Element, stage: Element, view: Edges): Edges | null {
  let edges = view;
  let transform: DOMMatrix | undefined;
  for (let at: Element | null = owner; at && at !== stage; at = at.parentElement) {
    const css = getComputedStyle(at);
    if (css.display === 'contents') continue;
    if (css.backfaceVisibility === 'hidden' && !transform && typeof DOMMatrix === 'function') transform = new DOMMatrix();
    if (transform && css.transform !== 'none') transform.preMultiplySelf(new DOMMatrix(css.transform));
    if (at !== owner && (css.overflowX !== 'visible' || css.overflowY !== 'visible')) edges = meet(edges, at.getBoundingClientRect());
    if (css.clipPath !== 'none') edges = meet(edges, reveal(at, css.clipPath) ?? edges);
  }
  return transform && transform.m33 < -1e-6 ? null : edges;
}

const OUTSIDE = '.film-caption,[data-film-held],[data-film-title],style,script';

export function sampleWords(stage: Element): ReadingSample[] {
  const view = stage.getBoundingClientRect();
  const shortSide = Math.min(view.width, view.height);
  if (shortSide <= 0) return [];
  const doc = stage.ownerDocument;
  const text = doc.createTreeWalker(stage, NodeFilter.SHOW_TEXT);
  const groups = new Map<Element, ReadingSample>();
  const bounds = new Map<Element, Edges | null>();
  const visible = visibility(stage);
  const range = doc.createRange();
  const minHeight = shortSide * 0.039;
  for (let count = 0; count < 1500; count++) {
    const node = text.nextNode();
    if (!node) break;
    const parent = node.parentElement;
    if (!parent || parent.closest(OUTSIDE) || visible(parent) < 0.5) continue;
    const filter = parent.closest<HTMLElement>('[style*="opacity("]')?.style.filter;
    if (filter && parseFloat(/opacity\(([^)]+)/.exec(filter)?.[1] ?? '') < 0.5) continue;
    const owner = lineOwner(parent, stage);
    const current = groups.get(owner);
    if (!node.nodeValue?.trim()) {
      if (current) current.text += ' ';
      continue;
    }
    range.selectNodeContents(node);
    if ((range.getClientRects()[0]?.height ?? 0) < minHeight) continue;
    const css = getComputedStyle(parent);
    const outlined = parseFloat(css.webkitTextStrokeWidth) > 0 || [css, getComputedStyle(owner)].some((s) => s.backgroundClip.includes('text'));
    if (!outlined && colorAlpha(css.webkitTextFillColor || css.color) < 0.15) continue;
    if (!bounds.has(parent)) bounds.set(parent, visibleArea(parent, stage, view));
    const limits = bounds.get(parent);
    if (!limits) continue;
    const rect = range.getBoundingClientRect();
    const { left, right, top, bottom } = meet(limits, rect);
    if (right <= left || bottom <= top || (right - left) * (bottom - top) < 0.6 * rect.width * rect.height) continue;
    const line = current ?? { text: '', owner, main: owner.closest('.words') !== null };
    if ((node.previousSibling ?? parent.previousSibling)?.nodeName === 'BR') line.text += ' ';
    line.text += node.nodeValue;
    groups.set(owner, line);
  }
  return [...groups.values()];
}

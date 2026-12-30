import type { LayerWrap } from '../../protocol.ts';
import { srect } from '../kit/geometry.ts';
import { insets, wordsBox } from '../layers/line-box.ts';
import { laidOn, paints, pictured } from '../layers/parts.ts';
import { stageElement } from '../stage-size.ts';
import { originalOf } from './copies.ts';
import type { Entry } from './entry.ts';
import { flatTransform } from './place.ts';
import { LAID, MARK, marks, state, toldAt } from './state.ts';
import { typeSeen } from './type-style.ts';

type Side = LayerWrap['side'];
export interface LineFit {
  anchor: Side;
  width: number;
  minimum: number;
  shift: number;
  margins: [number, number] | null;
  row: boolean;
  single: boolean;
}

const sideOf = (fraction: number): Side => fraction >= 0.75 ? 1 : fraction >= 0.25 ? 0.5 : 0;
const aligned = (name: string | null): Side => name === 'right' ? 1 : name === 'center' ? 0.5 : 0;
const nameOf = (side: Side): string => side === 1 ? 'right' : side === 0.5 ? 'center' : 'left';

export function widthRule(selector: string, width: number): string {
  const declarations = [
    'box-sizing:border-box', 'width:' + width + 'px', 'max-width:none', 'min-width:min-content',
    'flex-wrap:wrap', 'max-height:none', 'min-height:min-content',
  ];
  return selector + '{' + declarations.join('!important;') + '!important}' + selector + ',' + selector + ' *{text-wrap:wrap!important}';
}

function offset(cs: CSSStyleDeclaration, width: number): number {
  const percent = (cs.translate || 'none').split(' ')[0] ?? '';
  return (flatTransform(cs)?.e ?? 0) + (percent.endsWith('%') ? parseFloat(percent) * width / 100 : 0);
}

/** Measure the layout's response to reducing a line to its longest word. Inline styles stay intact. */
function narrow(el: HTMLElement, available: number, ancestors: Map<HTMLElement, number>, row: boolean) {
  const probe = 'data-film-width-probe';
  const key = '[' + probe + ']';
  const rules = el.ownerDocument.createElement('style');
  rules.textContent = '@layer film-laid{' + widthRule(key, 0) + key + '{flex:none!important}' +
    key + '[data-film-width-probe="zero"]{min-width:0!important}}';
  const saved = el.getAttribute(probe);
  el.ownerDocument.head.append(rules);
  try {
    el.setAttribute(probe, '');
    const minimum = el.offsetWidth;
    if (available - minimum < 8) el.setAttribute(probe, 'zero');
    let container: HTMLElement | undefined;
    for (const [holder, width] of ancestors) {
      if (width !== holder.offsetWidth || (row && holder === el.parentElement)) container = holder;
    }
    const width = el.offsetWidth;
    return { container, minimum, width, box: srect(el), offset: offset(getComputedStyle(el), width) };
  } finally {
    if (saved === null) el.removeAttribute(probe);
    else el.setAttribute(probe, saved);
    rules.remove();
  }
}

export function measureLine(el: HTMLElement): LineFit | undefined {
  if (!el.parentElement || !el.offsetWidth) return;
  const width = el.offsetWidth;
  const cs = getComputedStyle(el);
  const parent = getComputedStyle(el.parentElement);
  const row = parent.display.includes('flex') && parent.flexDirection.startsWith('row');
  const outer = srect(el);
  if (!outer.w) return;
  const words = wordsBox(el);
  const scale = outer.w / width;
  const [left, right] = insets(cs);
  const free = words ? width - left - right - words.w / scale : 0;
  const font = parseFloat(cs.fontSize);
  const loose = free > (cs.textAlign === 'start' ? font / 2 : 2);
  const parents = new Map<HTMLElement, number>();
  const stage = stageElement();
  for (let p: HTMLElement | null = el.parentElement; p && p !== stage; p = p.parentElement) parents.set(p, p.offsetWidth);
  const start = offset(cs, width);
  const test = narrow(el, width, parents, row && !parent.justifyContent.includes('space-'));
  let anchor: Side;
  if (words && loose) {
    anchor = /flex|grid/.test(cs.display) ? sideOf(((words.x - outer.x) / scale - left) / free) : aligned(typeSeen(cs).align);
  } else {
    // The edge that moved least remains fixed, accounting for a transform about a point inside the line.
    const zoom = flatTransform(cs)?.a ?? 1;
    const motion = (test.box.x - outer.x) / (outer.w - test.box.w);
    anchor = sideOf(zoom * motion + (1 - zoom) * (parseFloat(cs.transformOrigin) / width));
  }
  const follows = !loose && test.container && !pictured(test.container, new Map());
  const shift = (start - test.offset) / (width - test.width);
  return {
    anchor, width, minimum: test.minimum, row,
    shift: Number.isFinite(shift) ? shift : 0,
    single: !!words && cs.textAlign === 'start' && words.h / scale < font * 1.8,
    margins: follows ? null : [parseFloat(cs.marginLeft) || 0, parseFloat(cs.marginRight) || 0],
  };
}

function chosen(entry: Entry) {
  const [width, edge] = String(entry.pairs.wide?.v).split(' ');
  return { px: Number(width), side: aligned(edge ?? null) };
}

/** Leave the rest of the row in place. A shrink-wrapped parent follows its contents instead. */
export function spacingRule(fit: LineFit, side: Side, width: number): string {
  let css = '';
  if (fit.margins) {
    const space = fit.width - width;
    const start = (side + fit.shift) * space;
    css += 'margin-left:' + (fit.margins[0] + start) + 'px!important;';
    css += 'margin-right:' + (fit.margins[1] + space - start) + 'px!important;';
  }
  if (fit.row) css += 'flex:none!important;';
  if (fit.single) css += 'text-align:' + nameOf(side) + '!important;';
  return css;
}

export function fitRules(lo: number): string {
  let text = '';
  state.list.forEach((entry, index) => {
    if (!entry.pairs.wide) return;
    const told = entry.told.get(lo);
    if (!told || !told.verdict.holds.wide || !told.verdict.fit) return;
    const { px, side } = chosen(entry);
    const declarations = spacingRule(told.verdict.fit, side, px);
    if (declarations) text += '[' + MARK + '="' + index + '"][' + LAID + '~="wide"]{' + declarations + '}';
  });
  return text && '@layer film-laid{' + text + '}';
}

/** The layer's current size and minimum in CSS pixels, with its horizontal anchor and transform origin. */
export function wrapFor(el: Element, inner: boolean): LayerWrap | undefined {
  const source = originalOf(el);
  if (!(el instanceof HTMLElement && source instanceof HTMLElement && el.offsetWidth)) return;
  const cs = getComputedStyle(el);
  const matrix = flatTransform(cs);
  if (!matrix || Math.abs(matrix.b) >= 0.1 * matrix.a) return;
  if (!laidOn(el, 'turn') && cs.rotate !== 'none' && !(cs.rotate.endsWith('deg') && Math.abs(parseFloat(cs.rotate)) < 6)) return;
  const previous = source.getAttribute(LAID);
  const own = el.offsetWidth;
  const inset: LayerWrap['inset'] = inner ? insets(cs) : [0, 0];
  const origin = (parseFloat(cs.transformOrigin) - matrix.e) / own;
  try {
    if (previous) source.setAttribute(LAID, previous.split(' ').filter((k) => k !== 'turn' && k !== 'size').join(' '));
    const fit = measureLine(source);
    if (!fit) return;
    const e = marks(el);
    const selected = e?.pairs.wide && laidOn(el, 'wide') ? chosen(e) : { side: fit.anchor };
    return { own, inset, origin, least: fit.minimum, ...selected };
  } finally {
    if (previous) source.setAttribute(LAID, previous);
  }
}

let origins: HTMLStyleElement | undefined;

/** Keep the common edge stable as differently sized lines appear and the group is scaled. */
export function groupOrigins(layerFor: Map<Element, Entry>, lo: number): void {
  let css = '';
  let n = 0;
  for (const [el, edit] of layerFor) {
    if (!edit.each || !edit.pairs.size || !(el instanceof HTMLElement)) continue;
    const verdict = toldAt(edit, lo)?.verdict;
    if (!verdict?.fit || !verdict.holds.size) continue;
    const side = verdict.holds.wide ? chosen(edit).side : verdict.fit.anchor;
    const style = getComputedStyle(el);
    const matrix = flatTransform(style);
    const pivot = (matrix?.a ?? 1) * (parseFloat(style.transformOrigin) - el.offsetWidth * side) - (matrix?.e ?? 0);
    const change = Number(edit.pairs.size.v) - Number(verdict.own.size);
    if (!Number.isFinite(pivot * change) || !pivot || !change) continue;
    const key = 'anchor-' + n++;
    const [dx = 0, dy = 0] = (style.translate || 'none').split(' ').map((value, index) =>
      value.endsWith('%') ? parseFloat(value) / 100 * (index ? el.offsetHeight : el.offsetWidth) : parseFloat(value) || 0);
    el.setAttribute(LAID, el.getAttribute(LAID) + ' ' + key);
    css += '[' + MARK + '][' + LAID + '~="' + key + '"]{translate:' + (dx + pivot * change) + 'px ' + dy + 'px!important}';
  }
  if (!css || !state.sheet) return;
  origins ??= document.createElement('style');
  if (state.sheet.nextSibling !== origins) state.sheet.after(origins);
  const rule = '@layer film-laid{' + css + '}';
  if (origins.textContent !== rule) origins.textContent = rule;
}

export function wrappedBoxes() {
  const shown = new Map<Entry, { el: Element; opacity: number }>();
  for (const el of state.marked) {
    if (!laidOn(el, 'wide')) continue;
    const entry = marks(el);
    if (!entry) continue;
    const cs = getComputedStyle(el);
    const opacity = parseFloat(cs.opacity);
    if (entry.each && (opacity <= (shown.get(entry)?.opacity ?? 0) || cs.visibility !== 'visible' || !el.getClientRects().length)) continue;
    shown.set(entry, { el, opacity });
  }
  return Array.from(shown).flatMap(([{ id }, { el }]) => {
    const box = paints(getComputedStyle(el), el) ? srect(el) : wordsBox(el);
    return box ? [{ id, ...box }] : [];
  });
}

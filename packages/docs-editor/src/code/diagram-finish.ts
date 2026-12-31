/**
 * What is changed in a diagram once the renderer has drawn it: people in a sequence get a tile with a figure, decisions,
 * ends of a flow and grounds the source colours are marked for the sheet (diagram-theme.ts), arrowheads are redrawn small
 * and even, and a pie's names go where the whole pie still fits a narrow page.
 */
import { relativeLuminance, toRgba } from '@openartifactsai/ui/color';
import { groupMessages } from './diagram-parts.ts';
import { MARK_SCALE } from './diagram-theme.ts';

const SVG = 'http://www.w3.org/2000/svg';

type Attributes = Readonly<Record<string, string | number>>;

function put(element: Element | null | undefined, attributes: Attributes): void {
  for (const [key, value] of Object.entries(attributes)) element?.setAttribute(key, String(value));
}

function make(name: string, attributes: Attributes, ...children: Element[]): Element {
  const made = document.createElementNS(SVG, name);
  put(made, attributes);
  made.append(...children);
  return made;
}

const numberOf = (element: Element, name: string): number | null => {
  const value = Number.parseFloat(element.getAttribute(name) ?? '');
  return Number.isFinite(value) ? value : null;
};

/** The numbers written in an attribute, in order. */
export const numbersIn = (text: string | null | undefined): number[] => (text ?? '').match(/-?(?=\.?\d)\d*(?:\.\d*)?(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];

const rounded = (value: number): number => Math.round(value * 100) / 100;

const TILE = 44;
const FIGURE = 28;
/** The figure is drawn on a 24-unit square. */
const FIGURE_UNITS = 24;
/** The tile starts this far below the top of the head it replaces, so its name keeps its place under it. */
const TILE_DROP = 13;

/** Replaces the stick figures of a sequence with tiles. */
function drawPeople(svg: Element): void {
  for (const actor of svg.querySelectorAll('g.actor-man')) {
    const sticks = [...actor.children].filter(child => child.localName === 'line');
    const head = [...actor.children].find(child => child.localName === 'circle');
    const [x, y, r] = head ? [numberOf(head, 'cx'), numberOf(head, 'cy'), numberOf(head, 'r')] : [null, null, null];
    if (!head || !sticks.length || x === null || y === null || r === null) continue;
    const top = y - r + TILE_DROP;
    const inset = (TILE - FIGURE) / 2;
    const place = `translate(${rounded(x - FIGURE / 2)} ${rounded(top + inset)}) scale(${rounded(FIGURE / FIGURE_UNITS)})`;
    const person = make(
      'g',
      { class: 'diagram-person' },
      make('rect', { class: 'diagram-person-tile', x: rounded(x - TILE / 2), y: rounded(top), width: TILE, height: TILE, rx: 10, ry: 10 }),
      make(
        'g',
        { transform: place },
        make('circle', { class: 'diagram-person-glyph', cx: 12, cy: 7.75, r: 3.5 }),
        make('path', { class: 'diagram-person-glyph', d: 'M5.5 18.25a6.5 4.5 0 0 1 13 0c0 .8-.6 1.4-1.4 1.4H6.9c-.8 0-1.4-.6-1.4-1.4Z' }),
      ),
    );
    for (const stick of [head, ...sticks]) stick.remove();
    actor.prepend(person);
  }
}

/** Whether four points stand on their corners, as a decision does. */
export function isDiamond(points: string | null): boolean {
  const [ax, ay, bx, by, cx, cy, dx, dy, ...more] = numbersIn(points);
  if (dy === undefined || more.length) return false;
  const near = (one: number, other: number) => Math.abs(one - other) < 0.75;
  const cornered = (near(ax!, cx!) && near(by!, dy)) || (near(ay!, cy!) && near(bx!, dx!));
  return cornered && !near(ax!, bx!) && !near(ay!, by!);
}

/** Whether a box's corners are so round that its sides are half circles. */
export const isPill = (height: number, radius: number): boolean => height > 0 && radius >= height / 2 - 0.5;

/** An arc in a path, whose radii are not turned. */
const ARC = /(?<!\w)[Aa]\s*[\d.]+[ ,][\d.]+\s+0/;

function markShapes(svg: Element): void {
  for (const node of svg.querySelectorAll('g.node')) {
    const shape = (name: string) => [...node.children].find(child => child.localName === name);
    if (isDiamond(shape('polygon')?.getAttribute('points') ?? null)) {
      node.classList.add('diagram-decision');
      continue;
    }
    const circle = shape('circle');
    const box = shape('rect');
    const end = circle && !circle.matches('.state-start, .state-end');
    const pill = box && isPill(numberOf(box, 'height') ?? 0, numberOf(box, 'rx') ?? 0);
    // A stadium is drawn as a path whose sides are arcs.
    const arcs = !box && [...node.children].some(child => child.localName === 'path' && ARC.test(child.getAttribute('d') ?? ''));
    if (end || pill || arcs) node.classList.add('diagram-terminal');
  }
}

/** Where black words and white ones read equally well: a ground this light or lighter wants dark words. */
const PALE_FROM = 0.179;
/** A ground more see-through than this is read against what is under it. */
const SOLID_FROM = 0.9;

/** Whether a colour the source gives a ground is light or dark; null for one that is see-through or cannot be read. */
export function groundShade({ fill, opacity, fillOpacity }: Pick<CSSStyleDeclaration, 'fill' | 'opacity' | 'fillOpacity'>): 'pale' | 'deep' | null {
  const colour = opacity || fillOpacity ? null : toRgba(fill);
  if (!colour || colour.a < SOLID_FROM) return null;
  return relativeLuminance(colour) < PALE_FROM ? 'deep' : 'pale';
}

function markGrounds(svg: Element): void {
  for (const part of svg.querySelectorAll('g.node, g.cluster')) {
    const ground = [...part.children].find(child => (part.classList.contains('node') ? child.classList.contains('label-container') : child.localName === 'rect'));
    const shape = ground?.localName === 'g' ? ground.firstElementChild : ground;
    const shade = shape instanceof SVGElement && groundShade(shape.style);
    if (shade) part.classList.add(`diagram-on-${shade}`);
  }
}

const ARROW = /-(?:(?:point|barb)(?<side>Start|End)|arrowhead)(?:-margin)?(?:_\w*)?$/;
const HEAD_LENGTH = 7;
const HEAD_HEIGHT = 6;

/** Where a redrawn arrowhead meets its line: as far past the line's end as the one it replaces reached, up to its length. */
export function arrowAnchor(points: readonly number[], refX: number, scale: number, start: boolean): number {
  const across = points.filter((_value, at) => at % 2 === 0);
  const tip = across.length ? (start ? Math.min(...across) : Math.max(...across)) : refX;
  const past = Math.min(HEAD_LENGTH, Math.max(0, (start ? refX - tip : tip - refX) * scale));
  return rounded(start ? past : HEAD_LENGTH - past);
}

function drawMarks(svg: Element): void {
  for (const marker of svg.querySelectorAll('marker')) {
    if (marker.id.endsWith('-sequencenumber')) continue;
    const width = numberOf(marker, 'markerWidth') ?? 0;
    const height = numberOf(marker, 'markerHeight') ?? 0;
    const box = numbersIn(marker.getAttribute('viewBox'));
    const arrow = ARROW.exec(marker.id);
    if (arrow) {
      const start = arrow.groups?.side === 'Start';
      const shape = marker.querySelector('path,polygon');
      const points = numbersIn(shape?.getAttribute(shape.localName === 'polygon' ? 'points' : 'd'));
      const scale = box.length === 4 && box[2]! > 0 && width > 0 ? width / box[2]! : 1;
      const anchor = arrowAnchor(points, numberOf(marker, 'refX') ?? 0, scale, start);
      const head = make('path', { d: start ? `M0,${HEAD_HEIGHT / 2} L${HEAD_LENGTH},0 L${HEAD_LENGTH},${HEAD_HEIGHT} Z` : `M${HEAD_LENGTH},${HEAD_HEIGHT / 2} L0,0 L0,${HEAD_HEIGHT} Z` });
      // A colour the source gave this line's arrow.
      for (const paint of ['fill', 'stroke']) {
        const given = shape?.getAttribute(paint);
        if (given) head.setAttribute(paint, given);
      }
      marker.removeAttribute('viewBox');
      put(marker, { markerUnits: 'userSpaceOnUse', markerWidth: HEAD_LENGTH, markerHeight: HEAD_HEIGHT, refX: anchor, refY: HEAD_HEIGHT / 2 });
      if (!marker.getAttribute('orient')) marker.setAttribute('orient', 'auto');
      marker.replaceChildren(head);
      marker.classList.add('diagram-arrow');
      continue;
    }
    if (!width || !height) continue;
    const scale = marker.id.endsWith('-crosshead') ? 1 : MARK_SCALE;
    if (box.length !== 4) marker.setAttribute('viewBox', `0 0 ${width} ${height}`);
    put(marker, { markerUnits: 'userSpaceOnUse', markerWidth: rounded(width * scale), markerHeight: rounded(height * scale) });
    marker.classList.add('diagram-mark');
  }
}

/** The side of the square a pie is drawn in, and how far apart its names are. */
const PIE = 450;
const NAME_ROW = 27;
/** Names that start further out than this are left where they are. */
const NAMES_REACH = 145;
/** A slice smaller than this has no room for its share. */
const THIN = 5;

/** A pie whose names can go below it is laid out so that all of it fits a narrow page. */
function fitPie(svg: SVGSVGElement): void {
  if (svg.getAttribute('aria-roledescription') !== 'pie') return;
  const names = [...svg.querySelectorAll('g.legend')];
  const [namesLeft = 0, namesTop] = numbersIn(names[0]?.getAttribute('transform'));
  const [left, top, , height] = numbersIn(svg.getAttribute('viewBox'));
  const slices = svg.querySelector('.pieOuterCircle')?.parentElement;
  if (namesTop === undefined || height === undefined || namesLeft >= 0 || namesLeft < -NAMES_REACH || !(slices?.getAttribute('transform') ?? 'translate(0,').startsWith('translate(0,')) return;
  const width = PIE - 2 * left!;
  const tall = names.length * NAME_ROW;
  const beside = height <= PIE;
  let row = beside ? -tall / 2 : namesTop;
  for (const name of names) {
    put(name, { transform: `translate(${namesLeft},${row})` });
    put(name.querySelector('text'), { y: 9, dy: '0.35em' });
    row += NAME_ROW;
  }
  if (slices?.hasAttribute('transform')) slices.setAttribute('transform', `translate(0,${tall + 22})`);
  for (const share of svg.querySelectorAll('text.slice')) share.classList.toggle('diagram-thin-slice', Number.parseInt(share.textContent ?? '', 10) < THIN);
  svg.classList.add('diagram-fits');
  svg.setAttribute('viewBox', `${left} ${top} ${width} ${beside ? height : PIE + tall}`);
  svg.style.maxWidth = `${width}px`;
}

export function finishDiagram(svg: SVGSVGElement): void {
  groupMessages(svg);
  drawPeople(svg);
  markShapes(svg);
  markGrounds(svg);
  drawMarks(svg);
  fitPie(svg);
}

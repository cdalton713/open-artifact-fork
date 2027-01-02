/**
 * Honor reduced motion for SVG loops. Finite cues keep playing, and so does a drawing
 * that would lose something without its loops. Retargeting a SMIL element leaves its
 * timing and key list alone.
 */
const smil = 'animate,animateMotion,animateTransform,animateColor,set';
const svgNamespace = 'http://www.w3.org/2000/svg';
const paused = '#oa-inactive-smil';
const units = new Map([
  ['s', 1],
  ['ms', 0.001],
  ['min', 60],
  ['h', 3600],
]);

export function seconds(text: string | null) {
  const raw = text?.trim().replace(/^\+/, '') ?? '';
  const scalar = /^(\d*\.?\d+)(ms|min|s|h)?$/.exec(raw);
  if (scalar) return Number(scalar[1]) * (units.get(scalar[2] ?? 's') ?? 1);
  const clock = /^(?:(\d+):)?([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(raw);
  return clock ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : undefined;
}

const attr = (node: Element, key: string) => node.getAttribute(key)?.trim() ?? '';
const timings = (node: Element, key: string) =>
  attr(node, key)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
const animation = (n: Element | null): n is SVGElement => !!n && n.namespaceURI === svgNamespace && n.matches(smil);
const idOf = (n: Element, id: string): Element | null => (n.getRootNode() as Document | ShadowRoot).getElementById?.(id) ?? null;

function dependency(token: string) {
  const m = /^((?:\\.|[^.\s])+)\.(beginEvent|endEvent|begin|end|repeatEvent|repeat\(\s*\d+\s*\))(?:\s*[+-]\s*(.*))?$/.exec(token);
  if (!m?.[1] || !m[2] || (m[3] && seconds(m[3]) == null)) return null;
  return { id: m[1].replace(/\\(.)/g, '$1'), event: m[2] };
}

function repeating(n: Element) {
  const count = attr(n, 'repeatCount'),
    repeat = attr(n, 'repeatDur');
  if (count !== 'indefinite' && repeat !== 'indefinite') return false;
  if ((seconds(repeat) ?? 0) > 0 || (Number.isFinite(+count) && +count > 0)) return false;
  const max = seconds(attr(n, 'max')) ?? 0;
  return !(max > 0 && max >= (seconds(attr(n, 'min')) ?? 0));
}
function fixed(n: Element) {
  return n.localName === 'set' && (seconds(attr(n, 'dur')) == null || repeating(n));
}

/** A cycle alone cannot start a clock. Look for an independent scheduled start. */
function scheduled(node: Element, visiting = new Set<Element>()): boolean {
  if (visiting.size > 500 || visiting.has(node)) return false;
  visiting.add(node);
  const begin = timings(node, 'begin');
  if (!begin.length || begin.some((token) => seconds(token) != null || /^-\s*\d/.test(token))) return true;
  return begin.some((token) => {
    const event = dependency(token);
    const ref = event && idOf(node, event.id);
    return animation(ref) && scheduled(ref, visiting);
  });
}
function restarts(node: Element, base: Element, seen = new Set<Element>()): boolean {
  if (seen.has(node) || seen.size >= 500 || fixed(node) || attr(node, 'restart') === 'never') return false;
  seen.add(node);
  return timings(node, 'begin').some((token) => {
    const link = dependency(token);
    const other = link && idOf(node, link.id);
    return other === base || (animation(other) && restarts(other, base, seen));
  });
}
function ends(node: Element, seen = new Set<Element>()): boolean {
  if (seen.size >= 500 || seen.has(node)) return false;
  seen.add(node);
  for (const token of timings(node, 'end')) {
    if (seconds(token) != null) return true;
    const event = dependency(token);
    if (!event) continue;
    const ref = idOf(node, event.id);
    if (!animation(ref) || !scheduled(ref)) continue;
    if (ref === node && !event.event.startsWith('end')) return true;
    if (repeating(ref) && !ends(ref, seen)) continue;
    if (event.event.startsWith('begin')) return true;
    const duration = seconds(attr(ref, 'dur')) ?? 0;
    if (event.event.startsWith('repeat')) {
      const index = Number(event.event.match(/\d+/)?.[0] ?? 1);
      const count = Number(attr(ref, 'repeatCount')) || (seconds(attr(ref, 'repeatDur')) ?? 0) / (duration || 1);
      if (duration > 0 && count > index) return true;
    } else if (duration > 0 || (seconds(attr(ref, 'max')) ?? 0) > 0 || ends(ref, seen)) return true;
  }
  return false;
}
export function loops(node: Element) {
  return !fixed(node) && ((repeating(node) && !ends(node)) || restarts(node, node));
}

function targetOf(node: SVGElement) {
  const href = writtenHref(node) ?? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  return href?.startsWith('#') ? idOf(node, href.slice(1)) : node.parentElement;
}
/** The `href` an animation was written with, whether or not it is held. */
export function writtenHref(node: Pick<Element, 'getAttribute'>): string | null {
  const href = node.getAttribute('href');
  return href === paused ? null : href?.startsWith(paused + ':') ? href.slice(paused.length + 1) : href;
}

type Kind = 'opacity' | 'switch' | 'size' | 'outline' | 'shape' | 'scale' | 'place' | 'track';
/** What losing each animated thing can do to a drawing. */
const KINDS: Record<string, Kind> = {
  opacity: 'opacity',
  'fill-opacity': 'opacity',
  'stroke-opacity': 'opacity',
  display: 'switch',
  visibility: 'switch',
  width: 'size',
  height: 'size',
  r: 'size',
  rx: 'size',
  ry: 'size',
  'stroke-dasharray': 'outline',
  'stroke-dashoffset': 'outline',
  d: 'shape',
  points: 'shape',
  scale: 'scale',
  x: 'place',
  y: 'place',
  cx: 'place',
  cy: 'place',
  translate: 'place',
  motion: 'track',
};
/** The elements with a size of their own: which sizes, and whether one left out is nothing (or found from the rest). */
const SIZES: Record<string, { names: string[]; blank: 'nothing' | 'found' }> = {
  circle: { names: ['r'], blank: 'nothing' },
  ellipse: { names: ['rx', 'ry'], blank: 'found' },
  rect: { names: ['width', 'height'], blank: 'nothing' },
  image: { names: ['width', 'height'], blank: 'found' },
};
const SHAPES: Record<string, string> = { path: 'd', polyline: 'points', polygon: 'points' };
/** The attributes that put an element somewhere other than 0,0. */
const PLACES: Record<string, string[]> = { circle: ['cx', 'cy'], ellipse: ['cx', 'cy'] };
for (const name of ['foreignObject', 'image', 'rect', 'svg', 'text', 'use']) PLACES[name] = ['x', 'y'];
const switchedOff = (value: string) => value === 'none' || value === 'hidden' || value === 'collapse';
const zero = (value: string) => /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:[a-z]+|%)?$/i.test(value);
const numbers = (list: string) => list.split(/[\s,]+/).filter(Boolean).map(parseFloat);
const setting = (target: SVGElement, name: string) => (target.style.getPropertyValue(name).trim() || attr(target, name)).toLowerCase();

/** What an animation changes: an attribute, or the move, scale or path it puts on its target. */
function changes(node: Element): string {
  if (node.localName === 'animateMotion') return 'motion';
  if (node.localName === 'animateTransform') return attr(node, 'attributeName') === 'transform' ? attr(node, 'type') : '';
  return node.localName === 'animateColor' ? '' : attr(node, 'attributeName');
}
function aimedAt(target: SVGElement): SVGElement[] {
  return [...(target.getRootNode() as Document | ShadowRoot).querySelectorAll(smil)].filter(animation).filter((node) => targetOf(node) === target);
}
/** An animation whose last value stays: a frozen one, or a `set` without an end. */
const stays = (node: Element) => attr(node, 'fill') === 'freeze' || fixed(node);

/** A size that is there without the loop, or that another animation brings. */
function sized(target: SVGElement, name: string): boolean {
  const size = setting(target, name);
  return (size !== '' && !zero(size)) || aimedAt(target).some((node) => changes(node) === name && (loops(node) || stays(node)));
}
function emptySize(target: SVGElement, name: string): boolean {
  const sizes = SIZES[target.localName];
  if (!sizes?.names.includes(name)) return false;
  const size = setting(target, name);
  if (size ? !zero(size) : sizes.blank === 'found') return false;
  return sizes.names.every((other) => other === name || sized(target, other) || (sizes.blank === 'found' && !setting(target, other)));
}

/** Where a motion path sets off: at the target's own place only when it starts from 0,0. */
function setsOffInPlace(node: Element): boolean {
  const link = [...node.children].find((child) => child.localName === 'mpath');
  const id = link && (link.getAttribute('href') ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href'));
  const track = link ? (id?.startsWith('#') ? idOf(node, id.slice(1))?.getAttribute('d') : null) : (node.getAttribute('path') ?? `M${node.getAttribute('values') ?? node.getAttribute('from') ?? '0 0'}`);
  const first = /^\s*m\s*([+-]?(?:\d+\.?\d*|\.\d+))[\s,]*([+-]?(?:\d+\.?\d*|\.\d+))/i.exec(track ?? '');
  return !!first && Number(first[1]) === 0 && Number(first[2]) === 0 && zero(attr(node, 'keyPoints').split(';')[0]?.trim() || '0');
}
function hasOwnPlace(target: Element): boolean {
  const transform = attr(target, 'transform').toLowerCase();
  if (transform.includes('translate') || transform.includes('matrix')) return true;
  return (PLACES[target.localName] ?? []).some((name) => attr(target, name) && !zero(attr(target, name)));
}

/** A computed color that paints nothing: its alpha, the last of `rgba()`'s four parts, is 0. */
const clear = (color: string): boolean => color.startsWith('rgba') && parseFloat(color.slice(color.lastIndexOf(',') + 1)) === 0;

/** Only an outline is painted, so a gap in its dashes shows nothing. */
function outlineOnly(target: SVGElement): boolean {
  const { stroke, fill, fillOpacity, vectorEffect } = getComputedStyle(target);
  if (stroke === 'none' || vectorEffect === 'non-scaling-stroke') return false;
  if (target.localName === 'line' || fill === 'none' || clear(fill) || parseFloat(fillOpacity) === 0) return true;
  const box = target instanceof SVGGraphicsElement ? target.getBBox() : null;
  return !!box && (box.width === 0 || box.height === 0);
}
function dashedAway(target: SVGElement, property: string, laidOut: boolean): boolean {
  if (!(target instanceof SVGGeometryElement)) return false;
  const read = (name: string) => setting(target, name) || (laidOut ? getComputedStyle(target).getPropertyValue(name) : '');
  const dashes = numbers(read('stroke-dasharray'));
  const [dash = NaN, gap = dash] = dashes;
  if (property === 'stroke-dasharray') return dashes.length === 2 && dash === 0 && gap > 0 && getComputedStyle(target).strokeLinecap === 'butt' && outlineOnly(target);
  if (dashes.length > 2 || !(dash > 0) || !(gap > 0)) return false;
  const shift = parseFloat(read('stroke-dashoffset') || '0') % (dash + gap);
  const start = shift < 0 ? shift + dash + gap : shift;
  const length = target.hasAttribute('pathLength') ? parseFloat(attr(target, 'pathLength')) : target.getTotalLength();
  const slack = length / 50;
  return length > 0 && dash >= length - slack && start >= dash - slack && start + length <= dash + gap + slack && outlineOnly(target);
}

/** Outside what the drawing shows, now that its loops are held. */
function outOfView(target: SVGElement, root: SVGSVGElement): boolean {
  if (target === root || getComputedStyle(root).overflow === 'visible' || target.closest('defs,symbol,pattern,marker')) return false;
  const frame = root.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  if (!frame.width || !frame.height || (!box.width && !box.height)) return false;
  return box.right <= frame.left || box.left >= frame.right || box.bottom <= frame.top || box.top >= frame.bottom;
}

/** Whether a finite animation of the same thing leaves the target showing, so its loop does not have to. */
function shownByAnother(node: SVGElement, target: SVGElement, property: string): boolean {
  return aimedAt(target).some((other) => {
    if (other === node || changes(other) !== property || loops(other) || !stays(other)) return false;
    if ((property === 'x' || property === 'y') && !scheduled(other)) return false;
    const last = (other.getAttribute('to') ?? other.getAttribute('values')?.split(';').at(-1) ?? '').trim().toLowerCase();
    const kind = KINDS[property];
    if (kind === 'opacity') return !(parseFloat(last) <= 0);
    return kind === 'switch' ? !switchedOff(last) : kind !== 'size' || !zero(last);
  });
}

/** Whether the page itself hides what the drawing is in. */
function hiddenAround(root: SVGSVGElement): boolean {
  const around = root.parentElement ?? (root.getRootNode() as ShadowRoot).host;
  return !!around && switchedOff(getComputedStyle(around).visibility);
}

/**
 * Whether a loop is what brings its target into the drawing. Without `laidOut` only what is
 * written counts; with it (the loops held, nothing else moving the target) what it looks like too.
 */
function reveals(node: SVGElement, root: SVGSVGElement, laidOut: boolean): boolean {
  const target = targetOf(node);
  if (!(target instanceof SVGElement)) return false;
  const property = changes(node);
  const kind = KINDS[property];
  if (kind === 'track') {
    if (scheduled(node) && target !== root && !(hasOwnPlace(target) && setsOffInPlace(node))) return true;
    return laidOut && outOfView(target, root);
  }
  const value = setting(target, property);
  const look = laidOut ? getComputedStyle(target).getPropertyValue(property) : '';
  let missing = false;
  switch (kind) {
    case 'opacity':
      missing = parseFloat(value) <= 0 || parseFloat(look) <= 0;
      break;
    case 'switch':
      missing = switchedOff(value) || (switchedOff(look) && !(property === 'visibility' && hiddenAround(root)));
      break;
    case 'shape':
      missing = SHAPES[target.localName] === property && !value;
      break;
    case 'scale':
      missing = [...attr(target, 'transform').matchAll(/scale\s*\(([^()]*)\)/g)].some((scale) => numbers(scale[1] ?? '').includes(0));
      break;
    case 'size':
      missing = emptySize(target, property);
      break;
    case 'outline':
      missing = dashedAway(target, property, laidOut);
      break;
    case 'place':
      missing = laidOut && outOfView(target, root);
  }
  return missing && !shownByAnother(node, target, property);
}

/** Whether nothing but held loops moves an element or what it is in, so its box is where it will stay. */
function atRest(target: Element | null, root: SVGSVGElement, held: Set<SVGElement>): boolean {
  for (let at = target; at; at = at === root ? null : at.parentElement) {
    if (at.getAnimations().length || (at instanceof SVGElement && aimedAt(at).some((node) => !held.has(node)))) return false;
  }
  return true;
}

function quiet(root: SVGSVGElement, held: Set<SVGElement>, kept: WeakSet<SVGSVGElement>) {
  const nodes = [...root.querySelectorAll(smil)].filter(animation).filter((node) => node.ownerSVGElement === root);
  const recurring = nodes.filter((node) => loops(node));
  const needed = new Set<string>();
  for (const node of nodes) {
    if (recurring.includes(node)) continue;
    const edges = [...timings(node, 'begin'), ...timings(node, 'end')];
    for (const key of edges) {
      const ref = dependency(key);
      if (ref && /^(repeat|beginEvent)/.test(ref.event)) needed.add(ref.id);
    }
  }
  if (kept.has(root) || recurring.some((node) => reveals(node, root, false))) {
    for (const node of nodes) restore(node, held);
    return;
  }
  for (const node of nodes) {
    if (recurring.includes(node) && !needed.has(node.id)) {
      const current = writtenHref(node);
      const href = current === null ? paused : paused + ':' + current;
      if (node.getAttribute('href') !== href) node.setAttribute('href', href);
      held.add(node);
    } else restore(node, held);
  }
  const loses = (node: SVGElement) => held.has(node) && atRest(targetOf(node), root, held) && reveals(node, root, true);
  if (root.isConnected && nodes.some(loses)) {
    kept.add(root);
    for (const node of nodes) restore(node, held);
  }
}
function restore(node: SVGElement, held: Set<SVGElement>) {
  const href = writtenHref(node);
  if (href !== node.getAttribute('href')) {
    if (href === null) node.removeAttribute('href');
    else node.setAttribute('href', href);
  }
  held.delete(node);
}

export function respectMotion(doc: Document) {
  const win = doc.defaultView;
  if (!win?.matchMedia) return () => {};
  const query = win.matchMedia('(prefers-reduced-motion: reduce)');
  const held = new Set<SVGElement>();
  /** Drawings that turned out to need their loops. */
  let kept = new WeakSet<SVGSVGElement>();
  const watch: MutationObserverInit = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['href', 'begin', 'end', 'repeatCount', 'repeatDur', 'dur', 'min', 'max', 'restart'],
  };
  let observer: MutationObserver | undefined;
  let revert: (() => void) | undefined;
  function scan(node: Document | Element | ShadowRoot) {
    const root = node instanceof SVGElement ? (node.ownerSVGElement ?? (node instanceof SVGSVGElement ? node : null)) : null;
    if (root) quiet(root, held, kept);
    for (const svg of (root ?? node).querySelectorAll('svg')) quiet(svg, held, kept);
    if (!(node instanceof SVGElement)) {
      for (const el of [node, ...node.querySelectorAll('*')]) {
        if (el instanceof Element && el.shadowRoot) {
          observer?.observe(el.shadowRoot, watch);
          scan(el.shadowRoot);
        }
      }
    }
  }
  /** Look again once styles and pictures are in. */
  function rescan() {
    kept = new WeakSet();
    if (observer) scan(doc);
  }
  function stop() {
    win?.removeEventListener('load', rescan);
    kept = new WeakSet();
    observer?.disconnect();
    observer = undefined;
    revert?.();
    revert = undefined;
    for (const node of held) restore(node, held);
  }
  function update() {
    if (!query.matches && doc.documentElement.getAttribute('data-reduce-motion') !== 'true') {
      stop();
      return;
    }
    if (observer) return;
    observer = new MutationObserver((changes) => {
      const roots = new Set<Document | Element | ShadowRoot>();
      for (const change of changes) {
        if (change.type === 'attributes' && change.target instanceof SVGElement) roots.add(change.target.ownerSVGElement ?? change.target);
        for (const node of change.addedNodes) if (node instanceof Element) roots.add(node);
        for (const node of change.removedNodes)
          if (node instanceof Element && !node.isConnected && held.size) {
            for (const anim of held) if (node.contains(anim)) restore(anim, held);
          }
      }
      for (const root of roots) scan(root);
    });
    observer.observe(doc, watch);
    const prototype = Element.prototype;
    const original = prototype.attachShadow;
    function attach(this: Element, init: ShadowRootInit) {
      const root = original.call(this, init);
      observer?.observe(root, watch);
      return root;
    }
    if (original) {
      try {
        prototype.attachShadow = attach;
        revert = () => {
          if (prototype.attachShadow === attach) prototype.attachShadow = original;
        };
      } catch {
        /* Existing roots and new light DOM are still observed. */
      }
    }
    scan(doc);
    if (doc.readyState !== 'complete') win?.addEventListener('load', rescan, { once: true });
  }
  const preference = new MutationObserver(update);
  preference.observe(doc.documentElement, { attributeFilter: ['data-reduce-motion'] });
  query.addEventListener('change', update);
  update();
  return () => {
    query.removeEventListener('change', update);
    preference.disconnect();
    stop();
  };
}

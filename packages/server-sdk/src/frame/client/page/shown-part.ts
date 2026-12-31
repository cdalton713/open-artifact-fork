/**
 * The part of this page that another artifact shows. An embed or a board's card whose address names an element
 * (`#totals`) shows that element alone, and a heading with all it heads. The rest of the page goes out of sight while the
 * part is there, and the boxes around it give up their height and scrolling, so the frame can be as tall as the part.
 * A name that leads nowhere is reported to the shell.
 */

import { fragmentIds, fragmentIsState, post, scrollBoxTo, scrollWindowTo } from './frame.ts';

/** On each element of the part; the runtime measures the page down to their end. */
const SHOWN = 'data-shown-part';
/** On the elements from the part up to the body: how each gives way, as words of {@link WAYS}. */
const GIVES_WAY = 'data-shown-way';
/** The height a cell had from its row, on the cell. */
const CELL_HEIGHT = '--shown-cell-height';

const WAYS = {
  /** Hidden by the page's own rules, or a row or grid that has one cell left. */
  block: 'display: block',
  /** Pinned while the page scrolls. */
  unpinned: 'position: relative; inset: auto; max-height: none',
  /** Set to one side, next to something that is out of sight now. */
  centered: 'margin-inline: auto',
  /** Took what its row had left. */
  wide: 'width: auto',
  /** Taller in its row than what it holds. */
  tall: `box-sizing: border-box; height: var(${CELL_HEIGHT}); min-height: min-content`,
} as const;
type Way = keyof typeof WAYS;

const AROUND = `:has([${SHOWN}])`;
const BESIDE = `:not([${SHOWN}], ${AROUND})`;
const important = (rules: string): string => rules.replace(/;|$/g, ' !important;');
/** The rules while a part shows. A drawing beside the part stays, without a size: others may use what it defines. */
export const SHOWN_PART_CSS = [
  `${AROUND} > ${BESIDE}:not(dialog, [popover], svg) { ${important('display: none')} }`,
  `${AROUND} > svg${BESIDE} { ${important('position: absolute; width: 0; height: 0')} }`,
  `${AROUND}:not(svg, svg *) { ${important('height: auto; min-height: 0; max-height: none; overflow: visible')} }`,
  ...Object.entries(WAYS).map(([way, rules]) => `[${GIVES_WAY}~="${way}"] { ${important(rules)} }`),
].join('\n');

/** How long the page has to make the element, then how much longer when no control of it leads there. */
const PART_WAIT_MS = 1000;
const PART_LAST_WAIT_MS = 3000;

/** The names of the page's part that a fragment gives: none for a route (`#/orders`) or a comment. */
const namesIn = (fragment: string): string[] => (/^(?:$|\/|comment-)/.test(fragment) ? [] : fragmentIds(fragment));

/** An empty anchor names the element it sits in. */
function elementNamed(name: string): Element | null {
  const el = document.getElementById(name) ?? document.getElementsByName(name)[0] ?? null;
  return el?.matches('a:empty, span:empty') ? el.parentElement : el;
}

const H1_TO_H6 = 'h1, h2, h3, h4, h5, h6';
/** The level of the heading an element is, or the first it holds; below all others when it has none. */
function headingLevel(el: Element): number {
  const heading = el.matches(H1_TO_H6) ? el : el.querySelector(H1_TO_H6);
  return heading ? Number(heading.localName.slice(1)) : 7;
}

/**
 * What to show for the element named. A heading brings what follows it, up to the next heading of its level or above;
 * when none ends it and it opens its section, that whole section.
 */
function partOf(named: Element): Element[] {
  if (!named.matches(H1_TO_H6)) return [named];
  const level = headingLevel(named);
  const part = [named];
  let after = named.nextElementSibling;
  while (after && headingLevel(after) > level) {
    part.push(after);
    after = after.nextElementSibling;
  }
  if (after) return part;
  const around = named.closest('section, article');
  return around && around.querySelector(H1_TO_H6) === named ? [around] : part;
}

/** Whether a link, button or tab of the page opens the view of that name: the page then shows it by itself. */
function somethingLeadsTo(names: string[]): boolean {
  const values = names.flatMap((name) => [name, `#${name}`, `#/${name}`]).map((value) => CSS.escape(value));
  const attributes = ['href', ...['tab', 'view', 'page', 'route', 'section', 'target'].map((key) => `data-${key}`)];
  const leading = attributes.flatMap((attribute) => values.map((value) => `[${attribute}="${value}"]`));
  return document.querySelector(`:is(a, button, [role="tab"]):is(${leading.join()})`) !== null;
}

/** Whether the page puts the element somewhere itself (a slide on its stage, a box over another): it stays there. */
function isPlaced(el: Element): boolean {
  const style = getComputedStyle(el);
  const some = (values: string, test: (value: number) => boolean): boolean => values.split(' ').some((value) => test(parseFloat(value)));
  if (style.position === 'absolute' || style.position === 'fixed') return true;
  if (style.position === 'relative' && some(style.left, (px) => px !== 0 && !Number.isNaN(px))) return true;
  if (some(`${style.marginLeft} ${style.marginRight}`, (px) => px < 0)) return true;
  if (!new DOMMatrixReadOnly(style.transform).isIdentity || some(style.translate, (by) => Math.abs(by) > 0) || some(style.scale, (by) => Math.abs(by - 1) > 0)) return true;
  // A stage at its full size now may be scaled the next time the window changes.
  if ((el as Partial<HTMLElement>).style?.transform.includes('scale')) return true;
  return el.parentElement !== null && el.parentElement.clientWidth > 0 && el.clientWidth > el.parentElement.clientWidth + 1;
}

function give(el: Element, ...ways: Way[]): void {
  el.setAttribute(GIVES_WAY, [...new Set([...(el.getAttribute(GIVES_WAY)?.split(' ') ?? []), ...ways])].join(' '));
}

/** `cell` is all that is left of a row or grid: it lays out as if it had never been in one, and keeps the height it had there. */
function leaveRow(row: Element, cell: Element): void {
  const { display, flexGrow } = getComputedStyle(cell);
  const grew = flexGrow !== '0' && getComputedStyle(row).flexDirection.startsWith('row');
  const height = cell.getBoundingClientRect().height;
  if (cell instanceof HTMLElement) {
    const { style } = cell;
    const [before, priority] = [style.getPropertyValue('align-self'), style.getPropertyPriority('align-self')];
    style.setProperty('align-self', 'start', 'important');
    const own = cell.getBoundingClientRect().height;
    style.setProperty('align-self', before, priority);
    if (height > own + 1) {
      style.setProperty(CELL_HEIGHT, `${height}px`);
      give(cell, 'tall');
    }
  }
  give(row, 'block');
  give(cell, 'centered', ...(grew ? (['wide'] as const) : []), ...(display === 'inline' ? (['block'] as const) : []));
}

/** How far apart an element's side margins are when something was left out beside it, px. */
const LOPSIDED = 100;

/** Lays the way down to the part out as if the rest had never been there. `way`: the part's first element, then up to the body. */
function clearTheWay(way: Element[], alone: boolean): void {
  for (const el of way) {
    if (el instanceof HTMLDetailsElement) el.open = true;
    if (getComputedStyle(el).display === 'none') give(el, 'block');
  }
  if (way.some(isPlaced)) return;
  for (const [i, el] of way.entries()) {
    const { display, position, marginLeft, marginRight } = getComputedStyle(el);
    if (position === 'sticky') give(el, 'unpinned');
    if (Math.abs(parseFloat(marginLeft) - parseFloat(marginRight)) >= LOPSIDED) give(el, 'centered');
    // A heading and what follows it stay laid out together.
    const cell = i === 1 && !alone ? undefined : way[i - 1];
    if (cell && /grid|flex/.test(display)) leaveRow(el, cell);
  }
}

/** Shows the part a fragment names, then the one each call names. `restyle` hears whether {@link SHOWN_PART_CSS} is needed. */
export function showPart(fragment: string, restyle: (shown: boolean) => void): (fragment: string) => void {
  let wanted = fragment;
  let part: Element[] = [];
  let touched: Element[] = [];
  let said: boolean | null = null;
  let waiting: ReturnType<typeof setTimeout> | null = null;

  /** The runtime measures the page again. */
  const measure = (): void => void document.dispatchEvent(new Event('open-artifacts:part'));
  const sizes = new ResizeObserver(measure);
  const say = (found: boolean): void => {
    if (found === said) return;
    said = found;
    post({ __frame_embed_part: found });
  };

  const show = (next: Element[]): void => {
    const moved = next[0] !== part[0];
    for (const el of touched) {
      el.removeAttribute(SHOWN);
      el.removeAttribute(GIVES_WAY);
      (el as Partial<HTMLElement>).style?.removeProperty(CELL_HEIGHT);
    }
    sizes.disconnect();
    part = next;
    const way: Element[] = [];
    let up: Element | null = next[0] ?? null;
    while (up && up !== document.documentElement) {
      way.push(up);
      up = up.parentElement;
    }
    touched = [...way, ...next.slice(1)];
    for (const el of next) {
      el.setAttribute(SHOWN, '');
      sizes.observe(el);
    }
    restyle(next.length > 0);
    clearTheWay(way, next.length === 1);
    if (moved && next.length) {
      for (const el of way) scrollBoxTo(el, 0, 0);
      scrollWindowTo(0);
    }
    measure();
  };

  const wait = (ms: number, last: boolean): void => {
    waiting = setTimeout(() => {
      waiting = null;
      const names = namesIn(wanted);
      const opens = fragmentIsState(wanted) || somethingLeadsTo(names);
      if (opens || last) say(opens);
      else wait(PART_LAST_WAIT_MS, true);
    }, ms);
  };

  const look = (): void => {
    const names = namesIn(wanted);
    let named: Element | null = null;
    for (const name of names) named ??= elementNamed(name);
    // The page as a whole has nothing beside it.
    const whole = named === document.body || named === document.documentElement;
    const next = named && !whole ? partOf(named) : [];
    if (next.length !== part.length || next.some((el, i) => el !== part[i])) show(next);
    if (!named && names.length) {
      if (waiting === null) wait(PART_WAIT_MS, said === false);
      return;
    }
    if (waiting !== null) clearTimeout(waiting);
    waiting = null;
    if (named) say(true);
  };

  new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['id', 'name'] });
  look();
  return (next) => {
    if (next === wanted) return;
    wanted = next;
    if (waiting !== null) clearTimeout(waiting);
    waiting = null;
    said = null;
    look();
  };
}

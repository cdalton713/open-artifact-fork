/** The parts of a drawn diagram that a person can point at: nodes, groups, the words on links, and lone texts. */

export interface DrawnPart {
  element: Element;
  /** What the source calls it, where the drawing says so. */
  name: string | null;
  label: string | null;
}

const PARTS = 'g.node, g.edgeLabel, g.cluster';
const TEXTS = 'text, foreignObject';
const SHAPES = 'rect, circle, ellipse, polygon, polyline, path, line, use, image';
export const MESSAGE = 'diagram-message';
const PERSON = '.diagram-person';

/** How the ids of one sort of part are made: the sort, the name, and a count. */
const idOf = (sort: string, name: string): RegExp => new RegExp(String.raw`(?:^|-)${sort}-${name}-\d+$`);
const NODE_ID = idOf('flowchart', '(.+)');
const STATE_ID = idOf('state', String.raw`(.+?)(?:----\w+)?`);
const UNNAMED: readonly string[] = ['root_start', 'root_end'];

/** The name a part's id was made from. A state's start and end have none. */
export function nameInId(id: string): string | null {
  const name = (NODE_ID.exec(id) ?? STATE_ID.exec(id))?.[1];
  if (name) return UNNAMED.includes(name) ? null : name;
  return /^code-diagram-\d+-(.+)$/.exec(id)?.[1] ?? null;
}

const labelled = (element: Element): DrawnPart => ({ element, name: nameInId(element.id), label: element.textContent?.trim() || null });

/** A message over several lines is one text a line: they are put in one group, to be pointed at as one. */
export function groupMessages(svg: Element): void {
  for (const text of svg.querySelectorAll(':scope > text.messageText')) {
    if (text.parentNode !== svg) continue;
    const lines = [text];
    for (let next = text.nextElementSibling; next?.matches('text.messageText'); next = next.nextElementSibling) lines.push(next);
    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.setAttribute('class', MESSAGE);
    text.before(group);
    group.append(...lines);
  }
}

/** The words of a lone text or of a group of them, one space between lines. */
function wordsOf(element: Element): string | null {
  const texts = element.localName === 'text' ? [] : [...element.querySelectorAll('text')];
  const words = texts.length > 1 ? texts.map(text => text.textContent?.trim()).join(' ') : element.textContent;
  return words?.replace(/\s+/g, ' ').trim() || null;
}

/** The small group a text shares with its box, or the text itself. */
function withItsBox(text: Element, svg: Element): Element {
  const group = text.parentElement;
  if (!group || group === svg || group.localName !== 'g') return text;
  if (group.classList.contains(MESSAGE)) return group;
  const alone = !group.matches(PARTS) && group.querySelectorAll(TEXTS).length === 1 && group.children.length <= 8 && !group.querySelector(':scope > g > text, :scope > g > g');
  return alone ? group : text;
}

/** Into a group that only holds another, up to three deep. */
function innermost(named: Element): Element | null {
  let group = named.localName === 'g' ? named : named.parentElement;
  for (let depth = 0; group && depth < 3; depth++) {
    const worded: Element[] = [...group.children].filter(child => child.textContent?.trim());
    const [only] = worded;
    if (worded.length !== 1 || only!.localName !== 'g' || only!.matches(PERSON)) break;
    group = only!;
  }
  return group;
}

/** The one text of the group a shape is drawn in. */
function besideShape(shape: Element, svg: Element): Element | null {
  let group = shape.closest(PERSON)?.parentElement ?? shape.parentElement;
  for (let up = 0; up < 3 && group && group !== svg && group.localName === 'g' && !group.matches(PARTS); up++, group = group.parentElement) {
    const texts = group.querySelectorAll(TEXTS);
    if (texts.length === 1) return withItsBox(texts[0]!, svg) === group ? group : null;
    if (texts.length) return null;
  }
  return null;
}

/** What is pointed at outside nodes, groups and links: a participant, a message, a note, a slice's name. */
function loneText(at: Element): DrawnPart | null {
  const svg = at.closest('svg');
  if (!svg) return null;
  const message = at.closest(`g.${MESSAGE}`);
  const named = message ? null : at.closest('[name]');
  let element = message ?? (named && named !== svg && svg.contains(named) ? innermost(named) : null);
  if (!element?.textContent?.trim()) {
    const text = at.closest(TEXTS);
    if (text && svg.contains(text)) element = withItsBox(text, svg);
    else if (at.matches(SHAPES) || at.closest(PERSON)) element = besideShape(at, svg) ?? element;
  }
  if (!element || element === svg || element.closest(PARTS)) return null;
  const label = wordsOf(element);
  const name = (element.matches('[name]') ? element : element.querySelector('[name]'))?.getAttribute('name')?.trim() || null;
  return label ? { element, name, label } : null;
}

export function partAt(at: Element): DrawnPart | null {
  const part = at.closest(PARTS);
  return part ? labelled(part) : loneText(at);
}

export function partsIn(svg: Element): DrawnPart[] {
  const parts = [...svg.querySelectorAll(PARTS)].map(labelled);
  const seen = new Set(parts.map(part => part.element));
  for (const text of svg.querySelectorAll('text')) {
    if (text.closest(`${PARTS}, defs, marker, symbol`)) continue;
    const part = loneText(text);
    if (!part || seen.has(part.element)) continue;
    seen.add(part.element);
    parts.push(part);
  }
  return parts;
}

/** The box a part is drawn as, which stands out when the part is pointed at or marked. */
export const PART_SHAPES = ':is(rect, circle, ellipse, polygon, path)';

/** How many characters of `element` come before a place in it. */
export function offsetIn(element: Element, node: Node, offset: number): number | null {
  if (!element.contains(node)) return null;
  const range = document.createRange();
  range.setStart(element, 0);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

/** The character of `element` a point on the page is at. */
export function offsetAtPoint(element: Element, x: number, y: number): number | null {
  if ('caretPositionFromPoint' in document) {
    const place = document.caretPositionFromPoint(x, y);
    return place && offsetIn(element, place.offsetNode, place.offset);
  }
  const range = (document as Document).caretRangeFromPoint(x, y);
  return range && offsetIn(element, range.startContainer, range.startOffset);
}

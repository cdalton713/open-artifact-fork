/** Copies of a page that shows one slide at a time: each looks as if the person had gone to another slide. */

import { isOnStage, namesOf, type Slideshow } from './slideshow.ts';

/** Marks the slide in a copy of the page. */
export const SLOT = 'data-oa-print-slide';
/** Marks what stands in for a deck's stage, so that its script leaves it alone. */
const STAGE_COPY = 'data-oa-print-stage';

/** Writes styles that win over the page's. For elements that were made for the print, which need no undoing. */
export function pin(element: HTMLElement, styles: Record<string, string>): void {
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value, 'important');
}

/** A box of the print's own, whatever the page says about its elements. */
export function plainBox(styles: Record<string, string>): HTMLDivElement {
  const box = document.createElement('div');
  pin(box, { margin: '0', padding: '0', border: '0', display: 'block', 'min-width': '0', transform: 'none', translate: 'none', ...styles });
  return box;
}

const ON_SHOW = ['active', 'current', 'on', 'show', 'shown', 'visible', 'present', 'open', 'selected'];
const NOT_ON_SHOW = ['hidden', 'inert', 'inactive', 'off', 'past', 'future', 'prev', 'previous', 'next'];
/** `active`, `is-active`, `slide--active`, `slide-is-active`. */
const stateWord = (name: string): string => name.toLowerCase().replace(/^(?:is-|[\w-]+(?:--|__|-is-))/, '');
const saysOnShow = (name: string): boolean => ON_SHOW.includes(stateWord(name));
const saysNotOnShow = (name: string): boolean => NOT_ON_SHOW.includes(stateWord(name));
const isState = (name: string): boolean => saysOnShow(name) || saysNotOnShow(name);

/** What a page writes on its slides themselves to tell the one on show from the others. */
const WRITTEN_STATE = ['display', 'visibility', 'opacity', 'transform', 'translate', 'clip-path', 'left', 'top', 'z-index', 'pointer-events'];

/** A copy of a slide in the state of the one on show. */
export function copyOnShow(slide: HTMLElement, { slides, shown }: Slideshow): HTMLElement {
  const copy = slide.cloneNode(true) as HTMLElement;
  if (isOnStage(shown)) {
    copy.setAttribute('data-deck-active', '');
    pin(copy, { position: 'absolute', inset: '0', width: '100%', height: '100%', 'box-sizing': 'border-box', overflow: 'hidden' });
    return copy;
  }
  if (slide === shown) return copy;
  for (const name of slide.classList) if (saysNotOnShow(name) && !shown.classList.contains(name)) copy.classList.remove(name);
  const others = slides.filter((other) => other !== shown);
  // A class that all other slides have as well does not say which one is on show.
  for (const name of shown.classList) if (saysOnShow(name) && !others.every((other) => other.classList.contains(name))) copy.classList.add(name);
  for (const name of new Set([...shown.getAttributeNames(), ...slide.getAttributeNames()])) {
    const word = name.replace(/^(?:data|aria)-/, '');
    if (word !== 'state' && !isState(word)) continue;
    const value = shown.getAttribute(name);
    if (value === null) copy.removeAttribute(name);
    else copy.setAttribute(name, value);
  }
  for (const name of WRITTEN_STATE) copy.style.setProperty(name, shown.style.getPropertyValue(name));
  return copy;
}

/** A stage scales its slide by itself: in a copy of the page a frame of the slide's size, scaled to the sheet, stands for it. */
export function replaceStage(page: HTMLElement, shown: HTMLElement, sheetHeight: number): void {
  const stage = isOnStage(shown) ? page.querySelector('deck-stage') : null;
  if (!stage) return;
  const { offsetWidth: width, offsetHeight: height } = shown;
  const scale = Math.min(innerWidth / width, sheetHeight / height);
  const original = shown.parentElement!;
  const { backgroundColor, color, fontFamily } = getComputedStyle(shown.assignedSlot?.parentElement ?? original);
  const frame = plainBox({
    position: 'fixed',
    left: `calc(50% - ${(width * scale) / 2}px)`,
    top: `${(sheetHeight - height * scale) / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
    scale: String(scale),
    'transform-origin': '0 0',
    background: backgroundColor,
  });
  Object.assign(frame.style, { color, fontFamily });
  copyVariables(original, frame);
  // Without the HTML namespace it is no custom element, but the page's selectors still find it.
  const copy = document.createElementNS(null, stage.localName);
  for (const { name, value } of stage.attributes) copy.setAttribute(name, value);
  copy.setAttribute(STAGE_COPY, '');
  copy.append(...stage.querySelectorAll(`[${SLOT}]`));
  const rule = document.createElement('style');
  rule.textContent = `[${STAGE_COPY}]{display:contents!important}`;
  frame.append(rule, copy);
  stage.replaceWith(frame);
}

export function copyVariables(from: HTMLElement, to: HTMLElement): void {
  for (const name of from.style) if (name.startsWith('--')) to.style.setProperty(name, from.style.getPropertyValue(name));
}

/** Gives a copy what cloning leaves out: the drawing on a canvas, and what was typed or chosen in a field. */
export function copyContents(copy: HTMLElement, original: HTMLElement): void {
  const STATEFUL = 'canvas, input, textarea, select';
  const sources = original.querySelectorAll(STATEFUL);
  copy.querySelectorAll(STATEFUL).forEach((element, index) => {
    const source = sources[index];
    if (element instanceof HTMLCanvasElement) {
      if (source instanceof HTMLCanvasElement && source.width > 0 && source.height > 0) element.getContext('2d')?.drawImage(source, 0, 0);
      return;
    }
    // Two radio buttons of one name would turn each other off.
    element.removeAttribute('name');
    if (element instanceof HTMLInputElement && source instanceof HTMLInputElement) {
      if (element.type === 'file') return;
      element.value = source.value;
      element.checked = source.checked;
    } else if ((element instanceof HTMLTextAreaElement && source instanceof HTMLTextAreaElement) || (element instanceof HTMLSelectElement && source instanceof HTMLSelectElement)) element.value = source.value;
  });
}

/** Where a copy of the page counts its slides, as in `3 / 12` or `3 / 12 · Title`, it gets this slide's number. */
export function writeSlideNumber(page: HTMLElement, number: number, { slides, shown }: Slideshow): void {
  const count = `0*${slides.indexOf(shown) + 1}\\s*(?:/|of|–|—|-|·)\\s*0*${slides.length}`;
  const counter = new RegExp(`^\\s*${count}(?:\\s*[·|:–—-]\\s*(?<title>.{1,60}?))?\\s*$`);
  const shownTag = shown.cloneNode() as HTMLElement;
  for (const element of page.querySelectorAll('*')) {
    const match = counter.exec(element.textContent ?? '');
    if (!match || element.closest(`[${SLOT}]`)) continue;
    // A title that the slide itself carries is that of the slide on show: it goes.
    const { title } = match.groups ?? {};
    const dropsTitle = !!title && shownTag.outerHTML.includes(title);
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let read = '';
    let isWritten = false;
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const own = text.nodeValue ?? '';
      let next = own;
      if (dropsTitle) next = new RegExp(count).test(read) ? '' : own.replace(new RegExp(`(${count}).*`), '$1');
      read += own;
      if (!isWritten && /\d/.test(next)) {
        next = next.replace(/\d+/, (digits) => String(number).padStart(digits.startsWith('0') ? digits.length : 0, '0'));
        isWritten = true;
      }
      text.nodeValue = next;
    }
  }
}

/** What a slide builds up step by step. */
export const isStep = (name: string): boolean => /(?:^|[_-])(?:frag|step|build|reveal|appear|anim|fade)/i.test(name);

/** Shows a slide that the person has not come to as it is at its end: built up, and its figures counted. */
export function finishBuilds(slide: HTMLElement): void {
  for (const element of slide.querySelectorAll<HTMLElement>('*')) {
    const { opacity, visibility } = getComputedStyle(element);
    if ((opacity === '0' || visibility === 'hidden') && namesOf(element).some(isStep)) pin(element, { transition: 'none', opacity: '1', visibility: 'visible' });
    const { target, to, count, prefix, suffix } = element.dataset ?? {};
    const goal = target ?? to ?? count;
    const text = element.textContent ?? '';
    // The one number that stands there is a nothing: 0, or 0.0.
    const [start = '', ...more] = text.match(/\d+(?:\.\d+)?/g) ?? [];
    const isAtStart = more.length === 0 && (start === '0' || start.startsWith('0.')) && Number(start) === 0;
    if (!goal || !Number(goal) || !isAtStart || element.childElementCount > 0) continue;
    const [before, behind] = text.split(start);
    const decimals = goal.split('.')[1]?.length ?? 0;
    const figure = Number(goal).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    element.textContent = `${prefix ?? before}${figure}${suffix ?? behind}`;
  }
}

/** A class that the page's script gives something depending on the slide on show. */
interface FollowingClass {
  name: string;
  /** The slides it is for, or with `isInverted` all others. */
  slides: string;
  isInverted: boolean;
}

const attributeName = (key: string): string => `data-${key.replace(/[A-Z]/g, (letter) => `-${letter}`).toLowerCase()}`;

/** What a condition of the page's script asks a slide for, as a selector. */
function askedOfSlide(condition: string): string | null {
  const named = /\.contains\(\s*(?<quote>["'`])(?<name>[\w-]+)\k<quote>/.exec(condition)?.groups;
  if (named) return `[class~="${named.name}"]`;
  const [, key] = /["']([\w-]+)["'] in /.exec(condition) ?? [];
  if (key) return `[${attributeName(key)}]`;
  const [, name, value] = /dataset\.(\w+)(?:\s*===?\s*["']([\w-]+)["'])?/.exec(condition) ?? [];
  if (!name) return null;
  return value ? `[${attributeName(name)}="${value}"]` : `[${attributeName(name)}]`;
}

/** Finds `classList.toggle('dark', slide.classList.contains('dark'))` and the like. */
function followingClasses(script: string): FollowingClass[] {
  const TOGGLE = 'classList.toggle';
  return script
    .split(TOGGLE)
    .slice(1)
    .flatMap((after) => {
      const [, name, rest] = /^\(\s*["']([\w-]+)["']\s*,([\s\S]*)/.exec(after) ?? [];
      if (!name || !rest || isState(name)) return [];
      const condition = rest.split(/;|\)\s*\n/)[0]!.slice(0, 160);
      const slides = askedOfSlide(condition);
      return slides ? [{ name, slides, isInverted: condition.trimStart().startsWith('!') }] : [];
    });
}

/** A value that names a kind of slide, as `dark` or `title-page`, and is not a number, an answer or a state. */
const isKind = (value: string): boolean => /^[\w-]*[a-z]{2}[\w-]*$/i.test(value) && !['true', 'false', 'none'].includes(value) && !isState(value);

/** Gives what is around a copied slide the classes and attributes it would have with that slide on show. */
export function followSlide(copy: HTMLElement, slide: HTMLElement, shown: HTMLElement): void {
  const around: HTMLElement[] = [];
  for (let at = copy.parentElement; at; at = at.parentElement) around.push(at);
  const script = Array.from(document.scripts, ({ textContent }) => textContent).join('\n');
  for (const { name, slides, isInverted } of followingClasses(script)) {
    const isFor = (each: Element): boolean => each.matches(slides) !== isInverted;
    // Only where the page looks as the script would have it look for the slide on show.
    if (around.some((element) => element.classList.contains(name)) !== isFor(shown) || isFor(slide) === isFor(shown)) continue;
    for (const element of around) element.classList.toggle(name, isFor(slide));
  }
  for (const { name, value } of [...shown.attributes]) {
    const next = slide.getAttribute(name) ?? 'none';
    if (!name.startsWith('data-') || !isKind(value) || !/^[\w-]+$/.test(next)) continue;
    for (const element of around) {
      for (const own of [...element.attributes]) if (own.name.startsWith('data-') && own.value === value) element.setAttribute(own.name, next);
      // `theme-dark` follows `dark` when the script puts it together from `theme-`.
      const follows = (className: string): boolean => {
        if (!className.endsWith(value)) return false;
        const start = className.slice(0, -value.length);
        return start === '' || [`${start}"`, `${start}'`, `${start}\``, `${start}$`].some((written) => script.includes(written));
      };
      const className = [...element.classList].find(follows);
      if (className) element.classList.replace(className, className.slice(0, -value.length) + next);
    }
  }
}

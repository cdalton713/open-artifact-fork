/**
 * The page's style rules, read as they hold on paper. The frame is printed as one tall window: a media query would be
 * answered for that window, and a length in viewport heights would grow with it. Both are written out as they are for
 * the window before, and written back afterwards.
 */

import { mentions, scrolls, shadowRoots } from './boxes.ts';
import { styleOf, type Changes, type Step } from './undo.ts';

/** How the rules are read. */
export interface Reading {
  /** The height of the window that a viewport height stands for, in pixels. */
  height: number;
  /** The medium that media queries are answered for. Without one they stay as they are. */
  medium?: 'print' | 'screen';
  /** The page gets the light colours, or keeps the system's. Without this, queries about them stay as they are. */
  colors?: 'light' | 'system';
}

type RuleSource = CSSStyleSheet | CSSRule;

function rulesIn(source: RuleSource): CSSRule[] {
  const holder = source instanceof CSSImportRule ? source.styleSheet : source;
  try {
    const rules: unknown = holder && Reflect.get(holder, 'cssRules');
    return rules instanceof CSSRuleList ? Array.from(rules) : [];
  } catch {
    // a sheet from another origin keeps its rules to itself
    return [];
  }
}
function mediaOf(source: RuleSource): MediaList | null {
  const media: unknown = Reflect.get(source, 'media');
  return media instanceof MediaList ? media : null;
}

/** Every media list and declaration block of these sheets and rules, imported sheets and nested rules included. */
function* styleParts(sources: Iterable<RuleSource>): Generator<MediaList | CSSStyleDeclaration> {
  for (const source of sources) {
    const media = mediaOf(source);
    if (media) yield media;
    const style = styleOf(source);
    if (style) yield style;
    yield* styleParts(rulesIn(source));
  }
}

const sheetsOf = (root: Document | ShadowRoot): CSSStyleSheet[] => [...root.styleSheets, ...(root.adoptedStyleSheets ?? [])];

/** The media query as this browser can answer it now for the other medium: no browser is a `tty`. */
function askedFor(query: string, { medium, colors }: Reading): string {
  const [holds, fails] = medium === 'screen' ? ['screen', 'print'] : ['print', 'screen'];
  const asked = query.replaceAll(holds, 'all').replaceAll(fails, 'tty');
  if (colors !== 'light') return asked;
  return asked.replace(/prefers-color-scheme\s*:\s*([\w-]+)/g, (_all, scheme) => (scheme === 'dark' ? 'max-width: 0px' : 'min-width: 0px'));
}

const VIEWPORT_LENGTH = /(?<!\w)([\d.]+)[dsl]?(vh|vmin|vmax)\b/g;
/** A part of a value in `url()` is an address, whatever it looks like. */
const ADDRESS = /(url\((?:"[^"]*"|[^)]*)\))/;

/** The value with its viewport heights in pixels; `vmin` and `vmax` too where the reading is of a whole window. */
export function inPixels(value: string, reading: Reading): string {
  const { height, medium, colors } = reading;
  const wholeWindow = colors !== undefined || medium === 'screen';
  const units: Record<string, number> = { vh: height, ...(wholeWindow && { vmin: Math.min(height, innerWidth), vmax: Math.max(height, innerWidth) }) };
  return value
    .split(ADDRESS)
    .map((part, i) => (i % 2 ? part : part.replace(VIEWPORT_LENGTH, (length, amount, unit) => (unit in units ? `${(Number(amount) * units[unit]!) / 100}px` : length))))
    .join('');
}

/** A shorthand set through a variable, whose longhands have no value to read. */
const SHORTHANDS = ['font', 'padding', 'margin', 'inset', 'gap'];

/**
 * Reads the rules of one document or shadow root this way until the change is undone. Everything is worked out before
 * anything is written, so that no query is answered by a page that is half changed.
 */
export function readRules(root: Document | ShadowRoot, reading: Reading, changes: Changes): void {
  const writes: Step[] = [];
  const rewrite = (write: Step, back: Step): void => {
    writes.push(write);
    changes.add(back);
  };
  const styled = [...root.querySelectorAll('[style*=vh], [style*=vm]')].map(styleOf);
  for (const part of [...styleParts(sheetsOf(root)), ...styled]) {
    if (part instanceof MediaList) {
      const query = part.mediaText;
      const asks = mentions(query, 'print', 'screen', 'height', 'orientation', 'aspect') || (reading.colors && query.includes('prefers-color-scheme'));
      if (!reading.medium || !asks) continue;
      const answer = matchMedia(askedFor(query, reading)).matches ? 'all' : 'not all';
      rewrite(() => (part.mediaText = answer), () => (part.mediaText = query));
    } else if (part) {
      for (const name of [...Array.from(part), ...(part.cssText.includes('var(') ? SHORTHANDS : [])]) {
        const value = part.getPropertyValue(name);
        const pixels = inPixels(value, reading);
        if (pixels === value) continue;
        const priority = part.getPropertyPriority(name);
        rewrite(() => part.setProperty(name, pixels, priority), () => part.setProperty(name, value, priority));
      }
    }
  }
  for (const write of writes) write();
}

/**
 * Writes out the viewport heights in the page's shadow roots. When a part in one of them, or one handed to it, scrolls,
 * its height is the author's way to keep the window filled: all is as it was then.
 */
export function readShadowRules(height: number, changes: Changes): void {
  const roots = shadowRoots();
  const scrollsInside = roots
    .flatMap((root) => [...root.querySelectorAll('*'), ...root.host.querySelectorAll('*')])
    .some((element) => !element.matches('textarea, select') && scrolls(getComputedStyle(element).overflowY));
  if (scrollsInside) changes.undo();
  else for (const root of roots) readRules(root, { height }, changes);
}

/** A rule that can hold: not one in a sheet or block that is off. */
export interface PageRule {
  rule: CSSRule;
  /** It holds on paper and not on the screen. */
  onlyPrint: boolean;
}

export function* pageRules(sources: Iterable<RuleSource> = sheetsOf(document), onlyPrint = false): Generator<PageRule> {
  for (const source of sources) {
    const query = mediaOf(source)?.mediaText ?? '';
    if (query === 'not all') continue;
    const inPrint = onlyPrint || (query.includes('print') && !mentions(query, 'screen', 'not print'));
    if (source instanceof CSSRule) yield { rule: source, onlyPrint: inPrint };
    yield* pageRules(rulesIn(source), inPrint);
  }
}

const VARIABLE = /--[\w-]+/g;

/** The page's own print rules choose a text colour: they mean ink on white, and backgrounds are left to the browser. */
export function printColorsText(): boolean {
  /** Each property, and the variables that some rule or inline style sets it from. */
  const madeOf = new Map<string, Set<string>>();
  const styles = [...pageRules()].map(({ rule }) => styleOf(rule));
  for (const element of document.querySelectorAll('[style*=var]')) styles.push(styleOf(element));
  for (const style of styles)
    for (const name of style ?? []) {
      if (name !== 'color' && !name.startsWith('--')) continue;
      const variables = madeOf.get(name) ?? new Set<string>();
      for (const variable of style!.getPropertyValue(name).match(VARIABLE) ?? []) variables.add(variable);
      madeOf.set(name, variables);
    }
  const colorsText = new Set(['color']);
  for (const name of colorsText) for (const variable of madeOf.get(name) ?? []) colorsText.add(variable);
  for (const { rule, onlyPrint } of pageRules()) if (onlyPrint && Array.from(styleOf(rule) ?? []).some((name) => colorsText.has(name))) return true;
  return false;
}

/** The sheets that have a name, upright: width by height, as a page could write them itself. */
const NAMED_SHEETS: Record<string, string> = {
  letter: '8.5in 11in',
  legal: '8.5in 14in',
  ledger: '11in 17in',
  a3: '297mm 420mm',
  a4: '210mm 297mm',
  a5: '148mm 210mm',
  b4: '250mm 353mm',
  b5: '176mm 250mm',
};
/** How many of a unit make an inch, which is 96 pixels. */
const PER_INCH = new Map([['in', 1], ['cm', 2.54], ['mm', 25.4], ['pt', 72], ['px', 96]]);

function lengthInPixels(word: string): number | null {
  const amount = parseFloat(word);
  const perInch = PER_INCH.get(word.slice(-2));
  return perInch && amount > 0 ? (amount * 96) / perInch : null;
}

/** What the page's `@page` rules ask of the paper. */
export interface PaperWish {
  /** The size of a sheet in pixels, when the page names one. */
  size: [width: number, height: number] | null;
  landscape: boolean;
  /** The page prints to the edge. */
  marginless: boolean;
}

export function paperWish(): PaperWish {
  const wish: PaperWish = { size: null, landscape: false, marginless: false };
  for (const { rule } of pageRules()) {
    if (!(rule instanceof CSSPageRule)) continue;
    const size = rule.style.getPropertyValue('size').toLowerCase();
    const words = size.split(/\s+/);
    const isLandscape = words.includes('landscape');
    const name = words.find((word) => word in NAMED_SHEETS);
    const [width = 0, height = width] = (name ? NAMED_SHEETS[name]!.split(' ') : words).map(lengthInPixels).filter((length) => length !== null);
    wish.landscape ||= isLandscape || width > height;
    // A rule for some pages only (`@page :first`) says nothing about the rest.
    if (rule.selectorText) continue;
    if (width > 0 && height > 0) wish.size = isLandscape && name ? [height, width] : [width, height];
    wish.marginless ||= /^0[a-z]*$/.test(rule.style.margin);
  }
  return wish;
}

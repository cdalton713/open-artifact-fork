/**
 * A slide in the basic Office fonts, laid out as it was in its own. Letters of
 * the basic fonts are mostly narrower, so a text gets the space between its
 * letters that brings it to the width it had, as long as no line is added.
 */

import { isOfficeFont, toRgba } from '@openartifactsai/slides-core';
import { isFontAvailable } from '@openartifactsai/ui/font-probe';
import { FIT_VAR } from '../../render/fit.ts';
import type { MountedSlide } from '../capture.ts';
import { fontClass, fontFamilies, isGenericFont, pptxFont, px } from './css.ts';

/** Text of one look, by the CSS `font` it has and the one it gets. */
export interface SetWords {
  text: string;
  own: string;
  basic: string;
}

/** Width in px of `text` on one line in a CSS `font`; undefined when it cannot be told. */
export type LineWidth = (font: string, text: string) => number | undefined;

/** Most space added after a letter, as a share of the font size. */
const ADDED_SHARE = 0.05;
/** Most letter spacing a text can have, px. */
const SPACING_LIMIT = 32;
/** Scripts whose letters hang together: space between them would break the words. */
const HANGING_TOGETHER = ['Adlam', 'Arabic', 'Bengali', 'Devanagari', 'Gurmukhi', 'Hanifi_Rohingya', 'Mandaic', 'Mongolian', 'Nko', 'Syriac'];
const JOINED = new RegExp(`[${HANGING_TOGETHER.map((script) => `\\p{Script=${script}}`).join('')}]`, 'u');

/** The space, in px, to add after every letter of a text of `size` px that has `spacing` px already. */
export function spaceToAdd(words: readonly SetWords[], { size, spacing }: { size: number; spacing: number }, widthOf: LineWidth): number | undefined {
  let letters = 0;
  let missing = 0;
  for (const { text, own, basic } of words) {
    const line = text.replace(/[\r\n]+/g, '');
    if (!line) continue;
    if (JOINED.test(line)) return undefined;
    const wanted = widthOf(own, line);
    const drawn = widthOf(basic, line);
    if (wanted === undefined || drawn === undefined) return undefined;
    letters += [...line].length;
    missing += wanted - drawn;
  }
  if (letters === 0) return undefined;
  const most = Math.min(size * ADDED_SHARE, SPACING_LIMIT - spacing);
  // The hair keeps a full tenth that arithmetic left just short.
  const tenths = Math.floor(Math.min(missing / letters, most) * 10 + 1e-6);
  return tenths > 0 ? tenths / 10 : undefined;
}

/** The most of `added`, in tenths of a px, that keeps a text within `allowed` lines. */
export function spacingWithin(added: number, allowed: number, linesWith: (spacing: number) => number): number {
  if (linesWith(added) <= allowed) return added;
  let kept = 0;
  let tooMuch = Math.round(added * 10);
  while (tooMuch - kept > 1) {
    const tenths = Math.floor((kept + tooMuch) / 2);
    if (linesWith(tenths / 10) > allowed) tooMuch = tenths;
    else kept = tenths;
  }
  return kept / 10;
}

/** The `letter-spacing` of a text: where its box shrinks it, the added part shrinks along and its own does not. */
export function spacingCss(own: string, added: number): string {
  return `calc(${own} + ${added}px * var(${FIT_VAR}, 1))`;
}

const GENERIC_OF = { serif: 'serif', mono: 'monospace', sans: 'sans-serif' } as const;

/** The stack a text is drawn in for a file in basic fonts. */
export function basicStack(stack: string): string {
  return `"${pptxFont(stack, 'basic')}", ${GENERIC_OF[fontClass(fontFamilies(stack))]}`;
}

/** The letters a text shows, `text-transform` applied. */
export function shownLetters(text: string, transform: string): string {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  return transform === 'capitalize' ? text.replace(/(?<![\p{L}\p{M}\p{N}'\u2019])\p{L}/gu, (letter) => letter.toUpperCase()) : text;
}

/** The fonts one of which has to be here for a text to look as it was set; none when it names no font, or a basic one. */
export function fontsToMatch(stack: string): string[] {
  const [first, second] = fontFamilies(stack);
  if (!first || isGenericFont(first) || first.toLowerCase() === pptxFont(stack, 'basic').toLowerCase()) return [];
  return second && isOfficeFont(first) && !isGenericFont(second) ? [first, second] : [first];
}

const quoted = (family: string): string => `"${family.replace(/["\\]/g, '\\$&')}"`;

/** Measures single lines in the page. */
function pageLineWidth(doc: Document): { widthOf: LineWidth; done(): void } {
  const line = doc.createElement('span');
  line.setAttribute('aria-hidden', 'true');
  Object.assign(line.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'pre', tabSize: '0', letterSpacing: 'normal', wordSpacing: 'normal' });
  doc.body.append(line);
  return {
    widthOf(font, text) {
      line.style.font = '';
      line.style.font = font;
      if (!line.style.font) return undefined;
      line.textContent = text;
      const { width } = line.getBoundingClientRect();
      return Number.isFinite(width) ? width : undefined;
    },
    done: () => line.remove(),
  };
}

const UNITS = '.open-artifacts-text, .open-artifacts-list, [data-open-artifacts-block]';
/** What a text holds that is not set in its font. */
const NOT_WORDS = 'svg, [aria-hidden="true"], [data-math-source], [data-open-artifacts-cell-picture]';

/** The elements that hold the words of a text themselves, with those words. */
function wordsIn(unit: Element): { holder: Element; text: string }[] {
  const found: { holder: Element; text: string }[] = [];
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const holder = node.parentElement;
    const other = holder?.closest(NOT_WORDS);
    if (holder && node.nodeValue && !(other && unit.contains(other))) found.push({ holder, text: node.nodeValue });
  }
  return found;
}

/** Colors of the wide gamuts end in ` / alpha)`. */
const seeThrough = (color: string): boolean => (toRgba(color)?.a ?? Number(/\/ *([\d.]+)\)$/.exec(color)?.[1] ?? 1)) < 1;

/** Office paints spaced letters one by one, so where they are see-through their overlaps would show. */
function paintsOver(unit: Element, holders: readonly Element[], root: Element): boolean {
  const clear = (el: Element | null, stop: Element | null): boolean => {
    for (let at = el; at && at !== stop; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (parseFloat(style.opacity) < 1 || style.backgroundClip.includes('text')) return true;
    }
    return false;
  };
  return (
    clear(unit, root.parentElement) ||
    holders.some((holder) => seeThrough(getComputedStyle(holder).color) || clear(holder, unit)) ||
    [...unit.querySelectorAll('li')].some((item) => seeThrough(getComputedStyle(item, '::marker').color)) ||
    [...unit.querySelectorAll('[data-open-artifacts-line-marker]')].some((item) => seeThrough(getComputedStyle(item, '::before').color))
  );
}

/** A text that may get more space between its letters. */
interface Respaced {
  unit: HTMLElement;
  /** The lines it took in its own font. */
  lines: number;
  /** Its own `letter-spacing`. */
  spacing: string;
  added: number;
}

export interface BasicFontsPage {
  /** Fits the texts of a slide to their boxes again. */
  refit(root: HTMLElement, slide: MountedSlide['slide']): void;
  /** How many lines a text takes. */
  lines(el: HTMLElement): number;
  /** How long a file may wait for fonts in all, ms. */
  limitMs?: number;
}

/** Returns what puts a drawn slide into the basic fonts, for the slides of one file. */
export function basicFontsFor({ refit, lines, limitMs = 8000 }: BasicFontsPage): (mounted: Pick<MountedSlide, 'root' | 'slide'>) => Promise<void> {
  let waitLeft = limitMs;

  const settle = async (waits: Promise<unknown>[]): Promise<void> => {
    if (!waits.length || waitLeft <= 0) return;
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitLeft); });
    await Promise.race([Promise.allSettled(waits), late]).finally(() => clearTimeout(timer));
    waitLeft -= performance.now() - start;
  };

  return async ({ root, slide }) => {
    const { fonts } = document;
    const brought = new Set([...fonts].map((face) => face.family.replace(/^["']|["']$/g, '').toLowerCase()));
    const isHere = (family: string, look: string, text: string): boolean =>
      brought.has(family.toLowerCase()) ? fonts.check(`${look} ${quoted(family)}`, text) : isFontAvailable(family);

    const texts = [...root.querySelectorAll<HTMLElement>(UNITS)].flatMap((unit) => {
      const stack = getComputedStyle(unit).fontFamily;
      if (!fontsToMatch(stack).length) return [];
      const fit = Number.parseFloat(getComputedStyle(unit).getPropertyValue(FIT_VAR)) || 1;
      const words = wordsIn(unit).map(({ holder, text }) => {
        const style = getComputedStyle(holder);
        return {
          holder,
          text: shownLetters(text, style.textTransform),
          stack: style.fontFamily,
          look: `${style.fontStyle} ${style.fontWeight} ${px(style.fontSize, 32) / fit}px`,
        };
      });
      return paintsOver(unit, words.map((word) => word.holder), root) ? [] : [{ unit, fit, words }];
    });
    const letters = new Map<string, string>();
    for (const { look, stack, text } of texts.flatMap(({ words }) => words)) {
      for (const font of [`${look} ${stack}`, `${look} ${basicStack(stack)}`]) letters.set(font, (letters.get(font) ?? '') + text);
    }
    await settle([...letters].map(([font, text]) => fonts.load(font, text)));

    const page = pageLineWidth(document);
    const respaced: Respaced[] = [];
    try {
      for (const { unit, fit, words } of texts) {
        const here = words.every(({ look, stack: own, text }) => {
          const wanted = fontsToMatch(own);
          return (!wanted.length || wanted.some((family) => isHere(family, look, text))) && isHere(pptxFont(own, 'basic'), look, text);
        });
        if (!here) continue;
        const style = getComputedStyle(unit);
        const added = spaceToAdd(
          words.map((word) => ({ text: word.text, own: `${word.look} ${word.stack}`, basic: `${word.look} ${basicStack(word.stack)}` })),
          { size: px(style.fontSize, 32) / fit, spacing: px(style.letterSpacing) },
          page.widthOf,
        );
        const written = unit.style.letterSpacing || style.letterSpacing;
        if (added) respaced.push({ unit, lines: lines(unit), spacing: written === 'normal' ? '0px' : written, added });
      }
    } finally {
      page.done();
    }

    root.style.fontFamily = basicStack(getComputedStyle(root).fontFamily);
    for (const el of root.querySelectorAll<HTMLElement>('[style*="font-family"]')) {
      if (el instanceof HTMLElement && el.style.fontFamily && !el.closest('svg')) el.style.fontFamily = basicStack(el.style.fontFamily);
    }
    for (const { unit, spacing, added } of respaced) unit.style.letterSpacing = spacingCss(spacing, added);
    refit(root, slide);

    for (const { unit, lines: own, spacing, added } of respaced) {
      const linesWith = (more: number): number => {
        unit.style.letterSpacing = spacingCss(spacing, more);
        return lines(unit);
      };
      const allowed = Math.max(own, linesWith(0));
      linesWith(spacingWithin(added, allowed, linesWith));
    }
    // Boxes that changed size are fitted when the page is drawn again.
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
}

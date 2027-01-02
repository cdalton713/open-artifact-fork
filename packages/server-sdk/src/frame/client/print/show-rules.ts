/** What the page's style sheets say about how its parts come into view. */

import { pageRules } from './rules.ts';
import { styleOf } from './undo.ts';

/** The properties besides the opacity with which something comes into view. */
export const ENTRANCE = ['transform', 'translate', 'scale', 'rotate', 'filter', 'clip-path'];
const LOOKS = ['opacity', ...ENTRANCE];

export type Look = Record<string, string>;

export const isNone = (value: string): boolean => value === '' || value === 'none';
export const isAnimated = ({ animationName }: CSSStyleDeclaration): boolean => !isNone(animationName);

/** A class with which an element comes into view, or moves. */
export interface ClassRule {
  name: string;
  /** Selects the element without that class. */
  owner: string;
  /** What follows the element in the selector: then the rule is about something inside it. */
  inside: string;
  /** The rule makes it visible, and does not only move it. */
  shows: boolean;
  /** How the element looks when it has come. */
  look: Look;
}

export interface ShowRules {
  classes: ClassRule[];
  /** Selects what shows while the pointer or the focus is on something around it. */
  onInteraction: string[];
  /** Selects what has a pseudo-element that shows while the pointer or the focus is on it. */
  pseudoOnInteraction: string[];
}

/** The selector of a rule with the selectors of the rules it is nested in. */
function wholeSelector(rule: CSSRule): string {
  const own = rule instanceof CSSStyleRule ? rule.selectorText : '';
  const outer = rule.parentRule ? wholeSelector(rule.parentRule) : '';
  if (!own || !outer) return own || outer;
  const [inner, around] = own.includes(',') || outer.includes(',') ? [`:is(${own})`, `:is(${outer})`] : [own, outer];
  return own.includes('&') ? own.replaceAll('&', around) : `${around} ${inner}`;
}

/** Whether all the media queries around a rule hold now. */
function holdsNow(rule: CSSRule): boolean {
  for (let at = rule.parentRule; at; at = at.parentRule) if (at instanceof CSSMediaRule && !matchMedia(at.media.mediaText).matches) return false;
  return true;
}

/** Each class of a selector list, apart from the rest of the element that has it. */
function* classesOf(selectors: string): Generator<Pick<ClassRule, 'name' | 'owner' | 'inside'>> {
  // A state or a function in the selector says more than the class does.
  if (/[(\\:]/.test(selectors)) return;
  for (const selector of selectors.split(',').map((each) => each.trim()))
    for (const { 0: compound, index } of selector.matchAll(/[^\s>+~]+/g))
      for (const { 0: dotted, index: at } of compound.matchAll(/\.-?[a-z_][\w-]*/gi)) {
        const rest = compound.slice(0, at) + compound.slice(at + dotted.length);
        yield { name: dotted.slice(1), owner: selector.slice(0, index) + (rest || '*'), inside: selector.slice(index + compound.length) };
      }
}

export function readShowRules(): ShowRules {
  const rules = [...pageRules()].map(({ rule }) => rule);
  const lastFrames = new Map<string, CSSStyleDeclaration | undefined>();
  for (const rule of rules) if (rule instanceof CSSKeyframesRule) lastFrames.set(rule.name, [...rule.cssRules].filter((frame) => frame instanceof CSSKeyframeRule).findLast(({ keyText }) => /100%|to/.test(keyText))?.style);
  /** How a rule leaves an element: as the last frames of its animations say, or else the rule. */
  const lookOf = (style: CSSStyleDeclaration): Look => {
    const animations = isAnimated(style) ? style.animationName.split(/,\s*/) : [];
    const sources = [...animations.flatMap((name) => lastFrames.get(name) ?? []), style];
    // An animation defined nowhere to be read may end in anything.
    const unknown = animations.some((name) => !lastFrames.has(name)) ? 'none' : '';
    return Object.fromEntries(LOOKS.map((name) => [name, sources.map((source) => source.getPropertyValue(name)).find(Boolean) ?? unknown]));
  };
  const found: ShowRules = { classes: [], onInteraction: [], pseudoOnInteraction: [] };
  for (const rule of rules) {
    const style = rule instanceof CSSStyleRule ? styleOf(rule) : null;
    if (!style) continue;
    const opacity = Number(style.opacity || '0');
    if (opacity >= 0.9)
      for (const selector of wholeSelector(rule).split(',')) {
        const element = selector.replace(/::?(?:before|after)\b/, '');
        const atRest = element.replace(/:(?:hover|focus[\w-]*|active)/g, '');
        if (atRest === element || !CSS.supports(`selector(${atRest})`)) continue;
        if (element !== selector) found.pseudoOnInteraction.push(atRest);
        else if (/:\S*[\s>+~]/.test(element)) found.onInteraction.push(atRest);
      }
    const shows = opacity >= 0.5 || isAnimated(style);
    if ((shows || LOOKS.some((name) => style.getPropertyValue(name))) && holdsNow(rule)) for (const each of classesOf(wholeSelector(rule))) found.classes.push({ ...each, shows, look: lookOf(style) });
  }
  return found;
}

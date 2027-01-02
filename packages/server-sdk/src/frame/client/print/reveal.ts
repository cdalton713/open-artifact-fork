/**
 * Pages that show their parts as they are scrolled into view. What the person has not come to is still see-through and
 * would leave gaps on paper: it is shown the way the page itself would show it. What is hidden for another reason stays
 * hidden: answers, menus, tabs, and what a script still has to draw.
 */

import { sharedSize } from './boxes.ts';
import { applyPlan, planStyles, UNSEEN_OPACITY, type StylePlan } from './motion.ts';
import { ENTRANCE, isNone, readShowRules, type ClassRule, type Look } from './show-rules.ts';
import { styleOf, type Changes } from './undo.ts';
import { awaitsScript } from './unfinished.ts';

/** What the page did with its elements before the print. */
export interface PageHistory {
  /** The elements an IntersectionObserver watches, each with the classes it had when that began. */
  watched: WeakMap<Element, string>;
  /** What was pressed or typed in, with all that is around it. */
  touched: WeakSet<EventTarget>;
}

/** Classes that say that something has come into view, each also with `is-` before it. */
const SHOWN_NAMES = new Set(['in', 'inview', 'in-view', 'visible', 'revealed', 'shown', 'animate', 'animated', 'appear', 'appeared', 'entered']);
const saysShown = (name: string): boolean => SHOWN_NAMES.has(name.toLowerCase().replace(/^is-/, ''));

/** What the names of parts begin with that are hidden on purpose. */
const HIDDEN_PARTS = ['ans', 'solution', 'hint', 'feedback', 'expla', 'correct', 'spoiler', 'quiz', 'question', 'toast', 'tooltip', 'copied', 'invalid', 'tab(?!le)', 'menu', 'modal', 'dialog', 'accord', 'faq', 'dropdown'];
const HIDDEN_ON_PURPOSE = new RegExp(`(?<![a-z])(?:${HIDDEN_PARTS.join('|')})`, 'i');

/** A utility class that shows the element in some state only, as `group-hover:opacity-100`. */
const STATE_UTILITY = /(?:^|\s)\S*(?:hover|focus|peer|open|checked|data-|aria-)\S*:(?:opacity|visible)/;
/** A utility class for how the element looks before it is shown. */
const BEFORE_UTILITY = /^-?(?:opacity|translate|scale|blur)-/;

const words = (classes: string | null | undefined): string[] => classes?.split(/\s+/).filter(Boolean) ?? [];
const isAnyElement = ({ owner }: ClassRule): boolean => owner.endsWith('*');

/** Covers more than half of its own size of the other, across and down, as the panels of a carousel do. */
function liesOn(element: Element, other: Element | null): boolean {
  if (!other) return false;
  const [own, below] = [element.getBoundingClientRect(), other.getBoundingClientRect()];
  const [across, down] = sharedSize(own, below);
  return across > own.width / 2 && down > own.height / 2;
}
const standsFree = (element: Element): boolean =>
  getComputedStyle(element).pointerEvents !== 'none' && ![element.previousElementSibling, element.nextElementSibling].some((sibling) => sibling && liesOn(sibling, element));

/** A computed value; the transform as the page wrote it, where the browser tells. */
const valueOf = (element: Element, name: string): string => (name === 'transform' && element.computedStyleMap?.().get(name)?.toString()) || getComputedStyle(element).getPropertyValue(name);

/** Without the way it came, a transform that also centres the element keeps the half of its size. */
function centredOnly(name: string, value: string): string {
  const lengths = value.startsWith('translate(') ? value.slice('translate('.length, value.indexOf(')')) : value;
  const [x, y] = lengths.split(/[, ]+/);
  const kept = [x, y].map((length) => (length === '-50%' ? length : '0px'));
  if (!kept.includes('-50%')) return 'none';
  return name === 'transform' ? `translate(${kept.join()})` : kept.join(' ');
}

/** How the elements of one kind look that are shown already. */
class Twins {
  #shown: Element[];
  #watched: PageHistory['watched'];
  /** By the class that was looked past: the shown elements by their kind. */
  #kinds = new Map<string, Map<string, Element[]>>();
  #looks = new Map<Element[], Look>();

  constructor(watched: PageHistory['watched']) {
    this.#watched = watched;
    const moving = new Set((document.getAnimations?.() ?? []).filter(({ playState }) => playState === 'running').map(({ effect }) => (effect instanceof KeyframeEffect && !effect.pseudoElement ? effect.target : null)));
    this.#shown = [...document.querySelectorAll('body *')].filter((element) => !moving.has(element) && Number(getComputedStyle(element).opacity) >= 0.9);
  }

  /** Tag and classes from before it was shown, without what only says how it looked then. */
  #kindOf(element: Element, without: string): string {
    const classes = this.#watched.has(element) ? words(this.#watched.get(element)) : [...element.classList];
    return [element.tagName, ...classes.filter((name) => name !== without && !BEFORE_UTILITY.test(name))].join(' ');
  }

  /** What the shown elements of its kind agree on, but for the class `without`; null when there are none. */
  lookFor(element: Element, without = ''): Look | null {
    const kind = this.#kindOf(element, without);
    if (!kind.includes(' ')) return null;
    let kinds = this.#kinds.get(without);
    if (!kinds) {
      this.#kinds.set(without, (kinds = new Map()));
      for (const shown of this.#shown) {
        const its = this.#kindOf(shown, without);
        const same = kinds.get(its);
        if (same) same.push(shown);
        else kinds.set(its, [shown]);
      }
    }
    const twins = kinds.get(kind);
    if (!twins) return null;
    let look = this.#looks.get(twins);
    if (!look) {
      const agreed: Look = Object.fromEntries(ENTRANCE.map((name) => {
        const values = new Set(twins.map((twin) => valueOf(twin, name)));
        return [name, values.size === 1 ? [...values][0]! : ''];
      }));
      this.#looks.set(twins, agreed);
      look = agreed;
    }
    return look;
  }
}

/** How an element looks once it is shown: as its rules leave it, as its twins look, or simply visible and in its place. */
function shownLook(element: Element, rules: Look[], twin: Look | null): Record<string, string> {
  const ruled = (name: string): string => rules.map((look) => look[name]).filter(Boolean).at(-1) ?? '';
  const styles: Record<string, string> = { opacity: Number(ruled('opacity')) > 0 ? String(Number(ruled('opacity'))) : '1' };
  const inline = styleOf(element);
  const fadesInline = !!inline?.opacity;
  for (const name of ENTRANCE) {
    const isInline = !!inline?.getPropertyValue(name);
    // A script that fades by a class and not here wrote this for something else.
    if (isInline && !fadesInline) continue;
    const now = valueOf(element, name);
    const isGuess = !twin && rules.length === 0 && fadesInline === isInline;
    const look = twin?.[name] || ruled(name) || (isGuess ? centredOnly(name, now) : '');
    if (look && !(isNone(look) && isNone(now))) styles[name] = look;
  }
  return styles;
}

/** Shows what is unseen. The result: the elements that do not show from behind. */
export function revealUnseen(changes: Changes, { watched, touched }: PageHistory): HTMLElement[] {
  const plan: StylePlan = new Map();
  const [withBack, unseen, waiting]: HTMLElement[][] = [[], [], []];
  for (const element of document.querySelectorAll<HTMLElement>('body *')) {
    const style = getComputedStyle(element);
    if (style.contentVisibility === 'auto') planStyles(plan, element, { 'content-visibility': 'visible' });
    if (style.backfaceVisibility === 'hidden' && style.transformStyle !== 'preserve-3d') withBack!.push(element);
    if (Number(style.opacity || '1') < UNSEEN_OPACITY) unseen!.push(element);
    if (watched.has(element)) waiting!.push(element);
  }
  if (unseen!.length > 0) {
    const show = new Reveal(plan, waiting!, unseen!, { watched, touched });
    // From the inside out: a part is shown when all that is in it is.
    for (const element of unseen!.reverse()) show.look(element);
  }
  applyPlan(plan, changes);
  return withBack!;
}

class Reveal {
  #plan: StylePlan;
  #history: PageHistory;
  #rules = readShowRules();
  /** Rules that show something inside an element once that one has come into view. */
  #fromOutside: ClassRule[];
  #twins: Twins;

  constructor(plan: StylePlan, waiting: Element[], unseen: Element[], history: PageHistory) {
    this.#plan = plan;
    this.#history = history;
    this.#twins = new Twins(history.watched);
    const showing = this.#rules.classes.filter(({ shows }) => shows);
    const waitingUnseen = unseen.filter((element) => history.watched.has(element));
    const isStillWaited = (rule: ClassRule): boolean =>
      rule.inside === '' && (!isAnyElement(rule) || saysShown(rule.name)) && waitingUnseen.some((element) => !element.classList.contains(rule.name) && element.matches(rule.owner));
    const awaited = new Set(showing.filter(isStillWaited).map(({ name }) => name));
    const hasCome = (rule: ClassRule): boolean => waiting.some((element) => element.matches(rule.owner) && this.#hasGained(element, rule.name) && !history.touched.has(element));
    this.#fromOutside = showing.filter((rule) => rule.inside !== '' && saysShown(rule.name) && !/reveal|shown/i.test(rule.name) && (awaited.has(rule.name) || hasCome(rule)));
  }

  look(element: HTMLElement): void {
    const { watched, touched } = this.#history;
    const outside = this.#ruleFromOutside(element);
    const isWaiting = watched.has(element) && !touched.has(element) && !STATE_UTILITY.test(element.classList.value) && ![...element.classList].some((name) => this.#hasGained(element, name));
    if (!(outside || isWaiting) || !standsFree(element)) return;
    const parts = [...element.querySelectorAll('*')];
    if (!parts.every((part) => this.#willShow(part))) return;
    const showsPseudo = (part: Element): boolean => this.#showsOnInteraction(part, this.#rules.pseudoOnInteraction);
    if ([element, ...parts].some((part) => awaitsScript(part, showsPseudo))) return;
    const isAbout = (rule: ClassRule): boolean => element.matches(rule.owner + rule.inside);
    const matching = this.#rules.classes.filter((rule) => (!isAnyElement(rule) || saysShown(rule.name)) && isAbout(rule));
    const name = (outside ?? matching.find(({ shows }) => shows) ?? matching.find(({ look }) => Number(look.opacity) > 0))?.name;
    const looks = this.#rules.classes.filter((rule) => rule.name === name && isAbout(rule)).map(({ look }) => look);
    planStyles(this.#plan, element, shownLook(element, looks, this.#twins.lookFor(element, name)));
  }

  /** The class came after the page had begun to wait for the element. */
  #hasGained(element: Element, name: string): boolean {
    return element.classList.contains(name) && !words(this.#history.watched.get(element)).includes(name);
  }

  #ruleFromOutside(element: Element): ClassRule | undefined {
    return this.#fromOutside.find(({ name, owner, inside }) => {
      if (HIDDEN_ON_PURPOSE.test(owner + inside) || !element.matches(owner + inside)) return false;
      for (let at = element.parentElement; at; at = at.parentElement) if (this.#history.watched.has(at) && at.matches(owner)) return !at.classList.contains(name);
      return false;
    });
  }

  #showsOnInteraction(element: Element, selectors: string[]): boolean {
    return STATE_UTILITY.test(element.getAttribute('class') ?? '') || selectors.some((selector) => element.matches(selector));
  }

  /** The part is visible, will be, or waits for the pointer: nothing is missing when it is shown as it is. */
  #willShow(part: Element): boolean {
    const { opacity, visibility } = getComputedStyle(part);
    if (Number(opacity || '1') >= UNSEEN_OPACITY && visibility !== 'hidden') return true;
    return this.#plan.get(part)?.opacity !== undefined || this.#showsOnInteraction(part, this.#rules.onInteraction);
  }
}

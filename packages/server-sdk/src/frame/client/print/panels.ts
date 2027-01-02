/**
 * Side panels folded away to no width. Their text runs one letter to a line and would make the page endless once it is as
 * tall as what it holds, so their height is held. The paper may give them a width again: then they count as open.
 */

import { ancestors, childrenOf, holdsBack, laysOutChildren, pageHeight } from './boxes.ts';
import { Changes, type Step } from './undo.ts';

/** The widths in pixels a folded panel is tried with. What is narrower than the first is part of the folded panel. */
const TRIED_WIDTHS = [120, 480];
/** Room left under a page whose panels were tried open. */
const TRIED_ROOM = 100;

interface Panel {
  element: HTMLElement;
  foldedWidth: number;
  isOpen: boolean;
  held: Changes;
  styles: Record<string, string>;
}

const isFolded = (element: HTMLElement): boolean => {
  if (element.clientWidth > 0 || element.scrollHeight <= element.clientHeight + 40) return false;
  return holdsBack(element) && getComputedStyle(element).overflowX !== 'visible';
};

function holdingStyles(element: HTMLElement): Record<string, string> {
  const { contain, paddingTop, paddingBottom } = getComputedStyle(element);
  const rest = contain.split(/\s+/).filter((word) => !/^(?:none|(?:inline-)?size)$/.test(word));
  const height = element.clientHeight - (parseFloat(paddingTop) || 0) - (parseFloat(paddingBottom) || 0);
  return {
    contain: rest.some((word) => word === 'content' || word === 'strict') ? 'strict' : ['size', ...rest].join(' '),
    'contain-intrinsic-height': `${height}px`,
    'overflow-y': 'hidden',
  };
}

export class FoldedPanels {
  #panels = new Map<HTMLElement, Panel>();
  #observer: ResizeObserver;

  /** `Observer`: the browser's own, which the page may have replaced. `onWidth` runs after a panel got another width. */
  constructor(Observer: typeof ResizeObserver, onWidth: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.#observer = new Observer(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        onWidth();
      });
    });
  }

  get any(): boolean {
    return this.#panels.size > 0;
  }
  get someOpen(): boolean {
    return [...this.#panels.values()].some((panel) => panel.isOpen);
  }

  /** Holds the folded panels outside of what grows. The result lets go of those that were not held before. */
  watch(growing: Set<Element>): Step {
    if (!CSS.supports('contain-intrinsic-height', '1px')) return () => {};
    const added: Panel[] = [];
    for (const element of document.body.querySelectorAll<HTMLElement>('*')) {
      if (growing.has(element) || this.#panels.has(element) || !isFolded(element)) continue;
      const panel: Panel = { element, foldedWidth: element.offsetWidth, isOpen: false, held: new Changes(), styles: holdingStyles(element) };
      this.#panels.set(element, panel);
      added.push(panel);
      for (const watched of [element, ...childrenOf(element)]) this.#observer.observe(watched);
    }
    this.look();
    return () => {
      for (const { element, held } of added) {
        held.undo();
        this.#panels.delete(element);
        for (const watched of [element, ...childrenOf(element)]) this.#observer.unobserve(watched);
      }
    };
  }

  /** Finds out which panels have a width now and holds the others. Says whether one has opened. */
  look(): boolean {
    const panels = [...this.#panels.values()];
    const wereFolded = panels.filter((panel) => !panel.isOpen);
    for (const { held } of panels) held.undo();
    for (const panel of panels) panel.isOpen = panel.element.offsetWidth > panel.foldedWidth;
    for (const panel of panels) if (!panel.isOpen) panel.held.forceForNow(panel.element, panel.styles);
    return wereFolded.some((panel) => panel.isOpen);
  }

  /** Forgets all panels; they are as the page has them. */
  letGo(): void {
    this.#observer.disconnect();
    for (const { held } of this.#panels.values()) held.undo();
    this.#panels.clear();
  }

  /** A panel, or what it is in, is on its way to another width. */
  get areMoving(): boolean {
    return [...this.#panels.keys()]
      .flatMap((element) => {
        const chain = foldedChain(element);
        return [...chain, chain.at(-1)!.parentElement ?? element];
      })
      .flatMap((element) => element.getAnimations?.() ?? [])
      .some((animation) => animation instanceof CSSTransition && /width|flex|columns/.test(animation.transitionProperty));
  }

  /**
   * How long the page may get when its folded panels open on paper, or 0 when it stays within the window. Panels that do
   * not make it longer stay open from now on. `openAll` opens every box that scrolls.
   */
  heightOnceOpen(changes: Changes, openAll: (changes: Changes) => void): number {
    const folded = [...this.#panels.values()].filter((panel) => !panel.isOpen && panel.element.isConnected);
    if (folded.length === 0) return 0;
    const [still, opened] = [new Changes(), new Changes()];
    const closedHeight = pageHeight();
    const elements = folded.map(({ element }) => element);
    const chains = elements.filter((element) => !elements.some((other) => other !== element && other.contains(element))).map(foldedChain);
    let staysOpen = false;
    try {
      const moving = new Set(chains.flatMap((chain) => [...chain, chain.at(-1)!.parentElement ?? chain[0]!]));
      for (const element of moving) still.force(element, { 'transition-property': 'none' });
      for (const { held } of folded) held.undo();
      openAll(opened);
      if (pageHeight() <= closedHeight) {
        staysOpen = true;
        changes.absorb(opened);
        for (const { element } of folded) this.#panels.delete(element);
        return 0;
      }
      for (const element of chains.flat()) opened.force(element, { 'min-width': '1px' });
      openAll(opened);
      // As narrow as it can be a panel is at its longest: no width makes the page longer than that.
      const longest = pageHeight();
      const height = Math.min(longest, Math.max(...TRIED_WIDTHS.map((width) => heightWithPanels(chains, width, openAll))) + TRIED_ROOM);
      return height > innerHeight ? height : 0;
    } catch {
      return 0;
    } finally {
      opened.undo();
      void document.body.offsetWidth;
      still.undo();
      if (!staysOpen) for (const { element, styles, held } of folded) held.forceForNow(element, styles);
    }
  }
}

/** The panel and the narrow boxes around it, which are folded with it. */
function foldedChain(panel: HTMLElement): HTMLElement[] {
  const around = ancestors(panel).filter((element) => element !== document.body);
  const end = around.findIndex((element) => element.clientWidth >= TRIED_WIDTHS[0]!);
  return [panel, ...around.slice(0, end === -1 ? undefined : end)];
}

function heightWithPanels(chains: HTMLElement[][], width: number, openAll: (changes: Changes) => void): number {
  const trial = new Changes();
  const outermost = chains.map((chain) => chain.at(-1)!);
  const grids = new Set(outermost.flatMap(({ parentElement }) => (parentElement && laysOutChildren(getComputedStyle(parentElement)) && getComputedStyle(parentElement).display.includes('grid') ? [parentElement] : [])));
  const besides = (grid: Element): HTMLElement[] => childrenOf(grid).filter((child) => !outermost.includes(child));
  const widthsBefore = new Map([...grids].flatMap(besides).map((child) => [child, child.clientWidth]));
  try {
    for (const element of chains.flat()) trial.force(element, { width: `${width}px`, 'min-width': `${width}px`, 'max-width': 'none' });
    for (const grid of grids) {
      // Tracks of a fixed width let the panel lie over what is beside it: padding takes that room away instead.
      if (besides(grid).some((child) => child.clientWidth < widthsBefore.get(child)!)) continue;
      const panels = outermost.filter(({ parentElement }) => parentElement === grid).length;
      const padding = width * panels + parseFloat(getComputedStyle(grid).paddingRight);
      trial.force(grid, { width: `${grid.offsetWidth}px`, 'box-sizing': 'border-box', 'padding-right': `${padding}px` });
    }
    openAll(trial);
    return pageHeight();
  } finally {
    trial.undo();
  }
}

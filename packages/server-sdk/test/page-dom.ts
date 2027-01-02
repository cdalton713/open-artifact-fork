/**
 * A small document for the page's behaviors (client/page/*.ts) that measure: elements with a tag, words and a box in the
 * page, a window that scrolls over them, and the lookups those behaviors use. `document`, `window` and the rest are put
 * on `globalThis` by {@link showPage}, before the module under test is imported.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const TEXT = 3;
const SHOW_TEXT = 4;

export interface Box {
  /** The top in the page (for something fixed: on the screen), and the height, px. The width is the window's. */
  top: number;
  height: number;
}

class Text {
  readonly nodeType = TEXT;
  parentElement: PageElement | null = null;
  readonly nodeValue: string;
  constructor(words: string) {
    this.nodeValue = words;
  }
}

export class PageElement {
  readonly nodeType = 1;
  readonly localName: string;
  readonly tagName: string;
  readonly attributes: Record<string, string>;
  readonly childNodes: (PageElement | Text)[] = [];
  parentElement: PageElement | null = null;
  box: Box = { top: 0, height: 0 };
  css: Record<string, string> = {};
  style: Record<string, string> = {};
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  scrollWidth = 0;
  clientWidth = 0;
  clientTop = 0;
  constructor(tag: string, attributes: Record<string, string>) {
    this.localName = tag;
    this.tagName = tag.toUpperCase();
    this.attributes = attributes;
  }
  get id(): string {
    return this.attributes.id ?? '';
  }
  get children(): PageElement[] {
    return this.childNodes.filter((node) => node instanceof PageElement);
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  contains(other: Any): boolean {
    for (let at = other; at; at = at.parentElement) if (at === this) return true;
    return false;
  }
  /** Lists of tag names only. */
  closest(selector: string): PageElement | null {
    const tags = selector.split(',');
    for (let at: PageElement | null = this; at; at = at.parentElement) if (tags.includes(at.localName)) return at;
    return null;
  }
  getElementsByTagName(tag: string): PageElement[] {
    return descendants(this).filter((el) => el.localName === tag.toLowerCase());
  }
  getBoundingClientRect(): Any {
    const top = this.box.top - (isFixed(this) ? 0 : page.scrollY);
    return { top, bottom: top + this.box.height, height: this.box.height, left: 0, right: page.width, width: page.width };
  }
  getClientRects(): Any[] {
    return this.css.display === 'none' ? [] : [this.getBoundingClientRect()];
  }
  scrollTo({ top }: { top: number }): void {
    if (this === page.root) scrollWindow(top);
    else this.scrollTop = top;
  }
  compareDocumentPosition(other: PageElement): number {
    const all = descendants(page.root);
    return all.indexOf(other) > all.indexOf(this) ? 4 : 2;
  }
}

const isFixed = (el: PageElement | null): boolean => !!el && (el.css.position === 'fixed' || isFixed(el.parentElement));
const descendants = (el: PageElement): PageElement[] => el.children.flatMap((child) => [child, ...descendants(child)]);

/** The page on show: its size, how far it is scrolled, and every scroll it was told to do. */
export const page = { root: new PageElement('html', {}), width: 800, height: 600, scrollY: 0, scrolls: [] as { top: number; behavior?: string }[] };

function scrollWindow(top: number): void {
  page.scrollY = Math.max(0, Math.min(top, page.root.scrollHeight - page.height));
  page.root.scrollTop = page.scrollY;
}

/** An element with its box, and what is in it: words, or more elements. */
export function el(tag: string, box: Box, inside: (PageElement | string)[] | string = [], attributes: Record<string, string> = {}, css: Record<string, string> = {}): PageElement {
  const made = new PageElement(tag, attributes);
  made.box = box;
  made.css = css;
  for (const child of typeof inside === 'string' ? [inside] : inside) {
    const node = typeof child === 'string' ? new Text(child) : child;
    node.parentElement = made;
    made.childNodes.push(node);
  }
  return made;
}

/** Puts `parts` in the window, scrolled to `scrollY`. */
export function showPage(parts: PageElement[], { height = 5000, scrollY = 0 }: { height?: number; scrollY?: number } = {}): void {
  const body = el('body', { top: 0, height }, parts);
  page.root = el('html', { top: 0, height }, [body]);
  Object.assign(page.root, { scrollHeight: height, clientHeight: page.height });
  page.scrolls = [];
  scrollWindow(scrollY);
  const all = (): PageElement[] => descendants(page.root);
  const document = {
    readyState: 'loading', hidden: false, body, documentElement: page.root, scrollingElement: page.root,
    addEventListener: () => undefined,
    getElementsByTagName: (tag: string) => all().filter((found) => found.localName === tag.toLowerCase()),
    getElementById: (id: string) => all().find((found) => found.id === id) ?? null,
    /** `:root` or `#id`, then a path of `tag:nth-child(n)` steps. */
    querySelector: (selector: string) => {
      const [start, ...steps] = selector.split(' > ');
      const from = start === ':root' ? page.root : (all().find((found) => `#${found.id}` === start) ?? null);
      return steps.reduce<PageElement | null>((at, step) => {
        const [, tag, nth] = /^(.+):nth-child\((\d+)\)$/.exec(step)!;
        const child = at?.children[Number(nth) - 1];
        return child?.localName === tag ? child : null;
      }, from);
    },
    querySelectorAll: () => [],
    elementsFromPoint: (_x: number, y: number) =>
      all()
        .filter((found) => found.css.display !== 'none' && found.getBoundingClientRect().top <= y && found.getBoundingClientRect().bottom > y)
        .sort((a, b) => Number(isFixed(b)) - Number(isFixed(a)) || all().indexOf(b) - all().indexOf(a)),
    createTreeWalker: (root: PageElement) => {
      const texts = (at: PageElement): Text[] => at.childNodes.flatMap((node) => (node instanceof Text ? [node] : texts(node)));
      const left = texts(root);
      const walker = { currentNode: null as Text | null, nextNode: () => (walker.currentNode = left.shift() ?? null) };
      return walker;
    },
  };
  Object.assign(globalThis, {
    window: globalThis, parent: globalThis, name: '', frameElement: null,
    document, Element: PageElement, HTMLElement: PageElement,
    Node: { TEXT_NODE: TEXT, DOCUMENT_POSITION_FOLLOWING: 4 },
    NodeFilter: { SHOW_TEXT },
    location: { pathname: '/_f/v1/', origin: 'http://page.localhost', hash: '' },
    addEventListener: () => undefined, removeEventListener: () => undefined,
    innerWidth: page.width, innerHeight: page.height,
    getComputedStyle: (of: PageElement) => ({ position: 'static', overflowX: 'visible', overflowY: 'visible', ...of.css }),
    matchMedia: () => ({ matches: false }),
    CSS: { escape: (text: string) => text },
  });
  Object.defineProperty(globalThis, 'scrollY', { configurable: true, get: () => page.scrollY });
}

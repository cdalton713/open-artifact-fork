/** What is changed on the page for paper, and how all of it is taken back. */

export type Step = () => void;

/** Runs a step whose failure must not stop what comes after it. */
export function tried(step: Step): void {
  try {
    step();
  } catch {
    // the page is a stranger's: one part of it that cannot be laid out leaves the others
  }
}

/** The declarations of a rule, or the inline style of an element: a form field called `style` hides that of its form. */
export function styleOf(owner: Element | CSSRule | CSSStyleSheet): CSSStyleDeclaration | null {
  const style: unknown = Reflect.get(owner, 'style');
  return style instanceof CSSStyleDeclaration ? style : null;
}

type Declaration = [name: string, value: string, priority: string];

/**
 * What to write to have this property as it is now. A longhand that came with a shorthand holding a variable has no
 * value of its own: then it is the shorthand.
 */
function written(style: CSSStyleDeclaration, name: string): Declaration {
  const isSet = Array.from(style).includes(name);
  for (let own = name; isSet && own; own = own.slice(0, Math.max(0, own.lastIndexOf('-')))) {
    const value = style.getPropertyValue(own);
    if (value) return [own, value, style.getPropertyPriority(own)];
  }
  return [name, style.getPropertyValue(name), style.getPropertyPriority(name)];
}

const longhands = new Map<string, string[]>();
/** The properties that a shorthand sets; of any other property that one. */
function setBy(name: string): string[] {
  let names = longhands.get(name);
  if (!names) longhands.set(name, (names = Array.from(scratch(`${name}:inherit`))));
  return names.length > 0 ? names : [name];
}

/** Writes a property as it is now. */
function writtenBack(style: CSSStyleDeclaration, name: string): Step {
  const before = setBy(name).map((own) => written(style, own));
  return () => before.forEach((declaration) => style.setProperty(...declaration));
}

/** Changes made to the page, taken back together, the last one first. */
export class Changes {
  #steps: Step[] = [];

  get any(): boolean {
    return this.#steps.length > 0;
  }

  /** Notes how to take a change back that was made just now. */
  add(undo: Step): void {
    this.#steps.push(undo);
  }

  undo(): void {
    const steps = this.#steps.splice(0);
    while (steps.length) tried(steps.pop()!);
  }

  /** Takes over what another list has noted. */
  absorb(other: Changes): void {
    this.#steps.push(...other.#steps.splice(0));
  }

  /** Inline styles that win over the page's own. */
  force(element: Element, styles: Record<string, string>): void {
    const style = styleOf(element);
    if (!style) return;
    for (const [name, value] of Object.entries(styles)) {
      this.add(writtenBack(style, name));
      style.setProperty(name, value, 'important');
    }
  }

  /** The same, but what the page itself writes there in the meantime stays when the change is taken back. */
  forceForNow(element: Element, styles: Record<string, string>): void {
    const style = styleOf(element);
    if (!style) return;
    for (const [name, value] of Object.entries(styles)) {
      const back = writtenBack(style, name);
      style.setProperty(name, value, 'important');
      const ours = style.getPropertyValue(name) + style.getPropertyPriority(name);
      this.add(() => {
        if (style.getPropertyValue(name) + style.getPropertyPriority(name) === ours) back();
      });
    }
  }

  /** A style sheet after all of the page's. */
  sheet(css: string): void {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    this.add(() => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
    });
  }

  listen(target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions): void {
    target.addEventListener(type, listener, options);
    this.add(() => target.removeEventListener(type, listener, options));
  }
}

const scratch = (text: string): CSSStyleDeclaration => {
  const { style } = document.createElement('i');
  style.cssText = text;
  return style;
};

/** Whether two `style` attributes say the same, in whatever order and words. */
function saysTheSame(one: string, other: string): boolean {
  if (one === other) return true;
  const [first, second] = [scratch(one), scratch(other)];
  const names = Array.from(first);
  if (names.length !== second.length) return false;
  if (names.some((name) => first.getPropertyValue(name) === '')) return first.cssText === second.cssText;
  return names.every((name) => first.getPropertyValue(name) === second.getPropertyValue(name) && first.getPropertyPriority(name) === second.getPropertyPriority(name));
}

/**
 * Notes every `style` attribute of the page. Undoing a change through the element's style leaves its attribute in other
 * words, or empty; the result writes back the ones that say what they said before.
 */
export function keepStyleTexts(roots: () => (Document | ShadowRoot)[]): Step {
  const styled = (): Element[] => roots().flatMap((root) => [...root.querySelectorAll('[style]')]);
  const textOf = (element: Element): string | null => element.getAttribute('style');
  const texts = new Map(styled().map((element) => [element, textOf(element)]));
  return () => {
    for (const element of styled()) {
      const text = texts.get(element) ?? null;
      if (!saysTheSame(text ?? '', textOf(element) ?? '')) continue;
      if (text === null) element.removeAttribute('style');
      else if (text !== textOf(element)) element.setAttribute('style', text);
    }
  };
}

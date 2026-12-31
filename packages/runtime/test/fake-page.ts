/** As much of a page as the unused-input tests need: boxes with a style, and listeners run in a browser's order. */

type Style = Partial<Record<'overflow' | 'overflowX' | 'overflowY' | 'direction' | 'writingMode' | 'display' | 'flexDirection' | 'cursor' | 'userSelect', string>>;

export class Box {
  /** The selectors it answers to in `matches` and `closest`. */
  is: string[] = [];
  style: Style = {};
  localName = 'div';
  shadowRoot: object | null = null;
  assignedSlot: Box | null = null;
  parentElement: Box | null = null;
  tabIndex = 0;
  isContentEditable = false;
  isConnected = true;
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 100;
  clientHeight = 100;
  scrollWidth = 100;
  scrollHeight = 100;
  captured: number[] = [];
  constructor(parent: Box | null = null, ...is: string[]) {
    this.parentElement = parent;
    this.is = is;
  }
  get parentNode(): Box | null {
    return this.parentElement;
  }
  matches(selector: string): boolean {
    return this.is.some((one) => selector.split(',').includes(one));
  }
  closest(selector: string): Box | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  setPointerCapture(id: number): void {
    this.captured.push(id);
  }
  /** `this` and what it is in, outward. */
  get path(): Box[] {
    return [this, ...(this.parentElement?.path ?? [])];
  }
}

class Shadow {}
export type Change = { attributeName: string | null; target: unknown };
type Hear = (event: never) => void;

export class FakePage {
  readonly root = new Box(null, 'html');
  readonly body = new Box(this.root, 'body');
  readonly button = new Box(this.body, 'button', 'summary');
  changes: Change[] = [];
  open: string[] = [];
  now = 10_000;
  readonly document = {
    activeElement: this.body as Box | null,
    fullscreenElement: null as unknown,
    pointerLockElement: null,
    designMode: 'off',
    documentElement: this.root,
    scrollingElement: this.root,
    body: this.body,
    querySelector: (selector: string) => (this.open.includes(selector) ? {} : null),
  };
  #listeners: { type: string; hear: Hear; capture: boolean; passive: boolean }[] = [];
  #saved = new Map<string, PropertyDescriptor | undefined>();

  constructor() {
    this.root.localName = 'html';
    this.body.localName = 'body';
    Object.assign(this.root.style, { overflow: 'visible' });
  }

  readonly add = (type: string, hear: Hear, options?: boolean | { capture?: boolean; passive?: boolean; signal?: AbortSignal }): void => {
    const capture = typeof options === 'object' ? options.capture === true : options === true;
    if (this.#listeners.some((one) => one.type === type && one.hear === hear && one.capture === capture)) return;
    if (typeof options === 'object') options.signal?.addEventListener('abort', () => this.remove(type, hear, capture));
    this.#listeners.push({ type, hear, capture, passive: typeof options !== 'object' || options.passive !== false });
  };
  readonly remove = (type: string, hear: Hear, capture = false): void => {
    this.#listeners = this.#listeners.filter((one) => !(one.type === type && one.hear === hear && one.capture === capture));
  };

  /**
   * An event on `target`: the capturing listeners of the window, then the bubbling ones, each as they are by then. A
   * wheel can be cancelled only where a listener that may do so is there before it sets out.
   */
  send(type: string, target: Box, fields: object = {}): { defaultPrevented: boolean } {
    let stopped = false;
    const event = {
      type, isTrusted: true, defaultPrevented: false, cancelable: type !== 'wheel' || this.#listeners.some((one) => one.type === type && !one.passive), timeStamp: this.now, target,
      preventDefault: () => (event.defaultPrevented = true),
      stopImmediatePropagation: () => (stopped = true),
      composedPath: () => [...target.path, this.document],
      ...fields,
    };
    const run = (capture: boolean): void => {
      for (const { hear } of this.#listeners.filter((one) => one.type === type && one.capture === capture)) if (!stopped) hear(event as never);
    };
    run(true);
    run(false);
    return event;
  }

  async press(key: string, target: Box = this.document.activeElement ?? this.body, fields: object = {}): Promise<{ defaultPrevented: boolean }> {
    const event = this.send('keydown', target, { key, keyCode: 0, repeat: false, isComposing: false, ...fields });
    await new Promise((resolve) => setTimeout(resolve));
    return event;
  }

  install(): void {
    const page = this;
    const styles = (box: Box): object => {
      const overflow = box.style.overflow ?? 'visible';
      return { direction: 'ltr', writingMode: 'horizontal-tb', display: 'block', flexDirection: 'row', cursor: 'auto', userSelect: 'auto', ...box.style, overflow, overflowX: box.style.overflowX ?? overflow, overflowY: box.style.overflowY ?? overflow };
    };
    const globals = {
      document: this.document,
      Element: Box,
      HTMLElement: Box,
      ShadowRoot: Shadow,
      Text: class {},
      innerWidth: 1000,
      innerHeight: 500,
      getComputedStyle: styles,
      getSelection: () => null,
      addEventListener: this.add,
      removeEventListener: this.remove,
      window: { addEventListener: this.add, removeEventListener: this.remove },
      MutationObserver: class {
        observe(): void {}
        disconnect(): void {}
        takeRecords(): Change[] {
          return page.changes.splice(0);
        }
      },
    };
    for (const [name, value] of Object.entries(globals)) {
      this.#saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
  }
  uninstall(): void {
    for (const [name, was] of this.#saved) {
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

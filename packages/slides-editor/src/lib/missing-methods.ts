/**
 * Methods some browsers people still use do not have. Each is added only where it is missing and never shows up
 * among a list's own keys.
 */

type List = unknown[];
type Test = (value: unknown, index: number, list: List) => unknown;

/**
 * The array methods, for the page and for the worker a slide's drawing runs in. The worker gets this function as
 * text, so nothing outside it may be named here.
 */
export function fillArrayMethods(prototype: object): void {
  const fill = (name: string, value: (this: List, ...args: never[]) => unknown): void => {
    if (!(name in prototype)) Object.defineProperty(prototype, name, { value, writable: true, configurable: true });
  };
  const lastWhere = (list: List, test: Test, self: unknown): number => {
    let index = list.length;
    while (index-- > 0) if (test.call(self, list[index], index, list)) return index;
    return -1;
  };
  fill('findLast', function (test: Test, self?: unknown) {
    const index = lastWhere(this, test, self);
    return index < 0 ? undefined : this[index];
  });
  fill('findLastIndex', function (test: Test, self?: unknown) {
    return lastWhere(this, test, self);
  });
  fill('at', function (index: number) {
    const place = Math.trunc(index) || 0;
    return this[place < 0 ? place + this.length : place];
  });
  fill('toSorted', function (compare?: (a: unknown, b: unknown) => number) {
    return Array.from(this).sort(compare);
  });
  fill('toReversed', function () {
    return Array.from(this).reverse();
  });
  fill('toSpliced', function (...args: [start: number, remove: number, ...added: List]) {
    const copy = Array.from(this);
    copy.splice(...args);
    return copy;
  });
  fill('with', function (index: number, value: unknown) {
    const copy = Array.from(this);
    const place = (Math.trunc(index) || 0) + (index < 0 ? copy.length : 0);
    if (place < 0 || place >= copy.length) throw new RangeError('Invalid index');
    copy[place] = value;
    return copy;
  });
}

/** A copy of plain data, as deep as it goes; what refers to itself does so in the copy. */
export function cloneData<T>(value: T): T {
  const copies = new Map<unknown, unknown>();
  const keep = <C>(from: unknown, copy: C): C => {
    copies.set(from, copy);
    return copy;
  };
  const clone = (from: unknown): unknown => {
    if (typeof from === 'function' || typeof from === 'symbol') throw new DOMException('This value cannot be copied.', 'DataCloneError');
    if (typeof from !== 'object' || from === null) return from;
    if (copies.has(from)) return copies.get(from);
    if (from instanceof Date) return keep(from, new Date(from));
    if (from instanceof RegExp) return keep(from, new RegExp(from.source, from.flags));
    if (from instanceof Blob) return from;
    if (from instanceof ArrayBuffer) return keep(from, from.slice(0));
    if (ArrayBuffer.isView(from)) {
      const bytes = new Uint8Array(from.buffer, from.byteOffset, from.byteLength).slice();
      if (from instanceof DataView) return keep(from, new DataView(bytes.buffer));
      const View = from.constructor as new (buffer: ArrayBufferLike) => ArrayBufferView;
      return keep(from, new View(bytes.buffer));
    }
    if (from instanceof Map) {
      const copy = keep(from, new Map<unknown, unknown>());
      for (const [key, item] of from) copy.set(clone(key), clone(item));
      return copy;
    }
    if (from instanceof Set) {
      const copy = keep(from, new Set<unknown>());
      for (const item of from) copy.add(clone(item));
      return copy;
    }
    const copy: Record<string, unknown> | unknown[] = keep(from, Array.isArray(from) ? new Array<unknown>(from.length) : {});
    for (const [key, item] of Object.entries(from)) Object.defineProperty(copy, key, { value: clone(item), writable: true, enumerable: true, configurable: true });
    return copy;
  };
  return clone(value) as T;
}

/** A signal that gives up after `ms`. */
export function timeoutSignal(ms: number): AbortSignal {
  const giveUp = new AbortController();
  setTimeout(() => giveUp.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return giveUp.signal;
}

/** Everything the editor's own page counts on. */
export function fillPageMethods(page: { Array: ArrayConstructor; AbortSignal: object }): void {
  fillArrayMethods(page.Array.prototype);
  if (!('structuredClone' in page)) Object.defineProperty(page, 'structuredClone', { value: cloneData, writable: true, configurable: true });
  if (!('timeout' in page.AbortSignal)) Object.defineProperty(page.AbortSignal, 'timeout', { value: timeoutSignal, writable: true, configurable: true });
}

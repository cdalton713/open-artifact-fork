/** Install the copy operations used by the editor and drawing workers in older web views. */
export function provideListCopies(target: object): string[] {
  const added: string[] = [];
  const provide = (key: string, method: (this: ArrayLike<unknown>, ...args: never[]) => unknown[]) => {
    if (typeof Reflect.get(target, key) === 'function') return;
    Object.defineProperty(target, key, { configurable: true, enumerable: false, writable: true, value: method });
    added.push(key);
  };
  provide('toSorted', function (compare?: (a: unknown, b: unknown) => number) {
    return Array.from(this).sort(compare);
  });
  provide('toReversed', function () {
    return Array.from(this).reverse();
  });
  provide('toSpliced', function (...args: [start: number, count: number, ...items: unknown[]]) {
    // Forward the exact argument count. Omitting count removes the rest of the list.
    const items = Array.from(this);
    items.splice(...args);
    return items;
  });
  provide('with', function (index: number, replacement: unknown) {
    const offset = Math.trunc(index) || 0;
    const position = offset < 0 ? this.length + offset : offset;
    if (position < 0 || position >= this.length) throw new RangeError('Invalid index: ' + index);
    const result = Array.from(this);
    result[position] = replacement;
    return result;
  });
  return added;
}

export function provideTimeout(signal: Partial<Pick<typeof AbortSignal, 'timeout'>>): void {
  if (typeof signal.timeout === 'function') return;
  signal.timeout = ms => {
    const cancel = new AbortController();
    setTimeout(() => {
      const error = new DOMException('signal timed out', 'TimeoutError');
      cancel.abort(error);
    }, ms);
    return cancel.signal;
  };
}

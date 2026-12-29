/** Some embedded browsers still lack change-by-copy methods. A component
 * can use them both in a saved file and when running in the editor. */
function addMethod(target: object, key: string, method: CallableFunction): void {
  if (typeof Reflect.get(target, key) !== 'function') {
    Object.defineProperty(target, key, { configurable: true, writable: true, value: method });
  }
}

export function prepareBrowser(): void {
  addMethod(Array.prototype, 'toReversed', function<T>(this: ArrayLike<T>) {
    return Array.from(this).reverse();
  });
  addMethod(Array.prototype, 'toSorted', function<T>(this: ArrayLike<T>, compare?: (a: T, b: T) => number) {
    const items = Array.from(this);
    return items.sort(compare);
  });
  addMethod(Array.prototype, 'toSpliced', function<T>(this: ArrayLike<T>, start?: number, remove?: number, ...items: T[]) {
    const copy = Array.from(this);
    if (arguments.length === 1) copy.splice(start ?? 0);
    if (arguments.length >= 2) copy.splice(start ?? 0, remove ?? 0, ...items);
    return copy;
  });
  addMethod(Array.prototype, 'with', function<T>(this: ArrayLike<T>, index: number, item: T) {
    const items = Array.from(this);
    const n = Math.trunc(index) || 0;
    const put = n < 0 ? items.length + n : n;
    if (put < 0 || put >= items.length) throw new RangeError('Array index out of bounds');
    items[put] = item;
    return items;
  });
  if (typeof AbortSignal === 'function') {
    addMethod(AbortSignal, 'timeout', (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
  }
}

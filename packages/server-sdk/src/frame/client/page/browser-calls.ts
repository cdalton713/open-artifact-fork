/** Puts something of this page's in the way of a browser function, so the page's own calls pass through it. */

export type BrowserCall = (...args: unknown[]) => unknown;

/**
 * Has every call of `owner[name]` (a method, or the reading of a property) go through `around`: it gets the browser's
 * own function, bound to what it was called on, that object and the arguments. A property the browser does not let go
 * stays as it is.
 */
export function goThrough(owner: object, name: string, around: (browser: BrowserCall, on: unknown, args: unknown[]) => unknown): void {
  const property = Object.getOwnPropertyDescriptor(owner, name);
  const kind = property?.get ? 'get' : 'value';
  const browser: unknown = property?.[kind];
  if (!property?.configurable || typeof browser !== 'function') return;
  const passing = new Proxy(browser, { apply: (_, on, args: unknown[]) => around((...given) => Reflect.apply(browser, on, given), on, args) });
  Object.defineProperty(owner, name, { ...property, [kind]: passing });
}

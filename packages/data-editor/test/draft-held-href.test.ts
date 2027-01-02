import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchDraftTwins } from '../src/page/parse.ts';

/** The address a held animation carries instead of the `href` it was written with. */
const heldHref = (href: string | null): string => '#oa-inactive-smil' + (href === null ? '' : `:${href}`);

class Fake {
  localName: string;
  values: Record<string, string>;
  childNodes: Fake[];
  constructor(localName: string, values: Record<string, string> = {}, childNodes: Fake[] = []) {
    this.localName = localName;
    this.values = values;
    this.childNodes = childNodes;
  }
  get attributes(): { name: string }[] {
    return Object.keys(this.values).map((name) => ({ name }));
  }
  getAttribute(name: string): string | null {
    return this.values[name] ?? null;
  }
  hasAttribute(name: string): boolean {
    return name in this.values;
  }
  matches(): boolean {
    return false;
  }
}

describe('edit mode on a page whose animations are held', () => {
  it('compares the page by the href it wrote', () => {
    const tree = (values: Record<string, string>): never => new Fake('div', {}, [new Fake('animate', values)]) as never;
    const twins = { storedOf: () => null, pair: () => undefined } as never;
    const before = Object.getOwnPropertyDescriptor(globalThis, 'Element');
    Object.assign(globalThis, { Element: Fake });
    try {
      assert.equal(matchDraftTwins(twins, tree({}), tree({ href: heldHref(null) })), true);
      assert.equal(matchDraftTwins(twins, tree({ href: '#dot' }), tree({ href: heldHref('#dot') })), true);
      assert.equal(matchDraftTwins(twins, tree({ href: '#dot' }), tree({ href: heldHref('#bar') })), false);
    } finally {
      if (before === undefined) Reflect.deleteProperty(globalThis, 'Element');
      else Object.defineProperty(globalThis, 'Element', before);
    }
  });
});

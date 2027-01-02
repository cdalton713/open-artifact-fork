import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectSourceChartTargets, INTERACTIVE_SELECTOR, SOURCE_STOP_ATTRIBUTE, updateSourceStops } from '../src/edit/source-stops.ts';
import { LINED_RULE_ATTRIBUTE } from '../src/edit/pieces.ts';

const OUTLINED = 'data-outlined';

class Fake {
  attributes = new Map<string, string>();
  children: Fake[] = [];
  parentElement: Fake | null = null;
  tag: string;
  height: number;
  constructor(tag: string, attributes: Record<string, string> = {}, height = 0) {
    this.tag = tag;
    this.height = height;
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
  }
  append(...children: Fake[]): this {
    for (const child of children) child.parentElement = this;
    this.children.push(...children);
    return this;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const one = part.trim();
      const attributes = [...one.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
      const tag = one.replace(/\[[^\]]*\]/g, '');
      if (tag !== '' && tag !== this.tag) return false;
      return attributes.every(([, name, value]) => this.attributes.has(name!) && (value === undefined || this.attributes.get(name!) === value));
    });
  }
  closest(selector: string): Fake | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  all(): Fake[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  querySelectorAll(selector: string): Fake[] {
    return this.all().filter((element) => element.matches(selector));
  }
  querySelector(selector: string): Fake | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  contains(other: Fake): boolean {
    return other === this || this.all().includes(other);
  }
  getBoundingClientRect(): { height: number } {
    return { height: this.height };
  }
}

const element = (fake: Fake): Element => fake as never;
const known = (id: string): boolean => id === 'sales';
const source = { 'data-source': 'sales' };

describe('drawn charts as keyboard stops', () => {
  it('finds the mark of a drawn chart outside tables', () => {
    const drawn = new Fake('figure', source).append(new Fake('svg', {}, 40));
    const small = new Fake('div', source).append(new Fake('svg', {}, 39));
    const unsourced = new Fake('svg', {}, 200);
    const inTable = new Fake('table').append(new Fake('canvas', source, 100));
    const inButton = new Fake('button').append(new Fake('svg', source, 100));
    const canvas = new Fake('canvas', source, 100);
    const root = new Fake('main').append(drawn, small, unsourced, inTable, inButton, canvas);
    assert.deepEqual(collectSourceChartTargets(element(root), known, INTERACTIVE_SELECTOR), [drawn, canvas].map(element));
  });

  it('keeps a chart a stop although a part of it takes focus', () => {
    const plain = new Fake('div', source).append(new Fake('button'));
    const chart = new Fake('figure', source).append(new Fake('button'), new Fake('svg', {}, 80));
    const root = new Fake('main').append(plain, chart);
    updateSourceStops(element(root), [element(plain), element(chart)], () => 'Sales', { charts: [element(chart)], outlined: OUTLINED });
    assert.equal(plain.hasAttribute(SOURCE_STOP_ATTRIBUTE), false);
    assert.equal(chart.getAttribute('tabindex'), '0');
    assert.equal(chart.getAttribute('aria-description'), 'Sales');
  });

  it('skips a child only under an underlined or outlined stop', () => {
    for (const [kind, skipped] of [
      [LINED_RULE_ATTRIBUTE, true],
      [OUTLINED, true],
      [null, false],
    ] as const) {
      const child = new Fake('span', source);
      const parent = new Fake('div', kind === null ? source : { ...source, [kind]: '' }).append(child);
      const root = new Fake('main').append(parent);
      updateSourceStops(element(root), [element(parent), element(child)], () => null, { charts: [], outlined: OUTLINED });
      assert.equal(parent.hasAttribute(SOURCE_STOP_ATTRIBUTE), true);
      assert.equal(child.hasAttribute(SOURCE_STOP_ATTRIBUTE), !skipped);
    }
  });
});

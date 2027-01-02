import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidElement, type ReactElement } from 'react';
import { StyledForm, styleOf, writeStyles } from '../src/form-style.ts';
import { parseTemplate } from '../src/template.ts';

/** Declarations that record what is written to them, the way React and the form write them. */
function declarations(initial: Record<string, string> = {}) {
  const set: Record<string, string> = { ...initial };
  const writes: string[] = [];
  const target = {
    setProperty(name: string, value: string) {
      writes.push(`${name}=${value}`);
      if (value === '') delete set[name];
      else set[name] = value;
    },
  };
  const style = new Proxy(target, {
    set(_, name, value) {
      const key = String(name);
      writes.push(`${key}=${value}`);
      if (value === '') delete set[key];
      else set[key] = String(value);
      return true;
    },
  }) as unknown as CSSStyleDeclaration;
  return { style, set, writes };
}

const host = { importComponent: () => null, globalComponent: () => null, head: null, stamp: false, streaming: false };

const draw = async (source: string) => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { renderTemplate } = await import('../src/render.ts');
  return renderToStaticMarkup(renderTemplate(parseTemplate(source), {}, host) as never);
};

describe('a form whose controls hide its style', () => {
  it('writes a style object as React does: px on numbers that take a unit, custom properties as written', () => {
    const { style, set } = declarations();
    writeStyles(style, { background: '#fff', padding: 12, opacity: 0.5, zIndex: 2, margin: 0, '--accent': 'blue', float: 'left', width: ' 50% ' }, null);
    assert.deepEqual(set, { background: '#fff', padding: '12px', opacity: '0.5', zIndex: '2', margin: '0', '--accent': 'blue', cssFloat: 'left', width: '50%' });
  });

  it('takes away what the next style drops and leaves alone what did not change', () => {
    const { style, set, writes } = declarations();
    writeStyles(style, { background: '#fff', color: 'red', '--accent': 'blue', float: 'left' }, null);
    writes.length = 0;
    writeStyles(style, { background: '#fff', color: 'blue', hidden: false }, { background: '#fff', color: 'red', '--accent': 'blue', float: 'left' });
    assert.deepEqual(set, { background: '#fff', color: 'blue' });
    assert.ok(!writes.some((write) => write.startsWith('background=')), 'an unchanged value is not written again');
    assert.ok(writes.includes('--accent='), 'a custom property goes through setProperty');
    assert.ok(writes.includes('cssFloat='), 'float goes through cssFloat');
  });

  it('clears the whole style when it goes', () => {
    const { style, set } = declarations();
    writeStyles(style, { background: '#fff', padding: 4 }, null);
    writeStyles(style, null, { background: '#fff', padding: 4 });
    assert.deepEqual(set, {});
  });

  it('reads any element but a form from its own style property', () => {
    const own = declarations().style;
    assert.equal(styleOf({ localName: 'div', namespaceURI: 'http://www.w3.org/1999/xhtml', style: own } as unknown as Element), own);
  });

  it('draws a form through StyledForm, and a form drawn as text keeps its style attribute', async () => {
    const { renderTemplate } = await import('../src/render.ts');
    const drawn = renderTemplate(parseTemplate('<form style="background: #fff; padding: 12px"><input type="radio" name="style"></form>'), {}, host);
    const find = (node: unknown): ReactElement | undefined => {
      if (Array.isArray(node)) return node.map(find).find(Boolean);
      if (!isValidElement(node)) return undefined;
      return node.type === StyledForm ? node : find((node.props as { children?: unknown }).children);
    };
    assert.ok(find(drawn), 'the form is not drawn by StyledForm');
    assert.equal(
      await draw('<form style="background: #fff; padding: 12px"><input type="radio" name="style"><input type="radio" name="style"></form>'),
      '<form style="background:#fff;padding:12px"><input type="radio" name="style"/><input type="radio" name="style"/></form>',
    );
  });

  it('keeps the attributes and children of a form drawn as text', async () => {
    const html = await draw('<form id="order" aria-label="Order" style="color: red"><label>Name <input name="who"></label><button type="submit">Go</button></form>');
    assert.equal(html, '<form id="order" aria-label="Order" style="color:red"><label>Name <input name="who"/></label><button type="submit">Go</button></form>');
    assert.equal(await draw('<form><p>a</p><p>b</p></form>'), '<form><p>a</p><p>b</p></form>');
  });
});

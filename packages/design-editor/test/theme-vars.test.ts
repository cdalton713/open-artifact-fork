import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readSystemLooks } from '../src/lib/theme/system.ts';
import { linkedSystems } from '../src/lib/theme/system-vars.ts';
import { analyzeBoard, boardSource } from '../src/lib/theme/source.ts';
import { collectUses } from '../src/lib/theme/analyze.ts';
import { isRead, readArtboard, themeState, writeChange } from '../src/lib/theme/apply.ts';
import { appendThemeComment, parseThemeComment, printThemeComment, withoutThemeComments } from '../src/lib/theme/memory.ts';
import { writeLike } from '../src/lib/theme/color.ts';
import { isPlainFamily } from '../src/lib/theme/names.ts';

const tokens = (values: Record<string, string>) => ({
  color: { themes: [{ id: 'light', name: 'Light' }], tokens: Object.entries(values).map(([name, value]) => ({ name, value })) },
  type: { families: { sans: '"Karla", system-ui, sans-serif' }, groups: [] },
});
const looks = readSystemLooks([
  { namespace: 'quay', title: 'Quay', text: JSON.stringify(tokens({ paper: '#fdfcfa', ink: '#1a1a1a', brand: '#123456', 'color.brand': '#654321', 'ink-muted': '#707070' })) },
  { namespace: 'pier', title: 'Pier', text: JSON.stringify(tokens({ paper: '#ffffff', ink: '#000000', brand: '#0a7d3c', 'ink-muted': '#666666' })) },
]);

const SUPPORT = '<script src="./support.js"></script>';
const LINK = '<link rel="stylesheet" href="ds/quay/tokens.css">';
const board = (template: string, head = SUPPORT + LINK) =>
  `<!doctype html>\n<html><head><meta charset="utf-8">${head}</head><body>\n<x-dc>\n${template}\n</x-dc>\n<script type="text/x-dc" data-dc-script data-props='{}'>\nclass Component extends DCLogic {}\n</script>\n</body></html>\n`;

const analysis = (source: string) => {
  const found = analyzeBoard(boardSource(source)!, looks);
  assert.ok(found);
  return found;
};
const uses = (source: string) => collectUses(analysis(source)).colors.map((use) => ({ value: use.value, prop: use.prop, ...(use.mark ? { mark: use.mark } : {}), ...(use.role ? { role: use.role } : {}) }));
const values = (source: string) => uses(source).map((use) => use.value);
const read = (source: string) => {
  const reading = readArtboard(source, looks);
  assert.ok(isRead(reading));
  return reading;
};

describe('reading colors through design-system variables', () => {
  it('takes a variable’s value from the linked system, over its fallback', () => {
    assert.deepEqual(values(board('<p style="color: var(--color.brand, #112233)">a</p>')), ['#654321']);
    assert.deepEqual(values(board('<p style="color: var(--color\\.brand)">a</p>')), ['#654321']);
    assert.deepEqual(values(board('<p style="color: var(--brand)">a</p>')), ['#123456']);
  });

  it('reads the fallback of a name nothing declares, three parentheses deep at most', () => {
    assert.deepEqual(values(board('<p style="color: var(--none, #112233)">a</p>')), ['#112233']);
    assert.deepEqual(values(board('<p style="color: var(--none, var(--other, rgb(1, 2, 3)))">a</p>')), ['#010203']);
    assert.deepEqual(values(board('<p style="color: var(--x)">a</p>')), []);
    assert.deepEqual(values(board('<p style="color: var(--none, rgb(calc(calc(calc(1))), 2, 3))">a</p>')), []);
  });

  it('follows a page variable to the system’s, and leaves a name the page declares twice alone', () => {
    assert.deepEqual(values(board('<style>:root { --accent: var(--brand); }</style><p style="color: var(--accent)">a</p>')), ['#123456']);
    assert.deepEqual(values(board('<style>:root { --brand: #000001; } .a { --brand: #000002; }</style><p style="color: var(--brand, #999999)">a</p>')), []);
  });

  it('does not read a value over 2000 characters', () => {
    assert.deepEqual(values(board(`<p style="color: #111111 /*${'-'.repeat(1995)}*/">a</p>`)), []);
  });

  it('counts a var() inside a function only where the function takes colors', () => {
    assert.deepEqual(values(board('<div style="background: linear-gradient(var(--brand), var(--paper))">a</div>')), ['#123456', '#fdfcfa', '#000000']);
    assert.deepEqual(values(board('<div style="box-shadow: 0 0 calc(var(--brand)) #111111">a</div>')), ['#111111', '#000000']);
  });

  it('trusts the system only while nothing else on the page can set its variables', () => {
    const through = (head: string, template = '') => values(board(`${template}<p style="color: var(--brand, #999999)">a</p>`, head)).filter((value) => value !== '#000000');
    assert.deepEqual(through(SUPPORT + LINK), ['#123456']);
    assert.deepEqual(through(SUPPORT + LINK + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Karla&amp;display=swap">'), ['#123456']);
    assert.deepEqual(through(SUPPORT + LINK, '<style>@import url("https://fonts.googleapis.com/css2?family=Karla");</style>'), ['#123456']);
    assert.deepEqual(through(SUPPORT + LINK + '<link rel="stylesheet" href="local.css">'), ['#999999']);
    assert.deepEqual(through(SUPPORT), ['#999999']);
    assert.deepEqual(through(SUPPORT + LINK + '<script src="other.js"></script>'), ['#999999']);
    assert.deepEqual(through(SUPPORT + LINK, '<script>el.style.setProperty(name, v)</script>'), ['#999999']);
    assert.deepEqual(through(SUPPORT + LINK, '<div style="--{{ name }}: red"></div>'), ['#999999']);
    assert.deepEqual(through(SUPPORT + LINK, '<svg><style>.a{}</style></svg>'), ['#999999']);
    assert.deepEqual(through(SUPPORT + LINK, '<dc-import name="Card"></dc-import>'), ['#999999']);
  });

  it('names the linked systems, or nothing when the page is not sealed', () => {
    assert.deepEqual(linkedSystems(board('', '<link rel="stylesheet" href="../ds/pier/tokens.css">' + LINK)), ['pier', 'quay']);
    assert.equal(linkedSystems(board('', LINK.replace('>', ' media="print">'))), undefined);
    assert.equal(linkedSystems(board('', LINK + SUPPORT + SUPPORT)), undefined);
    assert.equal(linkedSystems(board('', LINK.repeat(65))), undefined);
    assert.equal(linkedSystems(board('<p style="color: var(--a.b.c.d.e.f.g.h.i)">a</p>', LINK)), undefined);
    assert.equal(linkedSystems(board('<p style="color: r\\65 d">a</p>', LINK)), undefined);
  });

  it('shows the system’s colors as that look, with the roles the system gives them', () => {
    const source = board('<div style="background: var(--paper); color: var(--ink)"><a style="background: var(--brand); color: var(--paper)">Go</a><span style="background: var(--ink)">x</span></div>');
    const state = themeState([{ file: 'a', reading: read(source) }], looks);
    assert.equal(state.look, 'quay');
    const roles = Object.fromEntries(state.rows.map((row) => [row.value, row.role]));
    assert.equal(roles['#123456'], 'accent');
    assert.notEqual(roles['#1a1a1a'], undefined);
  });

  it('reads a font stack written with a system’s variable', () => {
    const reading = read(board('<p style="font-family: var(--font-sans); color: #111111">a</p>'));
    assert.equal(reading.style.text.find((each) => each.id === 'body')?.family?.name, 'Karla');
  });

  it('rewrites a reference when another look is picked, spacing what follows, and drops the old memory with the last reference', () => {
    const source = board('<div style="background: var(--paper); color: var(--ink)">a<div style="border: var(--brand)solid 1px">b</div></div>');
    const next = writeChange(source, { kind: 'look', look: 'pier' }, looks, false);
    assert.ok(next);
    assert.match(next, /background: #ffffff; color: #000000/);
    assert.match(next, /border: #0a7d3c solid 1px/);
    assert.doesNotMatch(next, /var\(--/);
    assert.equal(read(next).from?.key, 'pier');
  });

  it('marks a memory made while references remain, and ignores it once they are deleted', () => {
    const source = board('<div style="background: var(--paper); color: var(--ink); font-family: var(--font-sans)"><a style="color: var(--brand)">b</a></div>');
    const reading = read(source);
    const row = themeState([{ file: 'a', reading }], looks).rows.find((each) => each.value === '#123456')!;
    const next = writeChange(source, { kind: 'color', row: `${row.role} ${row.value}`, hex: '#aa0000' }, looks, false);
    assert.ok(next);
    assert.match(next, /<a style="color: #aa0000">/);
    assert.match(next, /background: var\(--paper\)/);
    assert.equal(read(next).style.memory?.[0]?.vars, true);
    const stripped = next.replace(/var\(--[\w-]+\)/g, '#222222');
    assert.equal(read(stripped).style.memory, undefined);
  });
});

describe('roles a system declares', () => {
  const slot = (template: string, value: string) => read(board(template)).style.colors.find((color) => color.value === value)?.role;

  it('keeps the system’s role for a color that can play it, and reads the rest from use', () => {
    assert.equal(slot('<div style="background: var(--paper)"><a style="background: var(--brand); color: var(--paper)">Go</a></div>', '#123456'), 'accent');
    assert.notEqual(slot('<div style="background: var(--paper)"><span style="background: var(--ink); color: #ffffff">x</span></div>', '#1a1a1a'), 'text');
  });

  it('remembers the variables on the first record alone', () => {
    const record = { look: 'quay', colors: {}, text: {}, vars: true };
    assert.deepEqual(parseThemeComment(printThemeComment([record, record])!)?.map((each) => each.vars === true), [true, false]);
  });
});

describe('tints', () => {
  const under = (background: string) => collectUses(analysis(board(`<div style="background: ${background}"><p style="color: #111111">a</p></div>`))).colors.find((use) => use.prop === 'text')?.on;

  it('takes a mix’s ground from its major side', () => {
    assert.equal(under('color-mix(in srgb, #ff0000 10%, #fefefe)'), '#fefefe');
    assert.equal(under('color-mix(in srgb, transparent 40%, #ff0000)'), '#ff0000');
    assert.equal(under('color-mix(in srgb, transparent 50%, #ff0000)'), '#ffffff');
  });

  it('takes the half closer to what is behind from an even mix', () => {
    assert.equal(under('color-mix(in srgb, #000000, #eeeeee)'), '#eeeeee');
    assert.equal(under('color-mix(in srgb, #eeeeee, #000000)'), '#eeeeee');
  });

  it('gives text the first color that is not a tint, and marks the other as a fill', () => {
    const source = board('<p style="color: color-mix(in srgb, #111111 80%, #ee0000)">a</p>');
    assert.deepEqual(uses(source).map((use) => [use.value, use.prop]).sort(), [
      ['#111111', 'text'],
      ['#ee0000', 'fill'],
    ]);
    const marked = board('<p data-slots="color.1:accent" style="color: color-mix(in srgb, #111111 80%, #ee0000)">a</p>');
    assert.equal(uses(marked).find((use) => use.value === '#ee0000')?.mark, 'accent');
    assert.deepEqual(uses(board('<p style="color: #111111">a</p>')), [{ value: '#111111', prop: 'text' }]);
  });

  it('marks the second color of a color declaration when its value alone would not find the slot', () => {
    const source = board('<div style="background: #eeeeee"><p style="color: color-mix(in srgb, #111111 80%, #ee0000)">a</p><a style="color: #ee0000">b</a></div>');
    const row = themeState([{ file: 'a', reading: read(source) }], looks).rows.find((each) => each.value === '#ee0000')!;
    const next = writeChange(source, { kind: 'color', row: `${row.role} ${row.value}`, hex: '#eeeeee' }, looks, false);
    assert.match(next!, /data-slots="[^"]*color\.1:/);
  });

  it('keeps text off a faded color taken from another', () => {
    const source = board('<p style="color: rgb(from #ff0000 r g b / 30%)">a</p>');
    assert.deepEqual(uses(source).map((use) => use.value), ['#ff0000']);
    assert.deepEqual(values(board('<p style="color: rgb(from #ff0000 0 0 255)">a</p>')), []);
  });
});

describe('files that leave the editor', () => {
  const record = { look: 'quay', colors: {}, text: {} };

  it('lose the theme comments in the template and keep every other comment', () => {
    const comment = printThemeComment([record])!;
    assert.ok(parseThemeComment(comment)?.length);
    const template = '<x-dc>\n<div><!-- keep --></div>';
    const source = `${template}\n${comment}\n${comment}\n<!--dc-theme not records -->\n</x-dc>\n<script>const s = '${comment}';</script>`;
    assert.equal(withoutThemeComments(source), `${template}\n<!--dc-theme not records -->\n</x-dc>\n<script>const s = '${comment}';</script>`);
    assert.equal(withoutThemeComments(`${appendThemeComment(template, [record])}</x-dc>`), `${template}</x-dc>`);
    assert.equal(withoutThemeComments(comment), comment);
  });
});

describe('small reading rules', () => {
  it('leaves comments in a value unread', () => {
    assert.deepEqual(values(board('<p style="color: #ff0000 /* was #0000ff */">a</p>')), ['#ff0000']);
    assert.deepEqual(values(board('<p style="color: #ff0000 /* was blue">a</p>')), ['#ff0000']);
  });

  it('sees a ring whose color is a variable with a fallback', () => {
    const found = analysis(board('<div style="box-shadow: 0 0 0 2px var(--gray-200, #dddddd)">a</div>'));
    assert.deepEqual([...found.tokensOf.values()].flat().map((each) => each.ring), [true]);
    // The comma inside var() does not end the layer: the ring is the first of the two.
    const two = analysis(board('<div style="box-shadow: 0 0 0 var(--w,2px) #ff0000, 0 4px 8px #0000ff">a</div>'));
    assert.deepEqual([...two.tokensOf.values()].flat().map((each) => each.ring), [true, false]);
  });

  it('rewrites rgb() in place only when all three channels are whole numbers', () => {
    assert.equal(writeLike('rgb(10, 20, 30)', '#010203'), 'rgb(1, 2, 3)');
    assert.equal(writeLike('rgb(10, 20, 30.5)', '#010203'), '#010203');
    assert.equal(writeLike('rgb(10, 20, 30%)', '#010203'), '#010203');
  });

  it('keeps a remembered text size from 2 to 1000', () => {
    const sizes = (fontSize: number) => {
      const body = { fontSize, fontWeight: 400, italic: false, lineHeight: 1.5, letterSpacing: 0 };
      return parseThemeComment(printThemeComment([{ look: 'quay', colors: {}, text: { body } }])!)?.[0]?.text.body?.fontSize;
    };
    assert.deepEqual([6, 400.5, 1001].map(sizes), [6, 400.5, undefined]);
  });

  it('takes accented letters in a family name, up to 40 characters', () => {
    assert.equal(isPlainFamily('Éclair Sans'), true);
    assert.equal(isPlainFamily('A'.repeat(41)), false);
    assert.equal(isPlainFamily('"Quoted", serif'), false);
  });
});

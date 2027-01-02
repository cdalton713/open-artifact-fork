import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allRuns,
  clearUnderline,
  compileSlide,
  createSourceDeck,
  isUnderlined,
  linkPhrases,
  nodeHasMark,
  patchSourceSlide,
  readSourceSlide,
  serializeSlide,
  tableMarkActive,
  toggleMark,
  toggleNodeMark,
  toggleTableMark,
  withContentOf,
  withUnderline,
  type Run,
  type Slide,
  type TableNode,
  type TextNode,
} from '../src/index.ts';

const HREF = 'https://a.b';
const section = (body: string): string => `<section id="a">\n  ${body}\n</section>\n`;
const inline = (body: string) => compileSlide(section(body), { id: 'a', lints: false });
const words = (diagnostics: readonly { message: string }[]): string[] => diagnostics.map((d) => d.message);
const text = (slide: Slide): TextNode => slide.children[0] as TextNode;
const underlineToggled = (slide: Slide): Slide => ({ ...slide, children: [toggleNodeMark(slide.children[0]!, 'u')] });

describe('the line under a link', () => {
  it('is drawn unless the link is plain', () => {
    assert.equal(isUnderlined({ href: HREF }), true);
    assert.equal(isUnderlined({ href: HREF, plainLink: true }), false);
    assert.equal(isUnderlined({ u: true }), true);
    assert.equal(isUnderlined({ b: true }), false);
    assert.equal(isUnderlined(undefined), false);
  });

  it('goes off by marking the link and comes back by unmarking it', () => {
    const off = withUnderline({ href: HREF, u: true }, false);
    assert.deepEqual(off, { href: HREF, plainLink: true });
    assert.deepEqual(withUnderline(off, true), { href: HREF });
    assert.deepEqual(withUnderline({ u: true }, false), {});
    assert.deepEqual(withUnderline({ b: true }, true), { b: true, u: true });
  });

  it('is part of whether text, ranges and cells are underlined', () => {
    const runs = [{ text: 'see ', marks: { u: true as const } }, { text: 'this', marks: { href: HREF } }];
    const node: TextNode = { kind: 'text', tag: 'p', style: {}, runs };
    assert.equal(nodeHasMark(node, 'u'), true);
    assert.deepEqual(allRuns(toggleNodeMark(node, 'u')), [{ text: 'see ' }, { text: 'this', marks: { href: HREF, plainLink: true } }]);
    assert.deepEqual(toggleMark(runs, 2, 6, 'u'), [
      { text: 'se', marks: { u: true } },
      { text: 'e ' },
      { text: 'th', marks: { href: HREF, plainLink: true } },
      { text: 'is', marks: { href: HREF } },
    ]);
    const table = inline(`<table><tr><td><a href="${HREF}">x</a></td></tr></table>`).slide.children[0] as TableNode;
    assert.equal(tableMarkActive(table, null, 'u'), true);
    const off = toggleTableMark(table, null, 'u');
    assert.deepEqual(off.rows[0]!.cells[0]!.runs, [{ text: 'x', marks: { href: HREF, plainLink: true } }]);
    assert.equal(tableMarkActive(off, null, 'u'), false);
  });

  it('moves to the runs when only some of a link has it', () => {
    const [phrase] = linkPhrases([{ text: 'a', marks: { href: HREF, plainLink: true } }, { text: 'b', marks: { href: HREF } }]);
    assert.equal(phrase!.plain, true);
    assert.deepEqual(phrase!.runs.map((run) => run.marks?.u), [undefined, true]);
  });
});

describe('a plain link in a slide file', () => {
  it('reads and writes back the same, without a message', () => {
    const body = `<p><a href="${HREF}" style="text-decoration:none">x</a></p>`;
    const read = inline(body);
    assert.deepEqual(words(read.diagnostics), []);
    assert.deepEqual(text(read.slide).runs, [{ text: 'x', marks: { href: HREF, plainLink: true } }]);
    const written = serializeSlide(read.slide);
    assert.ok(written.includes(body), written);
    assert.equal(serializeSlide(compileSlide(written, { id: 'a', lints: false }).slide), written);
    assert.equal(text(inline(body.replace('text-decoration:', 'text-decoration-line:')).slide).runs[0]!.marks!.plainLink, true);
  });

  it('writes the line on the words of a link that is partly underlined', () => {
    const body = `<p><a href="${HREF}" style="text-decoration:none">x <u>y</u></a></p>`;
    const read = inline(body);
    assert.deepEqual(text(read.slide).runs.map((run) => isUnderlined(run.marks)), [false, true]);
    assert.ok(serializeSlide(read.slide).includes(body));
  });

  it('keeps an underlined link, and still reports other styles', () => {
    const read = inline(`<p><a href="${HREF}" style="text-decoration:underline">x</a></p>`);
    assert.deepEqual(words(read.diagnostics), []);
    assert.deepEqual(text(read.slide).runs[0]!.marks, { href: HREF });
    const styled = inline(`<p><a href="${HREF}" style="color:red;text-decoration:none">x</a></p>`);
    assert.equal(text(styled.slide).runs[0]!.marks!.plainLink, true);
    assert.match(words(styled.diagnostics).join(), /<a style> — only <span> takes a style/);
  });

  it('drops the mark with the address', () => {
    const read = inline('<p><a href="javascript:1" style="text-decoration:none">x</a></p>');
    assert.deepEqual(text(read.slide).runs, [{ text: 'x' }]);
  });
});

describe('a plain link in a deck with a stylesheet', () => {
  const options = { id: 'a', index: 0 };
  const read = (css: string, body: string) => {
    const deck = createSourceDeck(css);
    const source = section(body);
    return { deck, source, slide: readSourceSlide(source, deck, options).slide, diagnostics: readSourceSlide(source, deck, options).diagnostics };
  };

  it('is read from the tag and from the sheet', () => {
    for (const [css, body] of [
      ['', `<p><a href="${HREF}" style="text-decoration:none">x</a></p>`],
      ['a{text-decoration:none}', `<p><a href="${HREF}">x</a></p>`],
      ['.quiet{text-decoration-line:none}', `<p><a class="quiet" href="${HREF}">x</a></p>`],
    ] as const) {
      const { slide, diagnostics } = read(css, body);
      assert.deepEqual(words(diagnostics), []);
      assert.deepEqual(text(slide).runs, [{ text: 'x', marks: { href: HREF, plainLink: true } }]);
    }
    assert.deepEqual(text(read('a{text-decoration:underline}', `<p><a href="${HREF}">x</a></p>`).slide).runs[0]!.marks, { href: HREF });
  });

  it('is switched off in the file, and on over a sheet that takes the line off', () => {
    const lined = read('', `<p><a href="${HREF}">x</a></p>`);
    assert.equal(
      patchSourceSlide(lined.source, lined.slide, underlineToggled(lined.slide), lined.deck, options),
      section(`<p><a href="${HREF}" style="text-decoration:none">x</a></p>`),
    );
    const plain = read('a{text-decoration:none}', `<p><a href="${HREF}">x</a></p>`);
    assert.equal(
      patchSourceSlide(plain.source, plain.slide, underlineToggled(plain.slide), plain.deck, options),
      section(`<p><a href="${HREF}" style="text-decoration:underline">x</a></p>`),
    );
    const styled = read('', `<p><a href="${HREF}" style="text-decoration:none">x</a></p>`);
    assert.equal(patchSourceSlide(styled.source, styled.slide, underlineToggled(styled.slide), styled.deck, options), section(`<p><a href="${HREF}">x</a></p>`));
  });
});

describe('the underline of a whole text', () => {
  it('counts the one its style draws, and clearing takes every line away', () => {
    const { slide } = inline(`<p style="text-decoration:underline">Read <a href="${HREF}">this</a> <u>now</u></p>`);
    assert.equal(nodeHasMark(slide.children[0]!, 'u'), true);
    const cleared = clearUnderline(slide.children[0]!) as TextNode;
    assert.equal(cleared.style['text-decoration'], undefined);
    assert.deepEqual(cleared.runs, [{ text: 'Read ' }, { text: 'this', marks: { href: HREF, plainLink: true } }, { text: ' now' }]);
  });
});

describe('words put in the place of others', () => {
  it('take the style the old words share, and keep their own links, formulas and raised text', () => {
    const paragraph = (runs: Run[]): TextNode => ({ kind: 'text', tag: 'p', style: {}, runs });
    const old = [{ text: 'Old ', marks: { b: true as const, color: '#c02730' } }, { text: 'words', marks: { b: true as const, i: true as const, color: '#c02730', href: 'https://c.d' } }];
    const incoming = [
      { text: 'see ', marks: { color: '#123456' } },
      { text: 'this', marks: { href: HREF, plainLink: true as const } },
      { text: '2', marks: { sup: true as const } },
    ];
    const shared = { b: true as const, color: '#c02730' };
    assert.deepEqual(withContentOf(paragraph(old), paragraph(incoming)), paragraph([
      { text: 'see ', marks: shared },
      { text: 'this', marks: { ...shared, href: HREF, plainLink: true } },
      { text: '2', marks: { ...shared, sup: true } },
    ]));
    assert.deepEqual(withContentOf(paragraph([{ text: 'x', marks: { href: 'https://c.d', plainLink: true } }]), paragraph([{ text: 'y' }])), paragraph([{ text: 'y' }]));
  });
});

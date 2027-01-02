import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LAYOUT_IDS,
  LIMITS,
  compileSlide,
  heldReason,
  layoutHtml,
  makeLayout,
  serializeSlide,
  type TextNode,
} from '../src/index.ts';

/** serialize → compile → serialize must be a fixed point. */
function assertStable(source: string, id: string): string {
  const first = compileSlide(source, { id, lints: false });
  const out = serializeSlide(first.slide);
  const second = compileSlide(out, { id, lints: false });
  assert.deepEqual(second.diagnostics.filter((d) => d.level === 'error'), [], out);
  assert.equal(serializeSlide(second.slide), out);
  return out;
}

describe('compileSlide', () => {
  it('reads a simple slide', () => {
    const result = compileSlide('<section id="s1" style="background:#fff"><h1>Hello <b>world</b></h1><p>Body</p></section>', { id: 's1' });
    assert.equal(result.held, false);
    assert.equal(result.slide.id, 's1');
    assert.equal(result.slide.children.length, 2);
    const h1 = result.slide.children[0] as TextNode;
    assert.equal(h1.kind, 'text');
    assert.equal(h1.tag, 'h1');
    assert.deepEqual(h1.runs, [{ text: 'Hello ' }, { text: 'world', marks: { b: true } }]);
  });

  it('holds a slide whose id differs from its file name', () => {
    const result = compileSlide('<section id="other"><p>x</p></section>', { id: 's1' });
    assert.equal(result.held, true);
    assert.ok(heldReason(result.diagnostics));
  });

  it('holds a file with two sections', () => {
    const result = compileSlide('<section id="a"></section><section id="b"></section>', { id: 'a' });
    assert.equal(result.held, true);
  });

  it('reads speaker notes and data-section', () => {
    const result = compileSlide('<section id="s1" data-section="Intro"><p>x</p><aside>Say hi</aside></section>', { id: 's1' });
    assert.equal(result.slide.notes, 'Say hi');
    assert.equal(result.slide.section, 'Intro');
  });

  it('collects blob assets', () => {
    const blob = `/_blob/${'a'.repeat(32)}`;
    const result = compileSlide(`<section id="s1"><img src="${blob}" alt="A"></section>`, { id: 's1' });
    assert.deepEqual(result.assets, [blob]);
  });

  it('expands the font shorthand into longhands', () => {
    const result = compileSlide('<section id="s1"><h1 style="font:italic bold 72px/1.1 Georgia, serif">Title</h1></section>', { id: 's1' });
    const h1 = result.slide.children[0] as TextNode;
    assert.equal(h1.style['font-style'], 'italic');
    assert.equal(h1.style['font-weight'], '700');
    assert.equal(h1.style['font-size'], '72px');
    assert.equal(h1.style['line-height'], '1.1');
    assert.match(h1.style['font-family'] ?? '', /Georgia/);
  });

  it('counts table cells', () => {
    const result = compileSlide('<section id="s1"><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table></section>', { id: 's1' });
    assert.equal(result.cells, 4);
  });
});

describe('serializeSlide', () => {
  it('round-trips every layout', () => {
    for (const layout of LAYOUT_IDS) {
      const out = assertStable(layoutHtml(layout, `s-${layout}`), `s-${layout}`);
      assert.equal(serializeSlide(makeLayout(layout, `s-${layout}`)), out);
    }
  });

  it('round-trips pinned elements, builds and shapes', () => {
    assertStable(
      [
        '<section id="s2" data-transition="fade" style="background:#101010;color:#fafafa">',
        '<h2>Title</h2>',
        '<div style="position:absolute;left:100px;top:200px;width:400px;height:300px;background:#ff0000" data-build-in="fade 1"></div>',
        '<x-shape kind="ellipse" style="position:absolute;left:600px;top:200px;width:200px;height:200px;background:#00ff00"></x-shape>',
        '<x-connector x1="100" y1="100" x2="500" y2="100" head="none" head-end="filled"></x-connector>',
        '<aside>Notes line one\nline two</aside>',
        '</section>',
      ].join('\n'),
      's2',
    );
  });

  it('keeps the element whose click plays a build, its id as written', () => {
    const pin = 'position:absolute;left:0;top:0;width:100px;height:100px;background:#ff0000';
    const html = `<section id="t"><div id="Map-1" style="${pin}"></div><div style="${pin}" data-build-in="FADE 2 auto on:Map-1" data-build-out="rise ON:Map-1"></div><div style="${pin}" data-timing="effect:fade;step:3;on:Map-1"></div></section>`;
    const [, built, timed] = compileSlide(html, { id: 't' }).slide.children;
    assert.deepEqual(built!.buildIn, { effect: 'fade', order: 2, auto: true, trigger: 'Map-1' });
    assert.deepEqual(built!.buildOut, { effect: 'rise', trigger: 'Map-1' });
    assert.deepEqual(timed!.timing, { effect: 'fade', step: 3, trigger: 'Map-1' });
    const out = assertStable(html, 't');
    assert.match(out, /data-build-in="fade 2 auto on:Map-1"/);
    assert.match(out, /data-timing="effect:fade;step:3;on:Map-1"/);
    const bad = compileSlide(`<section id="t"><div style="${pin}" data-build-in="fade on:a.b"></div></section>`, { id: 't' });
    assert.deepEqual(bad.slide.children[0]!.buildIn, { effect: 'fade' });
    assert.ok(bad.diagnostics.some((d) => /"on:a\.b" is not an order/.test(d.message)));
  });

  it('keeps double and edge spaces', () => {
    const out = assertStable('<section id="s3"><p>&nbsp;a&nbsp; b&nbsp;</p></section>', 's3');
    const again = compileSlide(out, { id: 's3' }).slide.children[0] as TextNode;
    // Non-breaking spaces survive as U+00A0 so the browser keeps them.
    assert.equal(again.runs[0]!.text.replace(/\u00a0/g, ' '), ' a  b ');
  });
});

describe('flex direction', () => {
  it('reads display:flex alone as a row and a bare box as a column', () => {
    const result = compileSlide(
      '<section id="d"><div style="display:flex;gap:24px"><p>A</p><p>B</p></div><div style="gap:8px"><p>C</p></div></section>',
      { lints: false },
    );
    assert.ok(result.slide);
    const [row, stack] = result.slide.children;
    assert.equal(row!.style['flex-direction'], 'row');
    assert.equal(stack!.style['flex-direction'], undefined);
  });
});

describe('the space between list items', () => {
  it('reads and writes the gap of a list laid out as a column', () => {
    const list = '<ul style="display:flex;flex-direction:column;gap:20px"><li>a</li><li>b</li></ul>';
    const { slide, diagnostics } = compileSlide(`<section id="s1">${list}</section>`, { id: 's1' });
    assert.deepEqual(diagnostics, []);
    assert.equal(slide.children[0]!.style.gap, '20px');
    assert.match(assertStable(`<section id="s1">${list}</section>`, 's1'), /flex-direction:column;gap:20px/);
  });
});

describe('svg markup', () => {
  function drawing(inner: string) {
    const result = compileSlide(`<section id="s1">${inner}</section>`, { id: 's1', lints: false });
    const node = result.slide.children.find((child) => child.kind === 'svg');
    assert.equal(node?.kind, 'svg');
    return { result, markup: node && node.kind === 'svg' ? node.markup : '' };
  }

  it('drops the drawing when the svg is not safe to keep', () => {
    for (const inner of [
      '<svg><script>alert(1)</script></svg>',
      '<svg><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"></div></foreignObject></svg>',
      '<svg><rect width="1" height="1" onerror="alert(1)"/></svg>',
      '<svg><use href="https://evil.example/a.svg"/></svg>',
      '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><animate attributeName="onclick" to="alert(1)" dur="1s"/></svg>',
      '<svg><animate attributeName="x" from="javascript:alert(1)" to="1" dur="1s"/></svg>',
      // What the browser reads differently from the element tree.
      '<svg><style><img src="x" onerror="alert(1)"></style></svg>',
      '<svg><p>breaks out of the svg</p></svg>',
      '<svg><!--><img src=x onerror=alert(1)>--></svg>',
      '<svg><a href="#a"><set attributeName="xlink:href" to="java&#9;script:alert(1)"/></a></svg>',
      '<svg><a href="#a"><set attributeName="href" to="&#106avascript:alert(1)"/></a></svg>',
      '<svg><a href="javascript&colon;alert(1)"><rect width="1" height="1"/></a></svg>',
      '<svg><rect/onclick="alert(1)" width="1" height="1"/></svg>',
      '<svg><image xlink:href="https://evil.example/x.png"/></svg>',
      '<svg><style>rect{fill:\\75 rl(https://evil.example/a)}</style></svg>',
    ]) {
      const { result, markup } = drawing(inner);
      assert.equal(result.held, true, inner);
      assert.equal(markup, '', inner);
    }
  });

  it('keeps a drawing that only uses local references and a transform animation', () => {
    const safe = drawing('<svg viewBox="0 0 10 10"><rect id="r" width="10" height="10"/><use href="#r"/></svg>');
    assert.equal(safe.result.held, false);
    assert.match(safe.markup, /<rect\b/);
    assert.match(safe.markup, /href="#r"/);
    assert.match(safe.markup, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);

    const motion = drawing('<svg><rect width="10" height="10"/><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="3s"/></svg>');
    assert.equal(motion.result.held, false);
    assert.match(motion.markup, /<animateTransform\b/);
    assert.match(motion.markup, /attributeName="transform"/);
  });

  it('keeps the entities a drawing may use and a gradient by url(#id)', () => {
    const { result, markup } = drawing('<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect fill="url(#g)" width="10" height="10"/><title>A &amp; B&#160;&#8212;&mdash;&nbsp;</title></svg>');
    assert.equal(result.held, false);
    assert.match(markup, /url\(#g\)/);
  });

  it('still keeps a drawing that is only over the size limit', () => {
    const pad = 'a'.repeat(LIMITS.svgBytes);
    const { result, markup } = drawing(`<svg><rect id="${pad}" width="1" height="1"/></svg>`);
    assert.equal(result.held, true);
    assert.match(markup, /<rect\b/);
    assert.ok(markup.length > 1024);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applySplices, parseTemplate, type TemplateModel } from '@openartifactsai/dc';
import { holdsWords, planReplacement, replacedImage, replaceRoots, type Drawn, type ReplaceRequest } from '../src/lib/paste-replace.ts';

const tid = (model: TemplateModel, tag: string, nth = 0): number => model.tidOf.get(model.elements.filter((element) => element.tag === tag)[nth]!)!;

/** The template after replacing the elements named by `tags` (`tag` or `tag:nth`), or `null` when refused. */
function replaced(source: string, tags: string[], markup: string, more: Partial<ReplaceRequest> = {}): string | null {
  const model = parseTemplate(source);
  const tids = tags.map((name) => tid(model, name.split(':')[0]!, Number(name.split(':')[1] ?? 0)));
  const plan = planReplacement({ model, tids, markup, ...more });
  return plan && applySplices(model.text, plan.map(({ element, html }) => ({ start: element.start, end: element.end, text: html })));
}

const drawn = (width: number, height: number, computed: Record<string, string> = {}, natural?: Drawn['natural']): (() => Drawn) => () => ({ width, height, natural, computed: { display: 'block', position: 'static', ...computed } });
const para = (words: string) => `<p style="margin: 0">${words}</p>`;

describe('whether a selection holds words', () => {
  it('sees text in the element or below it, not in pictures, drawings or tables', () => {
    const model = parseTemplate('<div><section><h2>Title</h2></section><img src="a.png"><svg><text>x</text></svg><table><tbody><tr><td>n</td></tr></tbody></table></div>');
    assert.equal(holdsWords(model, [tid(model, 'section')]), true);
    assert.equal(holdsWords(model, [tid(model, 'img')]), false);
    assert.equal(holdsWords(model, [tid(model, 'svg')]), false);
    assert.equal(holdsWords(model, [tid(model, 'table')]), false);
  });

  it('says no for elements a loop repeats', () => {
    const model = parseTemplate('<div><sc-for items="{{ rows }}" as="row"><p>Row</p></sc-for></div>');
    assert.equal(holdsWords(model, [tid(model, 'p')]), false);
  });
});

describe('the elements a replacement acts on', () => {
  it('keeps the outermost ones and takes a drawing as a whole', () => {
    const model = parseTemplate('<div><section><p>a</p></section><svg><g><path d="M0 0"></path></g></svg></div>');
    const roots = replaceRoots(model, [tid(model, 'section'), tid(model, 'p'), tid(model, 'path')]);
    assert.deepEqual(roots.map((element) => element.tag), ['section', 'svg']);
  });
});

describe('words replacing words', () => {
  it('keeps the target’s tag, attributes and formatting', () => {
    assert.equal(
      replaced('<div><h2 class="t"><b><i>Old</i></b></h2></div>', ['h2'], para('<b>New</b>')),
      '<div><h2 class="t"><b><i>New</i></b></h2></div>',
    );
  });

  it('joins paragraphs with line breaks', () => {
    assert.equal(replaced('<div><p>Old</p></div>', ['p'], `${para('One')}\n${para('Two')}`), '<div><p>One<br>Two</p></div>');
  });

  it('keeps only the address of a pasted link', () => {
    assert.equal(
      replaced('<div><p>Old</p></div>', ['p'], para('<a href="https://example.com" class="x" rel="next" style="color: red">here</a>')),
      '<div><p><a href="https://example.com" rel="next" style="color: inherit">here</a></p></div>',
    );
  });

  it('gives a link the pasted address instead of nesting links', () => {
    assert.equal(
      replaced('<div><a href="/a" class="k">Old</a></div>', ['a'], para('<a href="/b">New</a>')),
      '<div><a href="/b" class="k">New</a></div>',
    );
  });

  it('keeps a button’s icon and the space around its label', () => {
    assert.equal(
      replaced('<div><button><svg><path d="M0 0"></path></svg> Buy </button></div>', ['button'], para('Order')),
      '<div><button><svg><path d="M0 0"></path></svg> Order </button></div>',
    );
  });

  it('fills the one place in each selected card', () => {
    assert.equal(
      replaced('<div><section><h3>A</h3><img src="a.png"></section><section><h3>B</h3><img src="b.png"></section></div>', ['section', 'section:1'], para('Same')),
      '<div><section><h3>Same</h3><img src="a.png"></section><section><h3>Same</h3><img src="b.png"></section></div>',
    );
  });

  it('fills an empty cell', () => {
    assert.equal(
      replaced('<table><tbody><tr><td></td></tr></tbody></table>', ['td'], para('42')),
      '<table><tbody><tr><td>42</td></tr></tbody></table>',
    );
  });
});

describe('refusals', () => {
  const two = '<div><h3>A</h3><sc-for items="{{ r }}" as="r"><h3>B</h3></sc-for></div>';

  it('changes nothing when one of several targets is repeated by code', () => {
    assert.equal(replaced(two, ['h3', 'h3:1'], para('x')), null);
  });

  it('refuses locked elements and elements with something locked inside', () => {
    assert.equal(replaced('<div><p data-locked="true">a</p></div>', ['p'], para('x')), null);
    assert.equal(replaced('<div><section><p data-locked="true">a</p></section></div>', ['section'], para('x')), null);
  });

  it('refuses text bound to a value', () => {
    assert.equal(replaced('<div><p>{{ name }}</p></div>', ['p'], para('x')), null);
  });

  it('refuses a picture inside <picture> or with a bound address', () => {
    assert.equal(replaced('<div><picture><img src="a.png"></picture></div>', ['img'], '<img src="b.png">'), null);
    assert.equal(replaced('<div><img src="{{ photo }}"></div>', ['img'], '<img src="b.png">'), null);
  });

  it('refuses a paste with nothing to place', () => {
    assert.equal(replaced('<div><p>a</p></div>', ['p'], '<style>p{}</style>'), null);
    assert.equal(replaced('<div><img src="a.png"></div>', ['img'], '<img src="">'), null);
  });

  it('refuses a piece that would not stay where it is put', () => {
    assert.equal(replaced('<div><ul><li><img src="a.png"></li></ul></div>', ['li'], '<div style="background: red">x</div>'), null);
    assert.equal(replaced('<div><p><img src="a.png"></p></div>', ['img'], '<div style="background: red">x</div>'), null);
  });
});

describe('a picture replacing a picture', () => {
  it('pins the shown width of an unsized picture and lets the height follow', () => {
    assert.equal(
      replaced('<div><img src="a.png" srcset="a2.png 2x" alt="Pasted image"></div>', ['img'], '<img src="b.png">', { drawn: drawn(200, 100, {}, { width: 400, height: 200 }) }),
      '<div><img src="b.png" style="width: 200px; aspect-ratio: 400 / 200; object-fit: contain"></div>',
    );
  });

  it('keeps a written size, fitting the new picture into it', () => {
    assert.equal(
      replaced('<div><img src="a.png" alt="A cat" style="width: 40px; height: 40px"></div>', ['img'], '<img src="b.png" alt="A dog">', { drawn: drawn(40, 40, {}, { width: 80, height: 60 }) }),
      '<div><img src="b.png" alt="A dog" style="width: 40px; height: 40px; object-fit: contain"></div>',
    );
  });

  it('keeps a height written on the tag, and covers a framed picture', () => {
    assert.equal(
      replaced('<div><img src="a.png" width="120" height="90"></div>', ['img'], '<img src="b.png">', { drawn: drawn(120, 90, { 'box-shadow': '0 0 2px black' }, { width: 120, height: 90 }) }),
      '<div><img src="b.png" width="120" height="90" style="object-fit: cover"></div>',
    );
  });

  it('drops a crop made for the old picture', () => {
    assert.equal(
      replaced('<div><img src="a.png" style="width: 40px; object-view-box: inset(10% 0 0 0); object-position: left"></div>', ['img'], '<img src="b.png">'),
      '<div><img src="b.png" style="width: 40px"></div>',
    );
  });

  it('goes into the one picture a selected card holds', () => {
    assert.equal(
      replaced('<div><figure><img src="a.png" style="width: 10px"></figure></div>', ['figure'], '<img src="b.png">'),
      '<div><figure><img src="b.png" style="width: 10px"></figure></div>',
    );
  });
});

describe('an element taking another’s place', () => {
  const card = (markup: string, more: Partial<ReplaceRequest>) => replaced(markup, ['aside'], '<div style="background: red; color: white">x</div>', more);

  it('takes the position of an element out of the flow and keeps its own look', () => {
    assert.equal(
      card('<div><aside id="promo" style="position: absolute; left: 10px; top: 20px; z-index: 2; color: blue">a<b></b></aside></div>', { drawn: drawn(200, 80, { position: 'absolute' }) }),
      '<div><div style="background: red; color: white; position: absolute; left: 10px; top: 20px; z-index: 2; width: 200px" id="promo">x</div></div>',
    );
  });

  it('gives a replaced tag the width of a stated one and drops no height of a plain box', () => {
    assert.equal(
      replaced('<div><aside style="width: 90px; height: 70px">a<b></b></aside></div>', ['aside'], '<div style="height: 12px; background: red">x</div>'),
      '<div><div style="height: 12px; background: red; width: 90px">x</div></div>',
    );
  });

  it('writes the measured corner when a class placed the old element', () => {
    assert.match(
      card('<div><aside class="pin">a<b></b></aside></div>', { drawn: drawn(50, 50, { position: 'fixed', left: '7px', top: '9px' }) })!,
      /position: absolute; left: 7px; top: 9px; width: 50px/,
    );
  });

  it('leaves position: static behind', () => {
    assert.doesNotMatch(card('<div><aside style="position: static; margin-top: 8px">a<b></b></aside></div>', { drawn: drawn(50, 50) })!, /position/);
  });

  it('carries margins, flex, grid, self alignment, transforms and animation', () => {
    const own = 'margin: 4px; order: 2; flex-grow: 1; align-self: center; grid-column: 2; transform: rotate(3deg); translate: 1px 2px; animation: spin 2s; color: green';
    const out = card(`<div><aside style="${own}">a<b></b></aside></div>`, { drawn: drawn(50, 50) })!;
    assert.ok(out.includes('margin: 4px; order: 2; flex-grow: 1; align-self: center; grid-column: 2; transform: rotate(3deg); translate: 1px 2px; animation: spin 2s'));
    assert.doesNotMatch(out, /green/);
  });

  it('scales an empty box of a fixed size into the old frame and centres it', () => {
    assert.equal(
      replaced('<div><aside style="position: absolute; left: 0px; top: 0px">a<b></b></aside></div>', ['aside'], '<div style="width: 40px; height: 40px; background: red"></div>', { drawn: drawn(200, 100, { position: 'absolute' }) }),
      '<div><div style="background: red; position: absolute; left: 50px; top: 0px; width: 100px; height: 100px"></div></div>',
    );
  });

  it('stretches to the old width when the old element hugged it', () => {
    assert.match(card('<div><aside>a<b></b></aside></div>', { drawn: drawn(120, 30, { display: 'inline-block' }) })!, /width: 120px/);
  });

  it('leaves a pasted line of words its own size', () => {
    const out = replaced('<div><aside style="width: 300px">a<b></b></aside></div>', ['aside'], '<span style="background: red">tag</span>', { drawn: drawn(300, 40) });
    assert.doesNotMatch(out!, /width/);
  });

  it('gives a replaced tag the frame’s height, a box display and the old corners', () => {
    assert.equal(
      replaced('<div><aside style="border-radius: 8px">a<b></b></aside></div>', ['aside'], '<img src="b.png">', { drawn: drawn(120, 60, { 'background-color': 'rgb(1, 2, 3)' }) }),
      '<div><img src="b.png" style="width: 100%; height: 60px; display: block; min-width: 0; object-fit: cover; border-radius: 8px"></div>',
    );
  });

  it('contains a picture that replaces an unpainted element and keeps it on the line', () => {
    const out = replaced('<div><aside>a<b></b></aside></div>', ['aside'], '<img src="b.png">', { drawn: drawn(20, 20, { display: 'inline-block', 'vertical-align': 'middle', 'background-color': 'rgba(0, 0, 0, 0)' }) })!;
    assert.match(out, /display: inline-block; min-width: 0; vertical-align: middle; object-fit: contain/);
  });

  it('keeps a positioned newcomer holding its own children once in the flow', () => {
    const out = replaced('<div><aside>a<b></b></aside></div>', ['aside'], '<div style="position: absolute; left: 3px; background: red">x</div>', { drawn: drawn(50, 50) })!;
    assert.equal(out, '<div><div style="background: red; position: relative">x</div></div>');
  });
});

describe('a picture swapped from the panel', () => {
  const swap = (tag: string, drawn: Drawn | null): string => {
    const model = parseTemplate(`<div>${tag}</div>`);
    const image = model.elements[0]!.children[0]!;
    assert.equal(image.type, 'element');
    return replacedImage(model, image as Parameters<typeof replacedImage>[1], 'new.png', drawn);
  };

  it('loses the crop, the framing and a stock alt', () => {
    const html = swap(
      '<img src="a.png" alt="image" style="width: 200px; height: 100px; object-view-box: inset(10%); object-position: 20% 0%">',
      { computed: { 'object-fit': 'fill' }, width: 200, height: 100, natural: { width: 800, height: 600 } },
    );
    assert.doesNotMatch(html, /object-view-box|object-position|alt=/);
    assert.match(html, /src="new\.png"/);
    assert.match(html, /width: 200px; height: 100px/);
    assert.match(html, /object-fit: contain/);
  });

  it('holds the shape of a frame that took it from the old file', () => {
    const html = swap('<img src="a.png" alt="A harbour" style="width: 400px; height: auto">', { computed: {}, width: 400, height: 300, natural: { width: 800, height: 600 } });
    assert.match(html, /aspect-ratio: 800 \/ 600/);
    assert.match(html, /alt="A harbour"/);
  });
});

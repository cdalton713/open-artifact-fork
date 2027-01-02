import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LIMITS,
  cellsInto,
  compileSlide,
  contentPlace,
  coverRadius,
  coveringPicture,
  createSourceDeck,
  itemKind,
  keepPictureBox,
  nodeAt,
  patchSourceSlide,
  readSourceSlide,
  replaceWith,
  serializeNode,
  serializeSlide,
  setImageSource,
  setVideo,
  setVideoLink,
  updateNodeAt,
  withContentOf,
  withIcon,
  type IconNode,
  type ImageNode,
  type Slide,
  type SlideNode,
  type TableCell,
  type TableNode,
} from '../src/index.ts';

const blob = (letter: string): string => `/_blob/${letter.repeat(32)}`;
const page = (body: string, style = ''): Slide => compileSlide(`<section id="a"${style ? ` style="${style}"` : ''}>${body}</section>`, { id: 'a', lints: false }).slide;
const one = (html: string): SlideNode => page(html).children[0]!;
const html = (node: SlideNode): string => serializeNode(node).replace(/\n\s*/g, '');
const put = (old: string, incoming: string): string => html(withContentOf(one(old), one(incoming)));

describe('finding the content to replace', () => {
  it('takes the only element of the same kind inside a box, and none when there are two', () => {
    const slide = page(
      '<div><p>one</p><div><img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A"></div></div><div><p>one</p><p>two</p></div><x-shape kind="rect" style="width:100px;height:100px"><p>label</p></x-shape>',
    );
    const picture = one('<img src="/_blob/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" alt="B">');
    const words = one('<p>new</p>');
    assert.deepEqual(contentPlace(slide, [0], picture), [0, 1, 0]);
    assert.deepEqual(contentPlace(slide, [0], words), [0, 0]);
    assert.equal(contentPlace(slide, [1], words), null);
    assert.deepEqual(contentPlace(slide, [2], words), [2]);
    assert.equal(contentPlace(slide, [2], picture), null);
    assert.equal(contentPlace(slide, [0], one('<x-icon name="Star"></x-icon>')), null);
  });

  it('has nothing to put in from an empty picture box or a shape', () => {
    const slide = page('<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A">');
    assert.equal(contentPlace(slide, [0], { kind: 'image', style: {} }), null);
    assert.equal(contentPlace(slide, [0], one('<x-shape kind="rect" style="width:10px;height:10px"></x-shape>')), null);
  });
});

describe('words in the place of words', () => {
  it('keeps the size, tag and shared style of the old words and drops the color and font of the new ones', () => {
    assert.equal(
      put(
        '<h2 id="t" style="font-size:28px;color:#ff0000"><b>Old</b> <b><a href="https://a.test">words</a></b></h2>',
        '<p style="font-size:60px"><span style="color:#00ff00">New</span> <i>one</i> H<sub>2</sub>O</p>',
      ),
      '<h2 id="t" style="color:#ff0000;font-size:28px"><b>New </b><b><i>one</i></b><b> H</b><sub><b>2</b></sub><b>O</b></h2>',
    );
  });

  it('turns a line with bullets into a numbered list of three lines, in the old type', () => {
    const node = withContentOf(one('<ul style="font-size:28px;color:#ff0000"><li>was</li></ul>'), one('<ol start="4" style="font-size:40px;list-style-type:upper-roman"><li>a</li><li>b<ul><li>c</li></ul></li></ol>'));
    assert.ok(node.kind === 'list');
    assert.equal(node.tag, 'ol');
    assert.equal(node.start, undefined);
    assert.deepEqual(node.style, { 'font-size': '28px', color: '#ff0000' });
    assert.deepEqual(node.items.map((item) => [item.runs[0]!.text, item.level, itemKind(node, item)]), [['a', undefined, 'ol'], ['b', undefined, 'ol'], ['c', 1, 'ul']]);
  });

  it('goes on counting from the number the old list starts with', () => {
    const start = (old: string, incoming: string): number | undefined => {
      const node = withContentOf(one(old), one(incoming));
      assert.ok(node.kind === 'list');
      return node.start;
    };
    assert.equal(start('<ol start="2"><li>was</li></ol>', '<ol start="4"><li>a</li></ol>'), 2);
    assert.equal(start('<ol start="2"><li>was</li></ol>', '<ol><li>a</li></ol>'), 2);
    assert.equal(start('<ol start="2"><li>was</li></ol>', '<ul><li>a</li></ul>'), undefined);
    assert.equal(start('<p>was</p>', '<ol start="4"><li>a</li></ol>'), undefined);
  });

  it('makes room for the markers on the side the slide reads from', () => {
    const old = one('<p style="padding:0 20px;align-content:center">was</p>');
    const padding = (dir: 'ltr' | 'rtl') => withContentOf(old, one('<ul><li>a</li></ul>'), dir).style.padding;
    assert.equal(padding('ltr'), '0 20px 0 60px');
    assert.equal(padding('rtl'), '0 60px 0 20px');
  });

  it('keeps a list a list when plain lines arrive', () => {
    assert.equal(put('<ul style="font-size:28px"><li>was</li></ul>', '<p>one<br>two</p>'), '<ul style="font-size:28px"><li>one</li><li>two</li></ul>');
    assert.equal(
      put('<div data-text="40" style="position:absolute;left:0px;top:0px;width:100px"><ul><li>x</li></ul></div>', '<p>one<br>two</p>'),
      html(one('<div data-text="40" style="position:absolute;left:0px;top:0px;width:100px"><ul><li>one</li><li>two</li></ul></div>')),
    );
  });

  it('writes the type of a heading down when its words become a list', () => {
    const node = withContentOf(one('<h2>Title</h2>'), one('<ul><li>a</li></ul>'));
    assert.equal(node.kind, 'list');
    assert.equal(node.style['font-size'], '64px');
  });

  it('puts the words of a text box in a label as one text', () => {
    const shape = one('<x-shape id="s" kind="ellipse" style="width:200px;height:100px"><p style="font-size:20px">was</p></x-shape>');
    const next = withContentOf(shape, one('<div data-text="40" style="position:absolute;left:0px;top:0px;width:100px"><p>a</p><p>b</p></div>'));
    assert.ok(next.kind === 'shape' && next.label?.kind === 'text');
    assert.equal(next.id, 's');
    assert.deepEqual(next.label.runs, [{ text: 'a\nb' }]);
    assert.equal(next.label.style['font-size'], '20px');
  });

  it('takes the language of the new words', () => {
    const node = withContentOf(one('<p lang="fr">Bonjour</p>'), one('<p lang="de">Hallo</p>'));
    assert.ok(node.kind === 'text');
    assert.equal(node.lang, 'de');
    const plain = withContentOf(one('<p lang="fr">Bonjour</p>'), one('<p>Hello</p>'));
    assert.ok(plain.kind === 'text');
    assert.equal('lang' in plain, false);
  });
});

describe('a picture in the place of a picture', () => {
  const frame = '<img id="p" src="/_blob/cccccccccccccccccccccccccccccccc" alt="Factory floor" data-crop="2 50% 50%" style="position:absolute;left:10px;top:20px;width:300px;height:200px;object-fit:cover;border:2px solid #000000;border-radius:12px">';

  it('changes the file and keeps the frame, without the old crop', () => {
    const next = withContentOf(one(frame), one('<img src="/_blob/dddddddddddddddddddddddddddddddd" alt="Two workers checking" style="border-radius:80px;opacity:0.5">'));
    assert.ok(next.kind === 'image');
    assert.equal(next.src, blob('d'));
    assert.equal(next.id, 'p');
    assert.equal(next.crop, undefined);
    assert.deepEqual(next.style, one(frame).style);
  });

  it('keeps the old description when the new one is missing or a file name', () => {
    const alt = (incoming: Partial<ImageNode>, old = frame): ImageNode => {
      const node = withContentOf(one(old), { kind: 'image', style: {}, src: blob('d'), ...incoming });
      assert.ok(node.kind === 'image');
      return node;
    };
    assert.equal(alt({ alt: 'IMG_2041.png' }).alt, 'Factory floor');
    assert.equal(alt({}).alt, 'Factory floor');
    assert.equal(alt({ alt: 'Two workers checking' }).alt, 'Two workers checking');
    const decorative = alt({ alt: '', decorative: true });
    assert.equal(decorative.decorative, true);
    assert.equal(decorative.alt, '');
    assert.equal(alt({ alt: 'IMG_2041.png' }, '<img src="/_blob/cccccccccccccccccccccccccccccccc" alt="DSC_1.jpg">').alt, 'IMG_2041.png');
    assert.equal(alt({ alt: 'x', unloaded: 'https://a.test/x.png' }).unloaded, 'https://a.test/x.png');
  });

  it('crops instead of stretching, and takes the clip and flip of the copy', () => {
    const clip = setVideo({ kind: 'image', style: {}, alt: 'Clip' }, { src: 'c.mp4' });
    const next = withContentOf(one('<img src="/_blob/cccccccccccccccccccccccccccccccc" alt="A" style="width:100px;height:100px;object-fit:fill">'), { ...clip, flip: 'x' } as ImageNode);
    assert.ok(next.kind === 'image');
    assert.equal(next.style['object-fit'], 'cover');
    assert.equal(next.src, undefined);
    assert.equal(next.video?.src, 'c.mp4');
    assert.equal(next.flip, 'x');
  });
});

describe('an icon in the place of an icon', () => {
  const key: IconNode = { kind: 'icon', name: 'Key', ariaLabel: 'Sign in', style: { color: '#112233' } };

  it('drops the description with the glyph it was for', () => {
    const star: IconNode = { kind: 'icon', name: 'Star', ariaLabel: 'Rating', style: {} };
    const rated = withContentOf(key, star);
    assert.deepEqual(rated, { kind: 'icon', name: 'Star', ariaLabel: 'Rating', style: { color: '#112233' } });
    assert.deepEqual(withContentOf(rated, { kind: 'icon', name: 'Lock', style: {} }), { kind: 'icon', name: 'Lock', style: { color: '#112233' } });
    assert.deepEqual(withIcon(key, 'Key'), key);
    assert.equal(withIcon(key, 'Key', 'Password').ariaLabel, 'Password');
  });

  it('writes the description in both formats', () => {
    const slide = page('<x-icon name="Star" aria-label="  Top  rating " style="width:80px;height:80px"></x-icon>');
    assert.equal((slide.children[0] as IconNode).ariaLabel, 'Top rating');
    assert.match(serializeSlide(slide), /<x-icon name="Star" aria-label="Top rating"/);
    const deck = createSourceDeck('.ic{width:80px;height:80px}');
    const source = '<section id="a"><x-icon class="ic" name="Star" aria-label="Rating"></x-icon></section>';
    const { slide: saved } = readSourceSlide(source, deck, { id: 'a', index: 0, lints: false });
    assert.equal((saved.children[0] as IconNode).ariaLabel, 'Rating');
    const relabel = (name: IconNode['name'], label?: string): Slide => updateNodeAt(saved, [0], (node) => (node.kind === 'icon' ? withIcon(node, name, label) : node));
    const patch = (edited: Slide) => patchSourceSlide(source, saved, edited, deck, { id: 'a', index: 0 });
    assert.equal(patch(relabel('Lock', 'Private')), source.replace('name="Star" aria-label="Rating"', 'name="Lock" aria-label="Private"'));
    assert.equal(patch(relabel('Lock')), source.replace('name="Star" aria-label="Rating"', 'name="Lock"'));
  });
});

describe('a table in the place of a table', () => {
  const table = (body: string, attrs = ''): TableNode => one(`<table${attrs}>${body}</table>`) as TableNode;
  const texts = (node: TableNode): string[][] => node.rows.map((row) => row.cells.map((cell) => cell.runs.map((run) => run.text).join('')));

  it('takes the rows, columns and words, and keeps its own looks', () => {
    const old = table('<tr style="background:#eeeeee"><th>a</th><th>b</th><th>c</th></tr><tr><td>d</td><td>e</td><td>f</td></tr>', ' style="font-size:20px;color:#ff0000"');
    const from = table('<tr><td colspan="2" style="background:#00ff00">1</td></tr><tr><td>2</td><td><i>3</i></td></tr><tr><td>4</td><td>5</td></tr>', ' data-cells style="font-size:44px"');
    const next = cellsInto(old, from);
    assert.deepEqual(texts(next), [['1', ''], ['2', '3'], ['4', '5']]);
    assert.deepEqual(next.style, old.style);
    assert.deepEqual(next.rows.map((row) => row.style.background), ['#eeeeee', undefined, undefined]);
    assert.ok(next.rows.every((row) => row.cells.every((cell) => !cell.colspan && !cell.style.background)));
    assert.deepEqual(next.rows[0]!.cells.map((cell) => cell.tag), ['th', 'th']);
    assert.deepEqual(next.rows[1]!.cells[1]!.runs, [{ text: '3', marks: { i: true } }]);
  });

  it('ends a merge at the new edge and splits one that words land in', () => {
    const wide = table('<tr><td colspan="3">m</td></tr><tr><td>a</td><td>b</td><td>c</td></tr>', ' data-cells');
    const cut = cellsInto(wide, table('<tr><td>1</td><td></td></tr><tr><td>2</td><td>3</td></tr>'));
    assert.deepEqual(texts(cut), [['1'], ['2', '3']]);
    assert.equal(cut.rows[0]!.cells[0]!.colspan, 2);
    const split = cellsInto(wide, table('<tr><td>1</td><td>x</td></tr><tr><td>2</td><td>3</td></tr>'));
    assert.deepEqual(texts(split), [['1', 'x'], ['2', '3']]);
    assert.equal(split.rows[0]!.cells[0]!.colspan, undefined);
  });

  it('sets plain words like the words of their cell or column', () => {
    const old = table('<tr><th>h</th><th>h</th></tr><tr><td><b>a</b></td><td>1</td></tr><tr><td></td><td>2</td></tr>');
    const next = cellsInto(old, table('<tr><td>H</td><td>H</td></tr><tr><td>x</td><td>7</td></tr><tr><td>y</td><td>8</td></tr>'));
    assert.deepEqual(next.rows.map((row) => row.cells.map((cell) => cell.runs[0]?.marks)), [[undefined, undefined], [{ b: true }, undefined], [{ b: true }, undefined]]);
  });
});

describe('the cells of a table in the place of cells', () => {
  const read = (body: string, attrs = ''): TableNode => one(`<table${attrs}>${body}</table>`) as TableNode;
  const star = '<x-icon name="Star" style="width:20px;height:20px"></x-icon>';
  const tick = '<x-icon name="Check" style="width:20px;height:20px"></x-icon>';
  const icons = (cell: TableCell | undefined) => [cell?.before, cell?.after].map((side) => side?.map((picture) => picture.kind === 'icon' && picture.name));

  it('bring their pictures, and drop the old ones', () => {
    const next = cellsInto(read(`<tr><td>${star}a</td><td>b${star}</td></tr>`), read(`<tr><td>1${tick}</td><td>2</td></tr>`));
    assert.deepEqual(next.rows[0]!.cells.map(icons), [[undefined, ['Check']], [undefined, undefined]]);
  });

  it('split a merge where only a picture lands', () => {
    const wide = read('<tr><td colspan="2">m</td></tr><tr><td>a</td><td>b</td></tr>', ' data-cells');
    const next = cellsInto(wide, read(`<tr><td>1</td><td>${tick}</td></tr><tr><td>2</td><td>3</td></tr>`));
    assert.equal(next.rows[0]!.cells[0]!.colspan, undefined);
    assert.deepEqual(icons(next.rows[0]!.cells[1]), [['Check'], undefined]);
  });

  it('bring the looks of their lines to a table whose cells have their own', () => {
    const from = read('<tr><td>a</td><td>b</td></tr>');
    from.rows[0]!.cells[0] = { ...from.rows[0]!.cells[0]!, runs: [{ text: 'a\nb' }], lineLooks: [{ type: 'disc' }, null], lineSpaces: [12] };
    const old = '<tr><td>x</td><td>y</td></tr>';
    const own = cellsInto(read(old, ' data-cells'), from).rows[0]!.cells[0]!;
    assert.deepEqual([own.lineLooks, own.lineSpaces], [[{ type: 'disc' }, null], [12]]);
    const plain = cellsInto(read(old), from).rows[0]!.cells[0]!;
    assert.deepEqual([plain.lineLooks, plain.lineSpaces], [undefined, undefined]);
  });
});

describe('keeping the box of a picture', () => {
  const shown = { w: 400, h: 300, natural: { w: 800, h: 600 } };
  const styles = (body: string, path: number[], style = '') => nodeAt(keepPictureBox(page(body, style), path, shown), path)!.style;

  it('writes the open side of a pinned picture down', () => {
    assert.deepEqual(styles('<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" style="position:absolute;left:0px;top:0px;width:400px">', [0]), {
      position: 'absolute', left: '0', top: '0', width: '400px', height: '300px', 'object-fit': 'contain',
    });
    assert.equal(styles('<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" style="position:absolute;left:0px;top:0px;width:400px;border-radius:20px">', [0])['object-fit'], 'cover');
    assert.equal(styles('<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" style="position:absolute;left:0px;top:0px;width:400px;background:#ffffff">', [0])['object-fit'], 'cover');
  });

  it('writes both sides of a picture that sizes itself in a row', () => {
    const own = { w: 400, h: 300, natural: { w: 400, h: 300 } };
    const slide = page('<div style="flex-direction:row;align-items:center"><img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A"></div>');
    const { width, height } = nodeAt(keepPictureBox(slide, [0, 0], own), [0, 0])!.style;
    assert.deepEqual([width, height], ['400px', '300px']);
    assert.equal(keepPictureBox(slide, [0, 0], shown).children[0], slide.children[0]);
  });

  it('leaves a picture alone that has its size, stretches or keeps a ratio', () => {
    for (const style of [
      'position:absolute;left:0px;top:0px;width:400px;height:300px',
      'position:absolute;left:0px;top:0px;width:500px',
      'position:absolute;left:0px;right:0px;top:0px;bottom:0px',
    ]) {
      const slide = page(`<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" style="${style}">`);
      assert.equal(keepPictureBox(slide, [0], shown).children[0], slide.children[0]);
    }
    for (const style of ['width:400px;aspect-ratio:4 / 3', 'width:100%', 'flex:1']) {
      const slide = page(`<div><img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" style="${style}"></div>`);
      assert.equal(nodeAt(keepPictureBox(slide, [0, 0], shown), [0, 0]), nodeAt(slide, [0, 0]));
    }
  });
});

describe('covering an element with a picture', () => {
  const radius = (body: string, w = 200, h = 100) => coverRadius(one(body), { w, h });

  it('covers rectangles, circles and elements with a face', () => {
    assert.equal(radius('<x-shape kind="rect" style="width:200px;height:100px;border-radius:16px"></x-shape>'), 16);
    assert.equal(radius('<x-shape kind="rounded" style="width:200px;height:100px"></x-shape>'), 24);
    assert.equal(radius('<x-shape kind="ellipse" style="width:200px;height:200px"></x-shape>', 200, 200.5), 100);
    assert.equal(radius('<div style="background:#ff0000;border-radius:8px"><p>x</p></div>'), 8);
    assert.equal(radius('<div style="border:1px solid #000000"><p>x</p></div>'), 0);
    assert.equal(radius('<div style="background:#ff0000;border-radius:50%"><p>x</p></div>'), LIMITS.borderRadius);
  });

  it('does not cover other shapes or bare elements', () => {
    assert.equal(radius('<x-shape kind="diamond" style="width:200px;height:200px"></x-shape>'), null);
    assert.equal(radius('<x-shape kind="ellipse" style="width:200px;height:100px"></x-shape>'), null);
    assert.equal(radius('<p>x</p>'), null);
    assert.equal(radius('<div style="background:rgba(0,0,0,0)"><p>x</p></div>'), null);
  });

  it('fills the box and drops the crop', () => {
    const picture = coveringPicture(one('<img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="A" data-crop="2 50% 50%" style="width:10px;opacity:0.5">') as ImageNode, 16);
    assert.deepEqual(picture, { kind: 'image', style: { 'object-fit': 'cover', 'border-radius': '16px' }, src: blob('a'), alt: 'A' });
  });
});

describe('taking the place of an element', () => {
  const picture: ImageNode = { kind: 'image', src: blob('a'), alt: 'A', style: {} };
  const place = { box: { x: 100, y: 100, w: 200, h: 100 }, parent: { w: 1920, h: 1080 } };

  it('keeps the rotation, link, animation and name', () => {
    const slide = page('<p>t</p><div id="card" data-build="fade 2" data-link="#b" style="position:absolute;left:100px;top:100px;width:200px;height:100px;transform:rotate(30deg);background:#ff0000"></div>');
    const old = slide.children[1]!;
    const done = replaceWith(slide, [1], [{ node: picture, rect: place.box }], place)!;
    const next = done.slide.children[1]!;
    assert.deepEqual(done.paths, [[1]]);
    assert.equal(next.kind, 'image');
    assert.equal(next.id, 'card');
    assert.equal(next.style.transform, 'rotate(30deg)');
    assert.deepEqual(next.link, old.link);
    assert.deepEqual([next.timing, next.buildIn], [old.timing, old.buildIn]);
    assert.deepEqual([next.style.left, next.style.top, next.style.width, next.style.height], ['100px', '100px', '200px', '100px']);
  });

  it('does not turn several copies, and gives only the first the name', () => {
    const slide = page('<div id="card" style="position:absolute;left:100px;top:100px;width:200px;height:100px;transform:rotate(30deg)"><p>x</p></div>');
    const done = replaceWith(slide, [0], [
      { node: { ...picture, id: 'one' }, rect: { x: 100, y: 100, w: 80, h: 80 } },
      { node: { ...picture, id: 'two' }, rect: { x: 220, y: 100, w: 80, h: 80 } },
    ], place)!;
    assert.deepEqual(done.slide.children.map((node) => [node.id, node.style.transform]), [['card', undefined], ['two', undefined]]);
    assert.deepEqual(done.paths, [[0], [1]]);
  });

  it('keeps the order and the layout of a row', () => {
    const slide = page('<div style="flex-direction:row;gap:10px"><p id="x" style="flex:1">a</p><p>b</p></div>');
    const words = replaceWith(slide, [0, 0], [{ node: one('<ul><li>n</li></ul>'), rect: { x: 0, y: 0, w: 200 } }], place)!;
    const row = words.slide.children[0]!;
    assert.ok(row.kind === 'box');
    assert.deepEqual(row.children.map((node) => node.kind), ['list', 'text']);
    assert.deepEqual([row.children[0]!.id, row.children[0]!.style], ['x', slide.children[0]!.kind === 'box' ? slide.children[0].children[0]!.style : {}]);
    const smaller = replaceWith(slide, [0, 0], [{ node: picture, rect: { x: 0, y: 0, w: 100, h: 60 } }], place)!;
    const image = nodeAt(smaller.slide, [0, 0])!;
    assert.deepEqual([image.style.width, image.style.height, image.style.margin], ['100px', '60px', '20px 50px']);
  });

  it('stays tied to the edge the old layer was tied to', () => {
    const slide = page('<div style="position:relative;width:500px;height:400px"><p style="position:absolute;right:20px;bottom:30px;width:200px;height:100px">a</p></div>');
    const layer = { box: { x: 280, y: 270, w: 200, h: 100 }, parent: { w: 500, h: 400 } };
    const done = replaceWith(slide, [0, 0], [{ node: picture, rect: { x: 330, y: 270, w: 100, h: 100 } }], layer)!;
    assert.deepEqual(nodeAt(done.slide, [0, 0])!.style, { position: 'absolute', right: '70px', bottom: '30px', width: '100px', height: '100px' });
  });

  it('stays beneath the rest where the old layer was, and only there', () => {
    const at = 'position:absolute;left:0px;top:0px;width:200px;height:100px';
    const place = { box: { x: 0, y: 0, w: 200, h: 100 }, parent: { w: 600, h: 300 } };
    const box = (first: string) => page(`<div style="position:relative;width:600px;height:300px"><x-shape kind="rect" style="${at}${first}"></x-shape><p>Words</p></div>`);
    const copy = one(`<img src="${blob('a')}" alt="A" style="${at}">`);
    const layerOf = (slide: Slide, node: SlideNode) => nodeAt(replaceWith(slide, [0, 0], [{ node, rect: place.box }], place)!.slide, [0, 0])!.under;
    assert.equal(layerOf(box(';z-index:-1'), copy), true);
    assert.equal(layerOf(box(''), { ...copy, under: true }), undefined);
  });

  it('takes one element inside a box, and no embed there', () => {
    const slide = page('<div><p>a</p></div>');
    const at = { node: picture, rect: place.box };
    assert.equal(replaceWith(slide, [0, 0], [at, at], place), null);
    assert.equal(replaceWith(slide, [0, 0], [{ node: { kind: 'embed', html: '<b>x</b>', style: {} } as SlideNode, rect: place.box }], place), null);
  });
});

describe('changing a video link', () => {
  const link = (id: string) => ({ provider: 'youtube' as const, id });
  const marked: ImageNode = {
    kind: 'image', style: { 'object-fit': 'cover' }, src: blob('a'), alt: 'Demo', outline: 'M0 0L100 0L100 100Z', notShown: '<video></video>', altKept: 'x',
    video: { link: link('aaaaaaaaaaa'), still: 'auto' },
  };

  it('drops the marks, the outline and the cover of the old clip', () => {
    assert.deepEqual(setVideoLink(marked, link('bbbbbbbbbbb')), { kind: 'image', style: { 'object-fit': 'cover' }, alt: 'Demo', video: { link: link('bbbbbbbbbbb') } });
  });

  it('keeps a chosen cover, and the cover of the same clip', () => {
    const chosen = setVideoLink({ ...marked, video: { link: link('aaaaaaaaaaa'), still: 'custom', loop: false } }, link('bbbbbbbbbbb'));
    assert.deepEqual([chosen.src, chosen.video], [blob('a'), { link: link('bbbbbbbbbbb'), still: 'custom', loop: false }]);
    assert.equal(setVideoLink(marked, link('aaaaaaaaaaa')).src, blob('a'));
  });

  it('clears an uploaded clip, with a description that only named its file', () => {
    const uploaded: ImageNode = { ...marked, alt: 'IMG_1.mp4', video: { src: blob('b'), still: 'clip', loop: false } };
    assert.deepEqual(setVideoLink(uploaded, link('bbbbbbbbbbb')), { kind: 'image', style: { 'object-fit': 'cover' }, video: { link: link('bbbbbbbbbbb') } });
  });

  it('shows a new picture in a frame that could not show its own', () => {
    const next = setImageSource({ kind: 'image', style: {}, notShown: '<canvas></canvas>', unloaded: 'https://a.test/x.png' }, blob('a'));
    assert.deepEqual(next, { kind: 'image', style: {}, src: blob('a') });
  });
});

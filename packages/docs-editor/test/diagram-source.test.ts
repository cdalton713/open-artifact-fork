import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alongNodes } from '../src/code/arrival.ts';
import { arrowAnchor, groundShade, isDiamond, isPill, numbersIn } from '../src/code/diagram-finish.ts';
import { type HeldLabel, heldAgain, labelInWhole, labelInstead } from '../src/code/diagram-hold.ts';
import { type DiagramMode, diagramSheet, diagramType } from '../src/code/diagram-theme.ts';
import { type Span, isLinkLabel, placeOfLabel, placeOfPart, placesOfName } from '../src/code/diagram-source.ts';
import { wholeCommands, withGroups, wordsApart } from '../src/code/formula-marks.ts';
import { diagramError, markedRange, placeOf, shortReport } from '../src/code/render-error.ts';
import { DrawnSource } from '../src/code/source-text.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes, marks } = schema;
const drawn = (text: string) => new DrawnSource(nodes.codeBlock!.create({ language: 'mermaid' }, schema.text(text)));
const words = (source: string, span: Span | null) => span && source.slice(span.from, span.to);

describe('where a diagram says what it draws', () => {
  const flow = 'flowchart LR\n  A[Order placed] -->|yes| B{"In stock?"}\n  %% A[Order placed] again\n  B --> C\n  C -- "Order placed" --> A';

  it('finds a label in the shape of its part, not in a comment or on a link', () => {
    const place = placeOfLabel(flow, 'A', 'Order placed')!;
    assert.deepEqual([place.from, place.exact], [flow.indexOf('Order placed'), true]);
    assert.equal(words(flow, placeOfLabel(flow, 'B', 'In stock?')), 'In stock?');
  });

  it('finds the name of a part that has no label of its own', () => {
    assert.equal(words(flow, placeOfLabel(flow, 'C', 'C')), 'C');
    assert.equal(placeOfLabel(flow, null, 'nowhere'), null);
  });

  it('finds the label of a link, and knows it for one', () => {
    const yes = placeOfLabel(flow, null, 'yes')!;
    assert.equal(words(flow, yes), 'yes');
    assert.equal(isLinkLabel(flow, yes), true);
    assert.equal(isLinkLabel(flow, placeOfLabel(flow, 'A', 'Order placed')!), false);
  });

  it('gives all that is written for a part, and where else it is named', () => {
    const part = placeOfPart(flow, 'A', 'Order placed')!;
    assert.equal(words(flow, part), 'A[Order placed]');
    assert.equal(words(flow, part.label), 'Order placed');
    assert.deepEqual(placesOfName(flow, 'B').map(span => words(flow, span)), ['B', 'B']);
  });

  it('reads the messages and people of a sequence', () => {
    const sequence = 'sequenceDiagram\n  actor U as User\n  U->>S: Opens the page\n  S-->>U: Forty rows';
    assert.equal(words(sequence, placeOfLabel(sequence, 'U', 'User')), 'User');
    assert.equal(words(sequence, placeOfLabel(sequence, null, 'Opens the page')), 'Opens the page');
  });
});

describe('a label held in a closed diagram', () => {
  const before = 'flowchart LR\n  A[Order placed] -->|yes| B[Paid]';
  const hold = (name: string | null, label: string): HeldLabel => ({ name, label, ...labelInWhole(drawn(before), name, label)! });
  const after = (from: string, to: string) => drawn(before.replace(from, to));

  it('is found again by its name where the text before it grew', () => {
    const source = after('LR', 'LR\n  X --> A');
    const at = source.whole.indexOf('Order placed');
    const again = heldAgain(source, hold('A', 'Order placed'), { from: at, to: at + 12 })!;
    assert.deepEqual([again.from, again.to, again.label], [at, at + 12, 'Order placed']);
  });

  it('takes the words it has now', () => {
    const source = after('Order placed', 'Order sent');
    const at = source.whole.indexOf('Order sent');
    assert.equal(heldAgain(source, hold('A', 'Order placed'), { from: at, to: at + 10 })?.label, 'Order sent');
  });

  it('is let go once its part is gone; its new label is selected instead when only its words went', () => {
    const gone = after('A[Order placed]', 'Z');
    assert.equal(heldAgain(gone, hold('A', 'Order placed'), { from: 15, to: 16 }), null);
    assert.equal(labelInstead(gone, hold('A', 'Order placed')), null);
    const renamed = after('Order placed', 'New');
    assert.equal(words(renamed.whole, labelInstead(renamed, hold('A', 'Order placed'))), 'New');
  });

  it('counts the places of a source with suggested changes in all of it', () => {
    const added = schema.text('X --> A\n  ', [marks.suggestIns!.create({ suggestId: 's' })]);
    const source = new DrawnSource(nodes.codeBlock!.create({ language: 'mermaid' }, [schema.text('flowchart LR\n  '), added, schema.text('A[Paid]')]));
    assert.equal(source.text, 'flowchart LR\n  A[Paid]');
    const place = labelInWhole(source, 'A', 'Paid')!;
    assert.equal(source.whole.slice(place.from, place.to), 'Paid');
  });
});

describe('a stretch of a formula', () => {
  const source = String.raw`\frac{a}{b} + \sqrt x`;

  it('takes a command cut in two whole', () => {
    assert.equal(words(source, wholeCommands(source, { from: 2, to: 4 })), String.raw`\frac`);
    assert.equal(words(source, wholeCommands(source, { from: 6, to: 7 })), 'a');
  });

  it('is told apart word by word, without the signs between', () => {
    assert.deepEqual(wordsApart(source, { id: 'c', from: 0, to: source.length }).map(span => words(source, span)), [String.raw`\frac{a}{b}`, String.raw`\sqrt`, 'x']);
  });

  it('is put in groups from the last to the first, and one that overlaps is left out', () => {
    const grouped = withGroups('a+b', [{ id: '1', from: 0, to: 1 }, { id: '2', from: 2, to: 3 }]);
    assert.match(grouped, /^\\htmlClass\{[\w-]+-0\}\{a\}\+\\htmlClass\{[\w-]+-1\}\{b\}$/);
    assert.match(withGroups('abc', [{ id: '1', from: 0, to: 2 }, { id: '2', from: 1, to: 3 }]), /^a\\htmlClass\{[\w-]+-1\}\{bc\}$/);
  });
});

describe('what a renderer says is wrong', () => {
  it('is one line: the first of the report, and what was expected', () => {
    assert.equal(shortReport("Parse error on line 2:\n  A[x --> B\n----^\nExpecting 'SQE', got 'PS'"), "Parse error on line 2: Expecting 'SQE', got 'PS'");
    assert.equal(shortReport('Only this'), 'Only this');
    assert.equal(shortReport(''), 'diagram parse error');
  });

  it('is placed by line and column, inside the text', () => {
    assert.equal(placeOf('ab\ncd', 2, 1), 4);
    assert.equal(placeOf('ab\ncd', 9, 9), 5);
    const error = Object.assign(new Error('Bad'), { hash: { loc: { first_line: 2, first_column: 0, last_line: 2, last_column: 2 } } });
    assert.deepEqual(diagramError(error, 'ab\ncd'), { message: 'Bad', at: { position: 3, length: 2 } });
    assert.deepEqual(diagramError('?', 'ab'), { message: 'diagram parse error', at: null });
  });

  it('marks at least one character that is there', () => {
    assert.deepEqual(markedRange({ position: 9, length: 1 }, 4), { from: 3, to: 4 });
    assert.deepEqual(markedRange({ position: 1, length: 9 }, 4), { from: 1, to: 4 });
  });
});

describe('finishing a drawn diagram', () => {
  it('knows a decision and an end by their shape', () => {
    assert.equal(isDiamond('50,0 100,-50 50,-100 0,-50'), true);
    assert.equal(isDiamond('0,0 10,0 10,10 0,10'), false);
    assert.equal(isDiamond('0,0 10,0 10,10'), false);
    assert.equal(isPill(40, 20), true);
    assert.equal(isPill(40, 5), false);
  });

  it('meets the line where the arrowhead it replaces did', () => {
    assert.deepEqual(numbersIn('M 0 0 L 10 5 L-1.5e1.5z'), [0, 0, 10, 5, -15, 0.5]);
    assert.equal(arrowAnchor([0, 0, 10, 5, 0, 10], 5, 0.8, false), 3);
    assert.equal(arrowAnchor([0, 5, 10, 10, 10, 0], 4.5, 0.8, true), 3.6);
    assert.equal(arrowAnchor([], 5, 1, false), 7);
  });

  it('brings the parts in along the way the nodes run', () => {
    const box = { left: 0, top: 0, width: 200, height: 100 };
    const across = alongNodes([{ x: 10, y: 50 }, { x: 190, y: 50 }], box);
    assert.deepEqual([across({ x: 100, y: 0 }), across({ x: 300, y: 0 })], [0.5, 1]);
    const down = alongNodes([{ x: 100, y: 10 }, { x: 100, y: 90 }], box);
    assert.equal(down({ x: 0, y: 25 }), 0.25);
  });
});

describe('words on a ground the source colours', () => {
  const ground = (fill: string, more: { opacity?: string; fillOpacity?: string } = {}) => groundShade({ fill, opacity: '', fillOpacity: '', ...more });

  it('tells a light ground from a dark one', () => {
    for (const light of ['#ffffff', '#ffff00', '#c0c0c0', 'gold', 'rgb(255, 255, 0)', 'hsl(60 100% 50%)']) assert.equal(ground(light), 'pale', light);
    for (const dark of ['#1a1a1a', '#0b3d2e', 'navy', 'rgb(26, 26, 26)']) assert.equal(ground(dark), 'deep', dark);
  });

  it('puts the words that read better on a middle gray', () => {
    assert.equal(ground('#808080'), 'pale');
    assert.equal(ground('#757575'), 'deep');
    assert.equal(ground('#767676'), 'pale');
  });

  it('leaves alone a ground that shows what is under it, or that it cannot read', () => {
    for (const fill of ['', 'none', 'url(#dots)', 'var(--accent)', 'transparent', 'rgba(0, 0, 0, 0.85)']) assert.equal(ground(fill), null, fill);
    assert.equal(ground('rgba(0, 0, 0, 0.9)'), 'deep');
    assert.equal(ground('#1a1a1a', { opacity: '0.5' }), null);
    assert.equal(ground('#1a1a1a', { fillOpacity: '1' }), null);
  });

  it('changes the words only where the page’s own would not be read, after every other rule for them', () => {
    const sheet = (mode: DiagramMode) => diagramSheet(mode, diagramType({ size: 16, lead: 24, weight: 400, family: 'Inter' }));
    const [light, dark] = [sheet('light'), sheet('dark')];
    assert.match(light, /\.diagram-on-deep .*\{color:#ffffff;fill:#ffffff\}/);
    assert.ok(!light.includes('diagram-on-pale'));
    assert.match(dark, /\.diagram-on-pale .*\{color:#0b0b0b;fill:#0b0b0b\}/);
    assert.ok(!dark.includes('diagram-on-deep'));
    for (const css of [light, dark]) {
      assert.ok(css.indexOf('.diagram-on-') > css.lastIndexOf('.cluster-label'));
      // On such a ground a colour the source gives the words is not covered by the sheet's.
      assert.match(css, /\.diagram-on-\w+ \.nodeLabel :is\(p,span\)[^}]*\{color:inherit/);
    }
  });
});

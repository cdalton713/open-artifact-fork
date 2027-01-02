import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { textBodyXml, type Paragraph, type TextBody } from '../src/services/export/ooxml.ts';
import { LetterCase } from '../src/services/export/text-case.ts';
import { markerHanging, markerPercent, markerSpan, type MarkerRuler } from '../src/services/export/measure-lists.ts';
import { cellMarkers, outsideMarker } from '../src/services/export/pptx-lists.ts';
import {
  anchorOf,
  besidePicture,
  cellSpacing,
  commonSide,
  countRows,
  firstLine,
  flowOf,
  holdHanging,
  keptTabs,
  LEVEL_LINE,
  moveEdges,
  NO_EDGES,
  ownSpacing,
  scaleText,
  seatLines,
  seatText,
  sideRoom,
  startSide,
  tablePlace,
  textColumns,
} from '../src/services/export/text-lines.ts';

const ids = { link: () => 'rId1', jump: () => 'rId2', media: (key: string) => `rId-${key}` };
const line = (text: string, more: Partial<Paragraph> = {}): Paragraph => ({ runs: [{ text, size: 40 }], endSize: 40, ...more });
const body = (paragraphs: Paragraph[], more: Partial<TextBody> = {}): TextBody => ({ paragraphs, inset: NO_EDGES, ...more });
const near = (got: number, want: number, message?: string): void => assert.ok(Math.abs(got - want) < 1e-6, `${message ?? ''} ${got} is not ${want}`);

describe('the first baseline of a text', () => {
  it('sets a single line at the height at which both programs agree, and takes the difference off the box', () => {
    const { lineHeight, t, b } = seatLines(40, 40, true);
    near(lineHeight, 46.2);
    near(t, -3.1);
    near(b, -3.1);
    const seated = seatText(body([line('One', { lineHeight: 40 })]), true);
    near(seated.edges.t, -3.1);
    assert.match(textBodyXml(seated.body, ids), /<a:lnSpc><a:spcPts val="2310"\/><\/a:lnSpc>/);
  });

  it('leaves a line alone that is close to that height', () => {
    assert.deepEqual(seatLines(LEVEL_LINE * 40, 40, false), { lineHeight: LEVEL_LINE * 40, t: 0, b: 0 });
  });

  it('moves several lines as one, no further than there is room', () => {
    const { lineHeight, t, b } = seatLines(60, 40, false);
    assert.equal(lineHeight, 60);
    near(t, -4.14);
    near(b, 4.14);
    near(seatLines(60, 40, false, { t: 1, b: 0 }).t, -1);
    near(seatLines(40, 40, false, { t: 9, b: 1 }).t, 1);
  });

  it('keeps spacing in multiples as it is, and centers a line that runs down in its column', () => {
    const loose = body([line('One', { lineHeight: 40, lineSpacing: 0.8 })]);
    assert.deepEqual(seatText(loose, true), { body: loose, edges: NO_EDGES });
    const { edges } = seatText(body([line('One', { lineHeight: 60 })], { vert: 'eaVert' }), true);
    near(edges.l, 6.9);
    near(edges.r, 6.9);
    assert.equal(edges.t, 0);
  });
});

describe('line spacing', () => {
  const mixed = line('One', { lineHeight: 48, runs: [{ text: 'One ', size: 40 }, { text: 'two', size: 80 }] });

  it('goes in multiples where the words of a line differ in size', () => {
    near(ownSpacing(mixed).lineSpacing!, 1);
    assert.match(textBodyXml(body([ownSpacing(mixed)]), ids), /<a:lnSpc><a:spcPct val="100000"\/><\/a:lnSpc>/);
    assert.equal(ownSpacing(line('One', { lineHeight: 48 })).lineSpacing, undefined);
    assert.equal(ownSpacing(line('One', { lineHeight: 48, runs: [{ text: '2', size: 20, aside: true }] })).lineSpacing, undefined);
  });

  it('goes in multiples through a whole cell once any words in it are larger than its own', () => {
    const small = line('Small', { runs: [{ text: 'Small', size: 20 }], endSize: 20, lineHeight: 24 });
    const large = line('Large', { runs: [{ text: 'Large', size: 40 }], endSize: 20, lineHeight: 24 });
    assert.deepEqual(cellSpacing([small, large], 20).map(({ lineSpacing }) => Math.round(lineSpacing! * 100)), [100, 100]);
    assert.deepEqual(cellSpacing([small, small], 20), [small, small]);
  });

  it('stays within what PowerPoint takes', () => {
    const out = textBodyXml(body([line('One', { lineHeight: 9000, spaceBefore: 9000, spaceAfter: 9000 })]), ids);
    assert.equal(out.match(/<a:spcPts val="158400"\/>/g)?.length, 3);
  });
});

describe('where lines start', () => {
  it('reads a first line further in, further out, or in percent', () => {
    assert.deepEqual(firstLine('0px', 500), {});
    assert.deepEqual(firstLine('40px', 500), { hanging: -40 });
    assert.deepEqual(firstLine('-40px', 500), { hanging: 40 });
    assert.deepEqual(firstLine('10%', 500), { hanging: -50 });
    assert.deepEqual(firstLine('40px hanging', 500), { marginLeft: 40, hanging: 40 });
  });

  it('takes a marker that hangs out of the text into it, with the words and the tabs', () => {
    const held = holdHanging([line('One', { marginLeft: 10, hanging: 60, tabs: [{ at: 100, align: 'l' }] }), line('Two')]);
    assert.equal(held.out, 50);
    assert.deepEqual(held.paragraphs.map(({ marginLeft, hanging }) => [marginLeft, hanging]), [[60, 60], [50, undefined]]);
    assert.equal(held.paragraphs[0]!.tabs?.[0]?.at, 150);
    assert.equal(holdHanging([line('One', { marginLeft: 60, hanging: 60 })]).out, 0);
  });

  it('keeps tab stops within the column of words that run across from the left', () => {
    const tabbed = line('One', { tabs: [{ at: 100, align: 'l' }, { at: 700, align: 'l' }] });
    assert.deepEqual(keptTabs(tabbed, 500, false)?.map(({ at }) => at), [100]);
    assert.equal(keptTabs(tabbed, 50, false), undefined);
    assert.equal(keptTabs(tabbed, 500, true), undefined);
    assert.equal(keptTabs({ ...tabbed, align: 'r' }, 500, false), undefined);
  });

  it('writes each line of a text as a paragraph of its own', () => {
    const out = textBodyXml(body([line('One'), line('Two', { align: 'r', marginLeft: 60, marginRight: 80 }), line('Three')]), ids);
    assert.equal(out.match(/<a:p>/g)?.length, 3);
    assert.match(out, /<a:pPr algn="r" marL="381000" marR="508000"/);
    assert.equal(out.match(/marR=/g)?.length, 1);
  });
});

describe('columns', () => {
  it('names their number and the gap, less what the markers hang into', () => {
    assert.deepEqual(textColumns({ columnCount: '2', columnGap: '40px', fontSize: '36px' }, 20), { count: 2, gap: 20 });
    assert.deepEqual(textColumns({ columnCount: '3', columnGap: 'normal', fontSize: '36px' }, 0), { count: 3, gap: 36 });
    assert.deepEqual(textColumns({ columnCount: '2', columnGap: '10px', fontSize: '36px' }, 20), { count: 2, gap: 0 });
    assert.equal(textColumns({ columnCount: 'auto', columnGap: '40px', fontSize: '36px' }, 0), undefined);
    assert.equal(textColumns({ columnCount: '1', columnGap: '40px', fontSize: '36px' }, 0), undefined);
  });

  it('leaves room for the dots of a list', () => {
    const ruler: MarkerRuler = { ascent: 36, drawn: () => 0, widest: () => 0 };
    const hanging = markerHanging(30, markerSpan([outsideMarker('disc', 1)], ruler), 40, false);
    near(hanging, 33.4);
    const columns = textColumns({ columnCount: '2', columnGap: '160px', fontSize: '40px' }, hanging);
    assert.match(textBodyXml(body([line('One')], { columns }), ids), /<a:bodyPr numCol="2" spcCol="803910" wrap="square"/);
  });
});

describe('the sides of a text box', () => {
  it('knows the side all lines stand to, and none when they differ', () => {
    assert.equal(commonSide([line('One'), line('Two', { align: 'just' })]), 'l');
    assert.equal(commonSide([line('One', { align: 'ctr' })]), 'ctr');
    assert.equal(commonSide([line('One'), line('Two', { align: 'ctr' }), line('Three', { align: 'r' })]), undefined);
  });

  it('gives room where the lines end', () => {
    assert.deepEqual(sideRoom('l', 10), { l: 0, r: -10 });
    assert.deepEqual(sideRoom('ctr', 10), { l: -5, r: -5 });
    assert.deepEqual(sideRoom('r', 10), { l: -10, r: 0 });
  });

  it('moves with the box as it is turned', () => {
    assert.deepEqual(moveEdges({ x: 100, y: 100, w: 200, h: 100 }, { ...NO_EDGES, l: -20, t: 10 }), { x: 80, y: 110, w: 220, h: 90 });
    const { x, y, w, h } = moveEdges({ x: 100, y: 100, w: 200, h: 100, rot: 90 }, { ...NO_EDGES, r: -20 });
    near(x, 90);
    near(y, 110);
    assert.deepEqual([w, h], [220, 100]);
  });

  it('reads where the text stands from the box or the flex axis its lines follow', () => {
    const block = { display: 'block', flexDirection: 'row', alignItems: 'normal', justifyContent: 'normal', alignContent: 'normal' };
    assert.equal(anchorOf(block), 't');
    assert.equal(anchorOf({ ...block, alignContent: 'end' }), 'b');
    assert.equal(anchorOf({ ...block, alignContent: 'center' }), 'ctr');
    const column = { ...block, display: 'flex', flexDirection: 'column' };
    assert.equal(anchorOf({ ...column, justifyContent: 'space-around' }), 'ctr');
    assert.equal(anchorOf({ ...column, justifyContent: 'space-between' }), 't');
    assert.equal(anchorOf({ ...column, justifyContent: 'flex-end' }), 'b');
    assert.equal(anchorOf({ ...block, display: 'flex', alignItems: 'center' }), 'ctr');
  });

  it('scales the words of an element with it', () => {
    const { paragraphs, inset, columns } = scaleText(body([line('One', { lineHeight: 48, marginLeft: 20 })], { inset: { l: 10, t: 10, r: 10, b: 10 }, columns: { count: 2, gap: 40 } }), 1.5, 2);
    assert.deepEqual([paragraphs[0]!.runs[0]!.size, paragraphs[0]!.endSize, paragraphs[0]!.lineHeight, paragraphs[0]!.marginLeft], [60, 60, 72, 30]);
    assert.deepEqual([inset, columns], [{ l: 15, t: 20, r: 15, b: 20 }, { count: 2, gap: 60 }]);
  });
});

describe('text that runs down', () => {
  it('names the side its first line is on, and hangs its markers from the top', () => {
    assert.deepEqual(['vertical-rl', 'vertical-lr', 'horizontal-tb'].map(flowOf), ['eaVert', 'mongolianVert', undefined]);
    assert.deepEqual([startSide('eaVert', true), startSide(undefined, true), startSide(undefined, false)], ['t', 'r', 'l']);
    assert.match(textBodyXml(body([line('One')], { vert: 'eaVert' }), ids), /<a:bodyPr vert="eaVert" wrap=/);
  });
});

describe('counting lines', () => {
  it('counts one line however far it is turned', () => {
    const along = (degrees: number) => [0, 60, 130].map((d): [number, number] => [d * Math.cos((degrees * Math.PI) / 180), d * Math.sin((degrees * Math.PI) / 180)]);
    assert.equal(countRows(along(30), 30, undefined, 24), 1);
    assert.equal(countRows(along(-80), -80, undefined, 24), 1);
    assert.equal(countRows(along(0), 0, 'eaVert', 24), 3);
  });

  it('counts raised words and a tall formula into the line they stand in', () => {
    assert.equal(countRows([[0, 20], [50, 12], [90, 26]], 0, undefined, 24), 1);
    assert.equal(countRows([[0, 20], [50, 68], [90, 69]], 0, undefined, 24), 2);
    assert.equal(countRows([], 0, undefined, 24), 0);
  });
});

describe('markers', () => {
  const ruler: MarkerRuler = { ascent: 36, drawn: (text) => text.length * 20, widest: (text) => text.length * 22 };

  it('get the room their widest number takes', () => {
    const numbers = Array.from({ length: 100 }, (_, i) => outsideMarker('decimal', i + 1));
    const span = markerSpan(numbers, ruler);
    assert.deepEqual(span, { drawn: 100, number: 88 });
    assert.ok(markerHanging(48, span, 40, false) >= ruler.drawn('100. '));
    assert.equal(markerHanging(48, span, 40, true), 48);
    assert.equal(markerHanging(48, { drawn: 0, number: 0 }, 40, false), 48);
    assert.equal(markerHanging(48, { drawn: 9000, number: 9000 }, 40, false), 8064);
  });

  it('are sized in percent of the words, within what PowerPoint takes', () => {
    assert.deepEqual([markerPercent(40, 40), markerPercent(60, 40), markerPercent(4, 40), markerPercent(400, 40)], [undefined, 150, 25, 400]);
  });

  it('are drawn from a picture, or as a dot where the file has none', () => {
    const [marker] = cellMarkers([{ runs: [{ text: 'One' }], look: { image: 'dot.png' } }], (source) => (source === 'dot.png' ? 'dot' : undefined));
    assert.deepEqual(marker?.bullet, { type: 'picture', media: 'dot' });
    assert.match(textBodyXml(body([line('One', { bullet: marker!.bullet! })]), ids), /<a:buBlip><a:blip r:embed="rId-dot"\/><\/a:buBlip>/);
  });
});

describe('the letters of a run', () => {
  it('are typed in the case the page draws them in', () => {
    const letters = new LetterCase();
    assert.equal(letters.apply('don\u2019t st', 'capitalize'), 'Don\u2019t St');
    assert.equal(letters.apply('op now', 'capitalize'), 'op Now');
    letters.breakWord();
    assert.equal(letters.apply('next', 'capitalize'), 'Next');
    assert.equal(new LetterCase().apply('Loud NOISE', 'lowercase'), 'loud noise');
    assert.equal(new LetterCase().apply('as is', 'uppercase'), 'as is');
    assert.equal(new LetterCase().apply('col\u00b7lab \u4e2dabc \u00bdcup \u00dfen', 'capitalize'), 'Col\u00b7lab \u4e2dAbc \u00bdCup \u00dfen');
  });

  it('carry small capitals, a line around them, and nothing inside it', () => {
    const run = { text: 'One', size: 40, caps: 'small' as const, color: { hex: '000000', alpha: 0 }, outline: { width: 2, color: { hex: 'FF0000', alpha: 1 } } };
    const out = textBodyXml(body([line('One', { runs: [run] })]), ids);
    assert.match(out, /<a:rPr[^>]* cap="small"[^>]*><a:ln w="12700"[^>]*><a:solidFill><a:srgbClr val="FF0000"\/><\/a:solidFill>/);
    assert.match(out, /<\/a:ln><a:solidFill><a:srgbClr val="000000"><a:alpha val="0"\/><\/a:srgbClr><\/a:solidFill>/);
    assert.doesNotMatch(textBodyXml(body([line('One')]), ids), /<a:ln|cap=/);
  });
});

describe('tables', () => {
  it('keep words clear of a picture beside them', () => {
    const cell = { w: 300, h: 100 };
    const free = { l: 10, t: 10, r: 10, b: 10 };
    const words = { x: 80, y: 30, w: 100, h: 40 };
    assert.deepEqual(besidePicture(cell, words, free, 'l', false), { ...free, l: 80 });
    assert.deepEqual(besidePicture(cell, words, free, 'r', false), { ...free, r: 120 });
    assert.deepEqual(besidePicture(cell, words, free, 'ctr', false), { ...free, l: 75, r: 115 });
    assert.deepEqual(besidePicture(cell, words, free, 'ctr', true), { ...free, t: 30, b: 30 });
  });

  it('never start above or left of the slide', () => {
    const slide = { w: 1920, h: 1080 };
    assert.deepEqual(tablePlace({ x: 40, y: 60, w: 400, h: 200 }, slide), { x: 40, y: 60, moved: false });
    assert.deepEqual(tablePlace({ x: -40, y: 60, w: 400, h: 200 }, slide), { x: 0, y: 60, moved: true });
    assert.deepEqual(tablePlace({ x: -500, y: 60, w: 400, h: 200 }, slide), { x: 2048, y: 60, moved: false });
    assert.deepEqual(tablePlace({ x: 40, y: -300, w: 400, h: 200 }, slide), { x: 2048, y: 0, moved: false });
    assert.deepEqual(tablePlace({ x: 2000, y: 60, w: 400, h: 200 }, slide), { x: 2000, y: 60, moved: false });
  });
});

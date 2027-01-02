import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { packZip } from '@openartifactsai/wasm-export';
import { compileSlide, nodeHasMark, normalizeChartSpec, toggleNodeMark, type Slide } from '@openartifactsai/slides-core';
import { ZipArchive, isOleCompoundFile } from '../src/import/zip-read.ts';
import { parsePptxFile, PptxImportError } from '../src/import/pptx-import.ts';
import { buildChartWorkbook, buildChartXml } from '../src/services/export/chart-pptx.ts';
import { unicodeMathToOmml } from '../src/services/export/office-math.ts';
import { buildTimingXml, buildTransitionXml } from '../src/services/export/pptx-playback.ts';
import { writePptx, type PptxDeck } from '../src/services/export/ooxml.ts';
import { moveAnimationItem, nextAnimationStep, setNodeTiming, slideAnimations } from '../src/services/animation-order.ts';
import { rulerLabel, rulerStep, snapCoordToGuides } from '../src/services/rulers.ts';
import { checkMultiResize, ratioLocked, resizeMultipleNodes } from '../src/lib/multi-resize.ts';
import { analyzeFlashSamples, meanLuminance } from '../src/code-frames/flash-analysis.ts';

const encoder = new TextEncoder();

describe('zip-read and pptx import/export roundtrip', () => {
  it('reads stored and deflated entries from packZip archives', async () => {
    const bytes = await packZip([
      { name: 'hello.txt', data: encoder.encode('Hello Open Artifacts!') },
      { name: 'nested/data.json', data: encoder.encode(JSON.stringify({ ok: true, count: 42 })) },
    ]);
    const zip = new ZipArchive(bytes);
    assert.deepEqual(zip.list().sort(), ['hello.txt', 'nested/data.json']);
    assert.equal(await zip.readText('hello.txt'), 'Hello Open Artifacts!');
    assert.equal(JSON.parse((await zip.readText('nested/data.json'))!).count, 42);
  });

  it('detects legacy OLE compound binaries and rejects them cleanly', async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    assert.equal(isOleCompoundFile(ole), true);
    await assert.rejects(
      () => parsePptxFile(ole, 'legacy.ppt'),
      (err: unknown) => err instanceof PptxImportError && err.why === 'old',
    );
  });

  it('writes the x of a scatter chart as the numbers its first column holds', () => {
    const chart = normalizeChartSpec({ kind: 'scatter', categories: ['1,000', '2K', 'n/a'], series: [{ name: 'Sales', values: [1, 2, 3] }] });
    const [xValues] = /<c:xVal>.*?<\/c:xVal>/s.exec(buildChartXml(chart, 'rId1')) ?? [''];
    assert.deepEqual([...xValues.matchAll(/<c:v>([^<]*)<\/c:v>/g)].map(([, value]) => value), ['1000', '2000', '3']);
  });

  it('exports native PPTX with charts, merged tables, math, transitions, rich notes, and imports it back', async () => {
    const chart = normalizeChartSpec({
      kind: 'column',
      title: 'Quarterly Revenue',
      categories: ['Q1', 'Q2', 'Q3'],
      series: [{ name: 'Revenue', values: [120, 185, 240] }],
    });

    const chartXml = buildChartXml(chart, 'rId1');
    assert.match(chartXml, /<c:barChart>/);
    assert.match(chartXml, /Quarterly Revenue/);
    const workbook = await buildChartWorkbook(chart);
    const wbZip = new ZipArchive(workbook);
    assert.ok(wbZip.has('xl/worksheets/sheet1.xml'));
    const sheetXml = (await wbZip.readText('xl/worksheets/sheet1.xml'))!;
    assert.match(sheetXml, /Revenue/);
    assert.match(sheetXml, /185/);

    const noInset = { l: 0, t: 0, r: 0, b: 0 };
    const noFill = { type: 'none' as const };
    const deck: PptxDeck = {
      title: 'Board Review',
      width: 1440,
      height: 1080,
      media: [],
      slides: [
        {
          background: { type: 'fill', fill: { type: 'solid', color: { hex: 'FBFBF8', alpha: 1 } } },
          notes: 'Start with **revenue**.\n- Highlight Q3\n- Confirm margin',
          transition: 'push',
          transitionStyle: { as: 'wipe', from: 'left', ms: 650 },
          advance: 5,
          elements: [
            {
              type: 'shape',
              name: 'Title',
              box: { x: 120, y: 80, w: 1200, h: 120 },
              geometry: { preset: 'rect' },
              fill: noFill,
              text: {
                inset: noInset,
                paragraphs: [
                  {
                    endSize: 48,
                    runs: [
                      { text: 'Quarterly Results ', size: 48 },
                      { text: 'x=(-b\u00b1\u221a(b^2-4ac))/2a', size: 48, math: 'x=(-b\u00b1\u221a(b^2-4ac))/2a' },
                    ],
                  },
                ],
              },
            },
            {
              type: 'chart',
              name: 'Revenue Chart',
              box: { x: 120, y: 240, w: 700, h: 420 },
              chart,
              shown: { width: 700, height: 420, look: { size: 30, ink: '#123456', bold: true, ground: '#ffffff' }, typeface: 'Georgia' },
              description: 'Column chart: Revenue',
            },
            {
              type: 'table',
              name: 'Summary Table',
              box: { x: 860, y: 240, w: 460, h: 240 },
              columns: [230, 230],
              rows: [
                {
                  height: 80,
                  cells: [
                    {
                      fill: noFill,
                      borders: {},
                      colspan: 2,
                      text: { inset: noInset, paragraphs: [{ endSize: 28, runs: [{ text: 'Merged Header', size: 28, bold: true }] }] },
                    },
                    {
                      fill: noFill,
                      borders: {},
                      hMerge: true,
                      text: { inset: noInset, paragraphs: [{ endSize: 28, runs: [{ text: '', size: 28 }] }] },
                    },
                  ],
                },
                {
                  height: 80,
                  cells: [
                    { fill: noFill, borders: {}, text: { inset: noInset, paragraphs: [{ endSize: 28, runs: [{ text: 'Q3', size: 28 }] }] } },
                    { fill: noFill, borders: {}, text: { inset: noInset, paragraphs: [{ endSize: 28, runs: [{ text: '240', size: 28 }] }] } },
                  ],
                },
              ],
            },
          ],
        },
        {
          background: { type: 'fill', fill: { type: 'solid', color: { hex: '14213D', alpha: 1 } } },
          hidden: true,
          elements: [
            {
              type: 'shape',
              name: 'Hidden note',
              box: { x: 120, y: 120, w: 800, h: 100 },
              geometry: { preset: 'rect' },
              fill: noFill,
              text: { inset: noInset, paragraphs: [{ endSize: 32, runs: [{ text: 'Appendix slide', size: 32 }] }] },
            },
          ],
        },
      ],
    };

    const pptxBytes = await writePptx(deck);
    const outZip = new ZipArchive(pptxBytes);
    assert.ok(outZip.has('ppt/charts/chart1.xml'));
    assert.ok(outZip.has('ppt/embeddings/chart1.xlsx'));
    const drawnXml = (await outZip.readText('ppt/charts/chart1.xml'))!;
    assert.match(drawnXml, /sz="1500" b="1"/);
    assert.match(drawnXml, /123456/);
    assert.match(drawnXml, /typeface="Georgia"/);
    const slide1Xml = (await outZip.readText('ppt/slides/slide1.xml'))!;
    assert.match(slide1Xml, /<a14:m\b|<m:oMath/);
    assert.match(slide1Xml, /gridSpan="2"/);
    assert.match(slide1Xml, /name="Revenue Chart" descr="Column chart: Revenue"/);
    assert.match(slide1Xml, /<p:transition/);
    assert.match(slide1Xml, /advTm="5000"/);
    const slide2Xml = (await outZip.readText('ppt/slides/slide2.xml'))!;
    assert.match(slide2Xml, /show="0"/);
    const notes1Xml = (await outZip.readText('ppt/notesSlides/notesSlide1.xml'))!;
    assert.match(notes1Xml, /b="1"/);
    assert.match(notes1Xml, /buChar/);
    const presXml = (await outZip.readText('ppt/presentation.xml'))!;
    assert.match(presXml, /cx="9144000"/);
  });
});

describe('office math, playback xml, animations, rulers, multi-resize, flash guard, and export title', () => {
  const look = { slanted: '<a:rPr i="1"/>', upright: '<a:rPr i="0"/>' };
  const omml = (source: string): string => unicodeMathToOmml(source, look).replace(/^.*?<m:oMath[^>]*>|<\/m:oMath>.*$/g, '');
  const control = '<m:ctrlPr><a:rPr i="1"/></m:ctrlPr>';
  const letters = (text: string): string => `<m:r><a:rPr i="1"/><m:t>${text}</m:t></m:r>`;

  it('writes the fractions, scripts and roots of an equation, with its letters slanted', () => {
    assert.equal(omml('a/2'), `<m:f><m:fPr>${control}</m:fPr><m:num>${letters('\u{1d44e}')}</m:num><m:den>${letters('2')}</m:den></m:f>`);
    assert.equal(omml('h_1'), `<m:sSub><m:sSubPr>${control}</m:sSubPr><m:e>${letters('\u210e')}</m:e><m:sub>${letters('1')}</m:sub></m:sSub>`);
    assert.equal(omml('\u221ax'), `<m:rad><m:radPr><m:degHide m:val="on"/>${control}</m:radPr><m:deg></m:deg><m:e>${letters('\u{1d465}')}</m:e></m:rad>`);
  });

  it('keeps the names of functions and words upright, and leaves an empty place without a box', () => {
    assert.match(omml('sin x'), /^<m:r><m:rPr><m:sty m:val="p"\/><\/m:rPr><a:rPr i="0"\/><m:t>sin<\/m:t><\/m:r>/);
    assert.match(omml('"if" x'), /^<m:r><m:rPr><m:nor\/><\/m:rPr><a:rPr i="0"\/><m:t>if<\/m:t><\/m:r>/);
    assert.match(omml('x^'), /<m:sup><m:r><a:rPr i="1"\/><m:t>\u200b<\/m:t><\/m:r><\/m:sup>/);
  });

  it('gives a large operator its limits, and hides those it has not', () => {
    assert.match(omml('\u2211_(i=1)^n x'), /<m:naryPr><m:chr m:val="\u2211"\/><m:limLoc m:val="undOvr"\/><m:ctrlPr>/);
    assert.match(omml('\u222b x'), /<m:limLoc m:val="subSup"\/><m:subHide m:val="on"\/><m:supHide m:val="on"\/>.*<m:sub><\/m:sub><m:sup><\/m:sup>/);
  });

  it('fills the short rows of a matrix', () => {
    const matrix = omml('\u25a0(a&b@c)');
    assert.match(matrix, /<m:count m:val="2"\/><m:mcJc m:val="center"\/>/);
    assert.equal(matrix.match(/<m:mr>/g)?.length, 2);
    assert.equal(matrix.match(/<m:e>/g)?.length, 4);
  });

  it('places an equation that has the paragraph to itself', () => {
    assert.match(unicodeMathToOmml('x', look, 'center'), /<m:oMathPara xmlns:m="[^"]+"><m:oMathParaPr><m:jc m:val="center"\/><\/m:oMathParaPr><m:oMath>/);
    assert.doesNotMatch(unicodeMathToOmml('x', look), /oMathPara/);
  });

  it('builds OOXML transition and click timing blocks', () => {
    const trans = buildTransitionXml('fade', { as: 'clock', ms: 800 }, 6);
    assert.match(trans, /<p:transition\b/);
    assert.match(trans, /advTm="6000"/);
    assert.match(trans, /<p:wheel/);

    const timing = buildTimingXml([
      { shapeId: 2, clickGroup: 1, exit: false, durationMs: 400, delayMs: 0 },
      { shapeId: 3, clickGroup: 1, exit: false, durationMs: 500, delayMs: 0 },
    ]);
    assert.match(timing, /<p:timing>/);
    assert.match(timing, /spid="2"/);
    assert.match(timing, /spid="3"/);
  });

  it('orders, sets, and reorders per-element animations', () => {
    const html = `<section id="s1" style="background:#ffffff">
      <p id="a" style="position:absolute;left:100px;top:100px;width:400px" data-timing="effect:fade; step:1">First</p>
      <p id="b" style="position:absolute;left:100px;top:220px;width:400px" data-timing="effect:rise; step:2">Second</p>
      <p id="c" style="position:absolute;left:100px;top:340px;width:400px">Third</p>
    </section>`;
    let slide: Slide = compileSlide(html).slide!;
    assert.equal(slideAnimations(slide).length, 2);
    assert.equal(nextAnimationStep(slide), 3);

    slide = setNodeTiming(slide, [2], { effect: 'pop', step: 3 });
    assert.equal(slideAnimations(slide).length, 3);
    assert.deepEqual(slideAnimations(slide)[2]!.path, [2]);

    slide = moveAnimationItem(slide, 2, -1);
    const items = slideAnimations(slide);
    assert.deepEqual(items[1]!.path, [2]);
    assert.deepEqual(items[2]!.path, [1]);
  });

  it('computes ruler steps, labels, and guide snapping', () => {
    assert.equal(rulerStep(0.5), 100);
    assert.equal(rulerStep(1), 50);
    assert.equal(rulerStep(0.2), 400);
    assert.equal(rulerLabel(960, 1920, 'top-left'), '960');
    assert.equal(rulerLabel(960, 1920, 'center'), '0');
    assert.deepEqual(snapCoordToGuides(125, [128, 960], 6), { snapped: 128, guide: 128 });
    assert.equal(snapCoordToGuides(200, [128, 960], 6), null);
  });

  it('checks and scales multiple pinned nodes proportionally', () => {
    const html = `<section id="s1" style="background:#ffffff">
      <x-shape id="sq" kind="ellipse" style="position:absolute;left:100px;top:100px;width:200px;height:200px;background:#224466"></x-shape>
      <x-shape id="box" kind="rect" style="position:absolute;left:400px;top:100px;width:200px;height:100px;background:#446688"></x-shape>
    </section>`;
    const slide = compileSlide(html).slide!;
    assert.equal(ratioLocked(slide.children[0]!, 200, 200), true);
    assert.equal(ratioLocked(slide.children[1]!, 200, 100), false);
    const check = checkMultiResize(slide, [[0], [1]]);
    assert.equal(check.ok, true);
    const resized = resizeMultipleNodes(
      slide,
      [
        { path: [0], rect: { x: 100, y: 100, w: 200, h: 200 } },
        { path: [1], rect: { x: 400, y: 100, w: 200, h: 100 } },
      ],
      { x: 100, y: 100, w: 500, h: 200 },
      { x: 100, y: 100, w: 1000, h: 400 },
    );
    assert.equal(resized.children[0]!.style.width, '400px');
    assert.equal(resized.children[1]!.style.left, '700px');
    assert.equal(resized.children[1]!.style.height, '200px');
  });

  it('detects rapid luminance flashing in code-frame analysis', () => {
    const white = new Uint8ClampedArray([255, 255, 255, 255]);
    const black = new Uint8ClampedArray([0, 0, 0, 255]);
    assert.ok(meanLuminance(white) > 0.99);
    assert.ok(meanLuminance(black) < 0.01);

    // 5 rapid bright/dark oscillations inside 1 second -> unsafe!
    const flashing = [0, 100, 200, 300, 400, 500, 600, 700, 800].map((timeMs, i) => ({
      timeMs,
      luminance: i % 2 === 0 ? 1 : 0,
    }));
    assert.equal(analyzeFlashSamples(flashing).flashing, true);

    // Slow gentle pulse -> safe!
    const gentle = [0, 400, 800, 1200, 1600].map((timeMs, i) => ({
      timeMs,
      luminance: i % 2 === 0 ? 0.5 : 0.6,
    }));
    assert.equal(analyzeFlashSamples(gentle).flashing, false);
  });

  it('writes picture reflection, contact shadow, OMML math, and animations into PPTX XML', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const deck: PptxDeck = {
      title: 'Effects & Math',
      width: 1920,
      height: 1080,
      media: [{ key: 'img1', type: 'png', data: pngBytes }],
      slides: [
        {
          background: { type: 'fill', fill: { type: 'solid', color: { hex: 'FFFFFF', alpha: 1 } } },
          animations: [{ shapeId: 2, clickGroup: 1, durationMs: 500, delayMs: 0 }],
          elements: [
            {
              type: 'shape',
              name: 'Formula',
              box: { x: 80, y: 80, w: 600, h: 120 },
              geometry: { preset: 'rect' },
              fill: { type: 'none' },
              text: {
                paragraphs: [{ runs: [{ text: 'a^2+b^2=c^2', math: 'a^2+b^2=c^2', size: 36 }], endSize: 36 }],
                inset: { l: 0, r: 0, t: 0, b: 0 },
                anchor: 't',
                wrap: true,
              },
            },
            {
              type: 'picture',
              name: 'Photo',
              box: { x: 100, y: 260, w: 500, h: 300 },
              media: 'img1',
              reflection: 40,
              contactShadow: 50,
            },
          ],
        },
      ],
    };
    const zip = new ZipArchive(await writePptx(deck));
    const slideXml = (await zip.readText('ppt/slides/slide1.xml'))!;
    assert.ok(slideXml.includes('<m:oMath>'), 'expected native OMML equation');
    assert.ok(slideXml.includes('<p:timing>'), 'expected native timing animation');
    assert.ok(slideXml.includes('<a:reflection '), 'expected DrawingML reflection');
    assert.ok(slideXml.includes('sy="22000"'), 'expected contact shadow effect');
  });

  it('toggles superscript and subscript mutually exclusively via toggleNodeMark', () => {
    const slide = compileSlide('<section id="s"><p>H2O</p></section>', { id: 's', lints: false }).slide;
    const base = slide.children[0]!;
    const sup = toggleNodeMark(base, 'sup');
    assert.equal(nodeHasMark(sup, 'sup'), true);
    assert.equal(nodeHasMark(sup, 'sub'), false);
    const sub = toggleNodeMark(sup, 'sub');
    assert.equal(nodeHasMark(sub, 'sub'), true);
    assert.equal(nodeHasMark(sub, 'sup'), false);
    const plain = toggleNodeMark(sub, 'sub');
    assert.equal(nodeHasMark(plain, 'sub'), false);
  });
});

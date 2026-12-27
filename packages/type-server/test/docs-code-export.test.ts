/** Code blocks the page draws (Mermaid, LaTeX, CSV, Markdown) come out of an export drawn too, not as their source. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type Block, blocksFromJson, imageInfo } from '@openartifactsai/docs-core';
import type { SendArticle } from '@openartifactsai/protocol';
import { exportArticle, makeArticlePictures } from '../src/docs/article.ts';
import { findChrome, launchChrome } from '../src/docs/chrome.ts';
import { type ExportFormat, exportFile } from '../src/docs/export.ts';
import { docDirOf, DocStore } from '../src/docs/store.ts';
import { readZip } from '../src/unzip.ts';

const owner = { id: 'owner', name: 'Owner' };
const tab = '01cf13d2-7791';
const built = existsSync(fileURLToPath(new URL('../../../dist/server/editors/docs/draw.html', import.meta.url)));
const noDrawing = !findChrome() ? 'no Chrome here (set OPEN_ARTIFACTS_CHROME)' : !built ? 'the Docs editor is not built (npm run build)' : false;

const FLOW = 'flowchart LR\n  A[Draft] -->|sent| B{Fine?}\n  B --> C[Published]';
const FORMULA = String.raw`E = mc^2 \tag{1}`;
const TABLE = 'Region,Orders,Note\nNorth,1200,"up, a lot"\nSouth,860,';
const NOTES = '# This week\n- **Faster** start\n- [x] Done `v2`\n\n3. Third\n4. Fourth\n\n> Next week.\n\n| Part | State |\n|:---|---:|\n| Web | *open* |\n\nSee [the plan](https://example.com/plan).';

const code = (language: string, text: string) => ({ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] });

function docOf(t: TestContext, content: unknown[]): DocStore {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-code-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let taken = 0;
  const blocks: Block[] = blocksFromJson(content, { take: () => `m.${++taken}` });
  DocStore.create(docDirOf(root), 'Code', () => [{ id: tab, name: 'Code', blocks }]);
  return DocStore.open(docDirOf(root));
}

async function exported(store: DocStore, format: ExportFormat, allowBrowser = true) {
  const file = await exportFile(store, owner, { format, paper: 'a4' }, allowBrowser);
  return { ...file, text: file.bytes.toString() };
}

function wordOf(bytes: Buffer) {
  const zip = readZip(bytes, 32 * 1024 * 1024);
  const body = zip.get('word/document.xml')!().toString();
  const pictures = [...zip.keys()].filter(name => name.startsWith('word/media/')).map(name => ({ name, bytes: zip.get(name)!() }));
  return { body, pictures, numbering: zip.get('word/numbering.xml')!().toString() };
}

const wordsOf = (xml: string) => xml.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

test('a CSV block is a table and a Markdown block is formatted in the print page, with no browser to draw them', async t => {
  const { text, notes } = await exported(docOf(t, [code('csv', TABLE), code('md', NOTES)]), 'html', false);
  assert.match(text, /<th>Region<\/th><th>Orders<\/th><th>Note<\/th>/);
  assert.match(text, /<td>North<\/td><td>1200<\/td><td>up, a lot<\/td>/);
  assert.match(text, /<li><strong>Faster<\/strong> start<\/li>/);
  assert.match(text, /<ol start="3"><li>Third<\/li>/);
  assert.match(text, /<blockquote>Next week\.<\/blockquote>/);
  assert.match(text, /<a href="https:\/\/example\.com\/plan"[^>]*>the plan<\/a>/);
  assert.doesNotMatch(text, /# This week|\*\*Faster|\|:---/);
  // A heading in a preview is no heading of the doc: it stays out of the PDF's outline.
  assert.doesNotMatch(text.slice(text.indexOf('<body>')), /<h\d/);
  assert.deepEqual(notes, []);
});

test('a CSV block is a real table in Word, its first row the header, and a Markdown block is formatted text', async t => {
  const { bytes, notes } = await exported(docOf(t, [code('csv', TABLE), code('markdown', NOTES)]), 'docx', false);
  const { body, numbering } = wordOf(bytes);
  assert.equal((body.match(/<w:tbl>/g) ?? []).length, 2);
  assert.match(body, /<w:tr><w:trPr><w:tblHeader\/><\/w:trPr>.*?Region.*?Orders.*?Note.*?<\/w:tr>/);
  assert.match(wordsOf(body), /\|North\|1200\|up, a lot\|South\|860\|/);
  assert.match(body, /<w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t xml:space="preserve">Faster<\/w:t>/);
  assert.match(body, /<w:rStyle w:val="CodeChar"\/><\/w:rPr><w:t xml:space="preserve">v2</);
  assert.match(body, /<w:pStyle w:val="Quote"\/>.*?Next week\./);
  assert.match(numbering, /<w:startOverride w:val="3"\/>/);
  assert.match(body, /<w:jc w:val="right"\/>.*?<w:i\/><w:iCs\/><\/w:rPr><w:t xml:space="preserve">open</);
  assert.match(body, /<w:hyperlink r:id="rId4"[^>]*>.*?the plan/);
  // Its headings are words of the preview, not of the doc's outline.
  assert.doesNotMatch(body, /w:val="Heading|# This week|\*\*Faster|w:val="Code"/);
  assert.deepEqual(notes, []);
});

test('diagrams and formulas are drawn in the print page, and a source that can’t be drawn stays as it is written', { skip: noDrawing, timeout: 120_000 }, async t => {
  const wrong = [code('mermaid', 'flowchart LR\n  A[open --> B'), code('latex', String.raw`\frac{1}{2`)];
  const inList = { type: 'list', attrs: { kind: 'bullet' }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Then:' }] }, code('mmd', 'flowchart TD\n  X --> Y')] }] };
  const { text, notes } = await exported(docOf(t, [code('mermaid', FLOW), code('tex', FORMULA), ...wrong, code('mermaid', '  '), inList]), 'html');
  const body = text.slice(text.indexOf('<body>'));
  assert.equal((body.match(/<svg[^>]* id="/g) ?? []).length, 2);
  assert.match(body, /<figure[^>]*><svg.*?Draft.*?Published.*?<\/svg><\/figure>/s);
  assert.match(body, /<li><p>Then:<\/p><figure/);
  assert.match(body, /class="katex-display"/);
  assert.match(body, /<pre><code>flowchart LR\n {2}A\[open --&gt; B<\/code><\/pre>/);
  assert.ok(body.includes(String.raw`<pre><code>\frac{1}{2</code></pre>`));
  assert.doesNotMatch(body, /flowchart LR\n {2}A\[Draft|data-draw/);
  // All it takes to show them is in the file, and nothing in it runs or loads.
  assert.match(text, /@font-face ?\{[^}]*KaTeX_Main[^}]*url\("?data:font\/woff2;base64,/);
  assert.doesNotMatch(text, /url\((?!"?(?:data:|#))|<script|https?:\/\/(?!www\.w3\.org)/);
  assert.deepEqual(notes, []);
});

test('a formula much wider than the page goes over several lines, its number inside with it', { skip: noDrawing, timeout: 120_000 }, async t => {
  const terms = Array.from({ length: 24 }, (_, at) => String.raw`\frac{a_{${at}}}{${at}!}`).join(' + ');
  const store = docOf(t, [code('latex', String.raw`f(x) = ${terms} \tag{7}`), code('latex', 'a = b'), code('latex', String.raw`\left( ${terms} \right)`)]);
  const file = join(mkdtempSync(join(tmpdir(), 'open-artifacts-docs-wide-')), 'wide.html');
  t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
  writeFileSync(file, (await exported(store, 'html')).bytes);
  const browser = await launchChrome(findChrome()!);
  try {
    const page = await browser.page();
    await page.navigate(pathToFileURL(file).href);
    const seen = await page.evaluate<{ lines: number; apart: boolean; inside: boolean; size: number; whole: boolean }>(`(() => {
      const [wide, plain, whole] = document.querySelectorAll('.formula');
      const boxes = [...wide.querySelectorAll('.katex-html > .base')].map(base => base.getBoundingClientRect());
      const tops = [...new Set(boxes.map(box => Math.round(box.bottom)))].sort((a, b) => a - b);
      const card = wide.getBoundingClientRect(), tag = wide.querySelector('.tag').getBoundingClientRect();
      const within = box => box.left >= card.left && box.right <= card.right + 1 && box.top >= card.top && box.bottom <= card.bottom;
      const ink = [...wide.querySelectorAll('.mfrac')].map(part => part.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const rows = ink.reduce((all, box) => { const row = all.at(-1); if (row && Math.abs(row.top - box.top) < 4) row.bottom = Math.max(row.bottom, box.bottom); else all.push({ top: box.top, bottom: box.bottom }); return all; }, []);
      const one = whole.querySelector('.katex-html > .base').getBoundingClientRect(), its = whole.getBoundingClientRect();
      return { whole: one.left >= its.left && one.right <= its.right, lines: rows.length, apart: rows.every((row, at) => !at || row.top >= rows[at - 1].bottom), inside: [...boxes, tag].every(within), size: parseFloat(getComputedStyle(wide.querySelector('.katex')).fontSize) / parseFloat(getComputedStyle(plain.querySelector('.katex')).fontSize) };
    })()`);
    assert.ok(seen.lines > 1, `on ${seen.lines} line`);
    assert.ok(seen.apart, 'the lines run into each other');
    assert.ok(seen.inside, 'something of it lies outside its card');
    assert.ok(seen.whole, 'one with no place to break lies outside its card');
    assert.ok(seen.size > 0.7, `set at ${seen.size} of its size`);
  } finally {
    await browser.close();
  }
});

test('Word gets diagrams and formulas as sharp pictures no wider than the page', { skip: noDrawing, timeout: 120_000 }, async t => {
  const wide = `flowchart LR\n${Array.from({ length: 14 }, (_, at) => `  n${at}[Step number ${at}] --> n${at + 1}[Step number ${at + 1}]`).join('\n')}`;
  const { bytes, notes } = await exported(docOf(t, [code('mermaid', FLOW), code('latex', FORMULA), code('mermaid', wide), code('latex', String.raw`\frac{1}{2`)]), 'docx');
  const { body, pictures } = wordOf(bytes);
  assert.equal(pictures.length, 3);
  const extents = [...body.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map(([, cx, cy]) => ({ cx: Number(cx), cy: Number(cy) }));
  assert.equal(extents.length, 3);
  const page = (11906 - 2 * 1440) * 635;
  for (const [at, { bytes: png }] of pictures.entries()) {
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const { cx, cy } = extents[at]!;
    assert.ok(cx > 0 && cx <= page, `picture ${at} is ${cx} wide on a page of ${page}`);
    assert.ok(Math.abs((w * cy) / (h * cx) - 1) < 0.02, `picture ${at} is ${w} x ${h}, shown ${cx} x ${cy}`);
    // 914400 to an inch: two pixels or more for each one of the page.
    assert.ok(w / (cx / 9525) >= 2, `picture ${at} has ${w} pixels for ${cx / 9525}`);
  }
  assert.ok(extents[1]!.cx > page * 0.9, `the numbered formula is ${extents[1]!.cx} wide, not its whole line`);
  assert.equal(extents[2]!.cx, page);
  assert.match(body, /descr="E = mc\^2 \\tag\{1\}"/);
  assert.match(wordsOf(body), /\\frac\{1\}\{2/);
  assert.doesNotMatch(wordsOf(body), /flowchart LR/);
  assert.deepEqual(notes, []);
});

test('a PDF shows diagrams and formulas drawn', { skip: noDrawing, timeout: 120_000 }, async t => {
  const plain = await exported(docOf(t, [code('python', FLOW), code('python', FORMULA)]), 'pdf');
  const drawn = await exported(docOf(t, [code('mermaid', FLOW), code('latex', FORMULA)]), 'pdf');
  assert.equal(drawn.pages, 1);
  assert.match(drawn.bytes.toString('latin1'), /KaTeX_Math/);
  assert.doesNotMatch(plain.bytes.toString('latin1'), /KaTeX_Math/);
  assert.deepEqual(drawn.notes, []);
});

test('with no browser to draw in, diagrams and formulas stay as their source, and the notes say how many', async t => {
  const store = docOf(t, [code('mermaid', FLOW), code('latex', FORMULA), code('mermaid', 'pie\n "A" : 1'), code('mermaid', '')]);
  for (const format of ['html', 'docx'] as const) {
    const { bytes, notes } = await exported(store, format, false);
    const said = format === 'html' ? bytes.toString() : wordsOf(wordOf(bytes).body);
    assert.match(said, /flowchart LR/);
    assert.match(said, /E = mc\^2/);
    assert.deepEqual(notes, [
      { code: 'kept_as_text', what: 'diagram (its source)', count: 2 },
      { code: 'kept_as_text', what: 'formula (its source)', count: 1 },
    ]);
  }
});

const FOR_WECHAT = { links: 'notes', pictures: { types: ['image/png', 'image/jpeg'], maxBytes: 1_000_000, maxWidth: 2160 } } as const;

async function articleOf(t: TestContext, store: DocStore, allowBrowser = true): Promise<{ made: SendArticle; out: string }> {
  const out = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-code-article-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return { made: await exportArticle(store, owner, { links: FOR_WECHAT.links, pictures: { ...FOR_WECHAT.pictures, types: [...FOR_WECHAT.pictures.types] } }, out, { allowBrowser }), out };
}

test('an article for another editor has a picture of each diagram and formula, at the size of the words around it', { skip: noDrawing, timeout: 120_000 }, async t => {
  const store = docOf(t, [code('tex', String.raw`\int_0^1 x\,dx`), code('mermaid', FLOW), code('csv', TABLE), code('mermaid', 'flowchart LR\n  A[Draft --> B'), code('latex', FORMULA), code('mmd', FLOW)]);
  const { made, out } = await articleOf(t, store);
  assert.deepEqual(made.notes, []);
  assert.deepEqual(made.pictures.map(({ name, mime, formula }) => [name, mime, formula]), [['p1', 'image/png', true], ['p2', 'image/png', undefined], ['p3', 'image/png', true]]);
  assert.match(made.html, /<table/);
  assert.equal([...made.html.matchAll(/<img /g)].length, 4, 'a diagram shown twice is one picture');
  assert.equal([...made.html.matchAll(/<pre/g)].length, 1, 'the source that can\u2019t be drawn stays as it is written');
  const shown = [...made.html.matchAll(/<img src="oa-picture:(p\d)"[^>]*width:(\d+)px/g)].map(([, name, width]) => ({ name, width: Number(width) }));
  const [integral, flow, numbered] = made.pictures.map(picture => {
    const { width, height } = imageInfo(readFileSync(join(out, picture.file)))!;
    assert.deepEqual([picture.w, picture.h], [width, height]);
    const { width: across } = shown.find(({ name }) => name === picture.name)!;
    assert.ok(width! >= across * 2.9, `${picture.name}: ${width} pixels for ${across}`);
    return { across, tall: (height! / width!) * across };
  });
  // A formula with a number takes its line, so that the number stands at its end; one without is as wide as it is.
  assert.ok(numbered!.across > 450 && numbered!.across < 500 && numbered!.tall < 60, JSON.stringify(numbered));
  assert.ok(integral!.across > 40 && integral!.across < 140 && integral!.tall < 80, JSON.stringify(integral));
  assert.ok(flow!.across > 250, JSON.stringify(flow));
});

test('without a browser an article keeps the source of its diagrams and formulas, and says so', async t => {
  const { made } = await articleOf(t, docOf(t, [code('mermaid', FLOW), code('latex', FORMULA), code('markdown', NOTES)]), false);
  assert.deepEqual(made.pictures, []);
  assert.deepEqual(made.notes, [{ code: 'kept_as_text', what: 'diagram (its source)', count: 1 }, { code: 'kept_as_text', what: 'formula (its source)', count: 1 }]);
  assert.match(made.html, /flowchart LR/);
  assert.match(made.html, /<strong>Faster<\/strong>/);
});

test('a copy on the web carries the pictures of its diagrams and formulas, each made once', { skip: noDrawing, timeout: 120_000 }, async t => {
  const store = docOf(t, [code('mermaid', FLOW), code('latex', FORMULA)]);
  const folder = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-code-kept-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const first = await makeArticlePictures(store, owner, undefined, folder);
  assert.deepEqual(first.map(({ mime, alt }) => [mime, alt]), [['image/png', 'Mermaid diagram'], ['image/png', FORMULA]]);
  for (const { file, w } of first) assert.equal(imageInfo(readFileSync(join(folder, file)))!.width, w);
  assert.deepEqual(await makeArticlePictures(store, owner, undefined, folder, { allowBrowser: false }), first);
});

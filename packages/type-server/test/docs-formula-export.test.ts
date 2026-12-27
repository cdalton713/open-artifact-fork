/** Formulas in a line of text come out of an export drawn, in their line, as they are on the page. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { imageInfo, parseMarkdown } from '@openartifactsai/docs-core';
import { exportArticle } from '../src/docs/article.ts';
import { findChrome } from '../src/docs/chrome.ts';
import { type ExportFormat, exportFile } from '../src/docs/export.ts';
import { docDirOf, DocStore } from '../src/docs/store.ts';
import { readZip } from '../src/unzip.ts';

const owner = { id: 'owner', name: 'Owner' };
const built = existsSync(fileURLToPath(new URL('../../../dist/server/editors/docs/draw.html', import.meta.url)));
const noDrawing = !findChrome() ? 'no Chrome here (set OPEN_ARTIFACTS_CHROME)' : !built ? 'the Docs editor is not built (npm run build)' : false;

function docOf(t: TestContext, markdown: string): DocStore {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-formula-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let taken = 0;
  DocStore.create(docDirOf(root), 'Formulas', () => [{ id: '01cf13d2-7791', name: 'Formulas', blocks: parseMarkdown(markdown, { take: () => `m.${++taken}` }) }]);
  return DocStore.open(docDirOf(root));
}

const exported = async (store: DocStore, format: ExportFormat, allowBrowser = true) => {
  const { bytes, notes } = await exportFile(store, owner, { format, paper: 'a4' }, allowBrowser);
  return { bytes, notes, text: bytes.toString() };
};
const bodyOf = (html: string) => html.slice(html.indexOf('<body>'));

/** The pictures in a Word file's text, in order: their size in points, how far down they are set, what they say they are. */
function picturesIn(bytes: Buffer) {
  const zip = readZip(bytes, 32 * 1024 * 1024);
  const body = zip.get('word/document.xml')!().toString();
  const found = [...body.matchAll(/<w:r>(?:<w:rPr><w:position w:val="(-?\d+)"\/><\/w:rPr>)?<w:drawing>.*?<wp:extent cx="(\d+)" cy="(\d+)"\/>.*?descr="([^"]*)".*?r:embed="([^"]*)"/g)];
  const files = [...zip.keys()].filter(name => name.startsWith('word/media/'));
  return { body, files, pictures: found.map(([, position, cx, cy, alt, image]) => ({ alt, image, lowered: -Number(position ?? 0) / 2, width: Number(cx) / 12700, height: Number(cy) / 12700 })) };
}

test('formulas stand in their line in the print page, and a PDF has them as letters', { skip: noDrawing, timeout: 120_000 }, async t => {
  const store = docOf(t, 'Energy $E = mc^2$ and ~~$x_1$~~, $\\nope{x}$, `$y$`, $5 or $6.');
  const [html, pdf] = await Promise.all([exported(store, 'html'), exported(store, 'pdf')]);
  const body = bodyOf(html.text);
  assert.equal((body.match(/<span class="line-formula">/g) ?? []).length, 2);
  assert.match(body, /<p>Energy <span class="line-formula"><span class="katex">/);
  assert.match(body, /<s><span class="line-formula">/);
  assert.match(body, /, <code>\\nope\{x\}<\/code>, <code>\$y\$<\/code>, \$5 or \$6\./);
  assert.doesNotMatch(body, /data-draw/);
  assert.match(html.text, /@font-face ?\{[^}]*KaTeX_Math[^}]*url\("?data:font\/woff2;base64,/);
  assert.match(pdf.bytes.toString('latin1'), /KaTeX_Math/);
  assert.deepEqual([html.notes, pdf.notes], [[], []]);
});

test('Word has a picture of each formula, set as deep as it reaches below the line and as large as its text', { skip: noDrawing, timeout: 120_000 }, async t => {
  const long = Array.from({ length: 40 }, (_, at) => `x_{${at}}`).join(' + ');
  const store = docOf(t, `# About $x^2$\n\nThe square $x^2$, twice $x^2$, half $\\frac{x}{2}$, in a [link $x^2$](https://example.com), all of it $${long}$.`);
  const { bytes, notes } = await exported(store, 'docx');
  const { body, files, pictures } = picturesIn(bytes);
  assert.deepEqual(pictures.slice(0, 5).map(({ alt }) => alt), ['x^2', 'x^2', 'x^2', '\\frac{x}{2}', 'x^2']);
  const [heading, first, second, half, linked, wide] = pictures;
  assert.equal(first!.image, second!.image, 'one picture serves the same formula twice');
  assert.notEqual(first!.image, linked!.image, 'a link has its own colour');
  assert.match(body, /<w:hyperlink [^>]*><w:r>.*?link .*?<\/w:r><w:r>(?:<w:rPr><w:position[^>]*><\/w:rPr>)?<w:drawing>.*?<\/w:hyperlink>/);
  assert.equal(files.length, 4);
  assert.ok(Math.abs(heading!.width / first!.width - 16 / 11) < 0.02, `${heading!.width} beside ${first!.width}`);
  assert.ok(first!.height < 14 && first!.lowered <= 1, JSON.stringify(first));
  assert.ok(half!.lowered > 3 && half!.lowered < half!.height / 2, JSON.stringify(half));
  assert.ok(wide!.width < 452 && wide!.width > 440, JSON.stringify(wide));
  assert.deepEqual(notes, []);
});

test('with no browser to draw in, formulas stay as their source, and the notes say how many', async t => {
  const store = docOf(t, 'One $a^2$ and two $b^2$.');
  for (const format of ['html', 'docx'] as const) {
    const { bytes, text, notes } = await exported(store, format, false);
    if (format === 'html') assert.match(bodyOf(text), /<code>a\^2<\/code>/);
    else assert.match(picturesIn(bytes).body, /<w:rStyle w:val="CodeChar"\/><\/w:rPr><w:t xml:space="preserve">a\^2</);
    assert.deepEqual(notes, [{ code: 'kept_as_text', what: 'formula (its source)', count: 2 }]);
  }
});

test('a formula partly bold is still one formula', async t => {
  const store = docOf(t, 'So $\\frac{a}{b}$.');
  const [id] = store.tabIds();
  const [paragraph] = store.doc(id!).blocks;
  paragraph!.inline!.slice(5, 9).forEach(item => (item.marks = { ...item.marks, bold: true }));
  const { text } = await exported(store, 'html', false);
  assert.match(bodyOf(text), /<p>So <span data-draw="latex-inline"><code>\\frac\{a\}\{b\}<\/code><\/span>\.<\/p>/);
});

test('an article for another editor has a picture of each formula, in its line and on the line its words stand on', { skip: noDrawing, timeout: 120_000 }, async t => {
  const out = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-formula-article-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const made = await exportArticle(docOf(t, '## Of $x$\n\nHalf is $\\frac{1}{2}$, and $x$ is not $\\nope{x}$.'), owner, { links: 'notes', pictures: { types: ['image/png'] } }, out);
  assert.deepEqual(made.notes, []);
  assert.deepEqual(made.pictures.map(({ alt, mime, formula }) => [alt, mime, formula]), [['x', 'image/png', true], ['\\frac{1}{2}', 'image/png', true]]);
  const shown = [...made.html.matchAll(/<img src="oa-picture:(p\d)"[^>]*width:([\d.]+)em;vertical-align:(-?[\d.]+)em"/g)].map(([, name, width, up]) => ({ name, width: Number(width), below: -Number(up) }));
  assert.deepEqual(shown.map(({ name }) => name), ['p1', 'p2', 'p1'], made.html);
  assert.match(made.html, /<code[^>]*>\\nope\{x\}<\/code>/);
  const [x, half] = shown;
  assert.ok(x!.width > 0.5 && x!.width < 1 && x!.below < 0.15, JSON.stringify(x));
  assert.ok(half!.below > 0.3 && half!.below < 0.8, JSON.stringify(half));
  for (const { name, file } of made.pictures) {
    const across = shown.find(each => each.name === name)!.width * 16;
    assert.ok(imageInfo(readFileSync(join(out, file)))!.width! >= across * 3.9, `${name} is not sharp`);
  }
});

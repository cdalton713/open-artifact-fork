/**
 * Diagrams and formulas for a file, drawn in the person's Chrome by the editor's own page for it (docs-editor's
 * src/code/draw-page.ts): in place in a print page, or as pictures for Word and for an article. Without a Chrome, or where a drawing fails,
 * the file has their source instead, which the export's notes say.
 *
 * What is drawn comes from a doc, which may be anyone's: the page is served to the browser from here, under an address
 * that leads nowhere, and every other request it makes fails.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Block, type DrawnCode, type DrawnKind, drawnScale, type DrawnPage, isDrawn, leftToDraw, type LineLook, type LineSheet, liveKind, pageToDraw, placeDrawings, walk } from '@openartifactsai/docs-core';
import { readPageFile } from '../page-files.ts';
import { type Browser, findChrome, launchChrome, oneAtATime, type Page, within } from './chrome.ts';

const PAGE = 'draw.html';
const ORIGIN = 'https://drawing.invalid';
/** Its scripts and fonts are its own; nothing else runs or loads. */
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src data:";
const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
/** Wide enough for the print page as a screen shows it, whose text is as wide as on paper. */
const VIEW = { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false };
const DRAW_TIMEOUT_MS = 60_000;
/** Fewer pixels than this in a picture's width or height, and there is nothing to see. */
const SMALLEST = 1;

/** The built Docs editor: beside the bundle, or in a checkout's build. */
function editorDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [path.join(here, 'editors/docs'), path.resolve(here, '../../../../dist/server/editors/docs')].find(dir => existsSync(path.join(dir, PAGE))) ?? null;
}

/** The Chrome to draw in; null when there is none, or no page to draw on. */
const chromeToDraw = (): string | null => (editorDir() ? findChrome() : null);

/** A file of the built editor by the address the page asks for it at; null for anything else. */
async function fileFor(dir: string, address: string): Promise<{ type: string; body: Buffer } | null> {
  const { origin, pathname } = new URL(address);
  const name = pathname.slice(1);
  const type = TYPES[path.posix.extname(name)];
  if (origin !== ORIGIN || !type || !/^(?:assets\/)?[\w.-]+$/.test(name)) return null;
  return readPageFile(path.resolve(dir, '../..'), `editors/docs/${name}`).then(body => ({ type, body }), () => null);
}

async function openDrawingPage(browser: Browser): Promise<Page> {
  const dir = editorDir();
  if (!dir) throw new Error('The page to draw on is not built.');
  const page = await browser.page();
  page.onEvent('Fetch.requestPaused', ({ requestId, request }) => {
    void (async () => {
      const file = await fileFor(dir, (request as { url: string }).url).catch(() => null);
      if (!file) return page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      const responseHeaders = [['content-type', file.type], ['content-security-policy', POLICY]].map(([name, value]) => ({ name, value }));
      return page.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders, body: file.body.toString('base64') });
    })().catch(() => undefined);
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await page.send('Emulation.setDeviceMetricsOverride', VIEW);
  await page.navigate(`${ORIGIN}/${PAGE}`);
  return page;
}

const drawOn = (page: Page, html: string): Promise<DrawnPage> => page.evaluate<DrawnPage>(`window.exportDrawing.draw(${JSON.stringify(pageToDraw(html))})`);

/** The print page with its diagrams and formulas drawn; as it was where that fails. */
export async function drawnPage(html: string, browser: Browser): Promise<string> {
  if (!leftToDraw(html).length) return html;
  try {
    return placeDrawings(html, await within(openDrawingPage(browser).then(page => drawOn(page, html)), DRAW_TIMEOUT_MS, 'drawing'));
  } catch {
    return html;
  }
}

/** As {@link drawnPage}, in a Chrome of its own: started only when there is something to draw. */
export async function drawnInChrome(html: string): Promise<string> {
  const chrome = leftToDraw(html).length ? chromeToDraw() : null;
  if (!chrome) return html;
  return oneAtATime(async () => {
    const browser = await launchChrome(chrome);
    try {
      return await drawnPage(html, browser);
    } finally {
      await browser.close();
    }
  }).catch(() => html);
}

/** What to take a picture of: a block, by its id, or a formula in a line of text. */
export type ToPicture = { id: string; source: string } & ({ kind: DrawnKind } | { kind: 'latex-inline'; look: LineLook });

/** A diagram or formula as a picture, with the size it has on the page. */
export interface CodePicture extends DrawnCode {
  png: Buffer;
}

/** What became of each diagram and formula, by its id: its picture, or `broken` for one that can't be drawn. */
export type CodePictures = ReadonlyMap<string, CodePicture | 'broken'>;

/** The diagrams and formulas among `blocks`, each with its source. */
export function codeToDraw(blocks: Iterable<Block>, sourceOf: (block: Block) => string): ToPicture[] {
  const found: ToPicture[] = [];
  for (const { block } of walk([...blocks])) {
    const kind = block.type === 'codeBlock' ? liveKind(block.attrs?.language) : null;
    if (!isDrawn(kind)) continue;
    const source = sourceOf(block);
    if (source.trim()) found.push({ id: block.id, kind, source });
  }
  return found;
}

/** The top left of the page as a PNG, in base64. */
const pictureOf = async (page: Page, width: number, height: number, scale: number): Promise<string> =>
  String((await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale } })).data);

/** The formulas in lines of text, by their place among what was to be drawn. */
async function* lineFormulas(page: Page): AsyncGenerator<[number, CodePicture]> {
  for (;;) {
    const sheet = await page.evaluate<LineSheet | null>('window.exportDrawing.nextLines()');
    if (!sheet) return;
    const cuts = await page.evaluate<string[]>(`window.exportDrawing.cut(${JSON.stringify(await pictureOf(page, sheet.width, sheet.height, sheet.scale))})`);
    for (const [index, { at, ...drawn }] of sheet.formulas.entries()) yield [at, { ...drawn, png: Buffer.from(cuts[index]!, 'base64') }];
  }
}

/**
 * A picture of each diagram and formula of `html`, a page with nothing else on it, by their names in `ids`, in order.
 * Sharp when printed or opened large (`drawnScale`). What was made before a failure is kept.
 */
export async function codePictures(html: string, ids: readonly string[]): Promise<CodePictures> {
  const pictures = new Map<string, CodePicture | 'broken'>();
  const chrome = ids.length ? chromeToDraw() : null;
  if (!chrome) return pictures;
  const take = async (browser: Browser) => {
    const page = await openDrawingPage(browser);
    const { blocks } = await drawOn(page, html);
    for (const [at, id] of ids.entries()) {
      const state = blocks[at]?.state;
      if (state === 'broken') pictures.set(id, 'broken');
      if (state !== 'drawn') continue;
      const drawn = await page.evaluate<DrawnCode | null>(`window.exportDrawing.show(${at})`);
      if (!drawn || drawn.width < SMALLEST || drawn.height < SMALLEST) continue;
      const png = await pictureOf(page, drawn.width, drawn.height, drawnScale(drawn.width, drawn.height));
      pictures.set(id, { ...drawn, png: Buffer.from(png, 'base64') });
    }
    for await (const [at, picture] of lineFormulas(page)) pictures.set(ids[at]!, picture);
  };
  await oneAtATime(async () => {
    const browser = await launchChrome(chrome);
    try {
      await within(take(browser), DRAW_TIMEOUT_MS, 'drawing');
    } finally {
      await browser.close();
    }
  }).catch(() => undefined);
  return pictures;
}

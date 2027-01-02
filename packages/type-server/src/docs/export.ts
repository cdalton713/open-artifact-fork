/**
 * A doc, or one tab of it, as a file: markdown, Word, PDF or the print page. The page's export route and the CLI's
 * `export` both end up here.
 */
import path from 'node:path';
import { committed, type DocFont, type ExportNote, ExportNotes, ExportRefusal, type ExportSource, footnotesForPrint, isDocFont, languageOf, linkAnchors, noteLeft, openingHeading, type Paper, plainTextFile, sanitizeDocTheme } from '@openartifactsai/docs-core';
import { readDocBlob } from './blobs.ts';
import { publishedVisuals } from './export-visuals.ts';
import { type DocPerson, exportMarkdown } from './calls.ts';
import { DOCX_MIME, renderDocx } from './docx.ts';
import { drawnInChrome } from './draw.ts';
import { markdownPictures, zipWithPictures } from './markdown-pictures.ts';
import { printHtml, renderPdf } from './print.ts';
import { stillsOf } from './stills.ts';
import { type DocStore, StoreError } from './store.ts';

export { ExportRefusal } from '@openartifactsai/docs-core';
export type { ExportNote, Paper } from '@openartifactsai/docs-core';

export const EXPORT_FORMATS = ['markdown', 'docx', 'pdf', 'html', 'text'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const isExportFormat = (value: unknown): value is ExportFormat => EXPORT_FORMATS.includes(value as ExportFormat);
export const isPaper = (value: unknown): value is Paper => value === 'a4' || value === 'letter';

const EXTENSION: Record<ExportFormat, string> = { markdown: 'md', docx: 'docx', pdf: 'pdf', html: 'html', text: 'txt' };
const MIME: Record<ExportFormat, string> = { markdown: 'text/markdown; charset=utf-8', docx: DOCX_MIME, pdf: 'application/pdf', html: 'text/html; charset=utf-8', text: 'text/plain; charset=utf-8' };

export function formatOfFile(file: string): ExportFormat | undefined {
  const extension = /\.([a-z]+)$/i.exec(file)?.[1]?.toLowerCase();
  if (extension === 'markdown') return 'markdown';
  return EXPORT_FORMATS.find(format => EXTENSION[format] === extension);
}

/** The paper this computer's region uses: the US and Canada print on letter, the rest of the world on A4. */
export function defaultPaper(): Paper {
  const locale = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale);
  const region = locale.region ?? locale.maximize().region;
  return region === 'US' || region === 'CA' ? 'letter' : 'a4';
}

export interface ExportRequest {
  format: ExportFormat;
  /** A tab by id, content node or name; the whole doc when absent. */
  tab?: string | undefined;
  paper?: Paper | undefined;
  /**
   * Markdown to save outside the doc: with its pictures in files beside it, a zip when there are any (true), or with
   * their words alone (false). Absent: the text as the doc's folder reads it, each picture its `blob/<id>`.
   */
  pictures?: boolean | undefined;
}

export interface ExportFile {
  format: ExportFormat;
  /** Its name: the doc's, with the tab's when one tab of several is exported. */
  name: string;
  mime: string;
  bytes: Buffer;
  notes: ExportNote[];
  pages?: number;
}

function refusalOf(error: unknown): ExportRefusal {
  return new ExportRefusal('no_node', (error as Error).message, 404);
}

const fontOf = (value: unknown, fallback: DocFont): DocFont => (isDocFont(value) ? value : fallback);

function sourceOf(store: DocStore, person: DocPerson, tabId: string | undefined, paper: Paper, title: string, forPrint = true): ExportSource {
  const ids = tabId ? [tabId] : store.tabIds();
  // An export is the doc as it reads now: open suggestions are not in it until the person accepts them.
  const { tabs, anchors } = linkAnchors(ids.map(id => ({ id, name: store.tab(id).name, blocks: forPrint ? footnotesForPrint(committed(store.doc(id)).blocks) : committed(store.doc(id)).blocks })));
  const display = store.manifest.display ?? {};
  return {
    title,
    rev: Math.max(...ids.map(id => store.doc(id).rev)),
    paper,
    tabs,
    anchors,
    enums: Object.fromEntries(Object.entries(store.manifest.enums).map(([id, def]) => [id, def.options.map(option => option.name)])),
    names: { [person.id]: person.name },
    visual: publishedVisuals(store),
    // The doc is the artifact's `doc/` folder; its images are the artifact's uploads.
    blob: ref => readDocBlob(path.dirname(store.root), ref),
    refs: Object.fromEntries(store.tabIds().map(id => [`file/${id}`, store.tab(id).name])),
    fonts: { headings: fontOf(display.headingFont, 'serif'), text: fontOf(display.textFont, 'sans') },
    theme: sanitizeDocTheme(display.theme),
    language: languageOf(tabs),
  };
}

const docNameOf = (store: DocStore): string => store.manifest.name.trim() || 'Untitled';
/** A file's title for one tab of several: the doc's name, then the tab's. */
const tabTitleOf = (store: DocStore, tabId: string): string => `${docNameOf(store)} - ${store.tab(tabId).name}`;

function tabIdOf(store: DocStore, tab: string | undefined): string | undefined {
  try {
    return tab ? store.findTab(tab) : undefined;
  } catch (error) {
    if (error instanceof StoreError) throw refusalOf(error);
    throw error;
  }
}

/**
 * What an article reads, and what its first heading may say to be the title over again. Its title is the doc's name;
 * for one tab of several, the heading that tab opens with, which is the tab's own title, else both names.
 */
export function articleSourceOf(store: DocStore, person: DocPerson, tab: string | undefined, given?: string): { source: ExportSource; names: string[] } {
  const tabId = tabIdOf(store, tab);
  const several = store.tabIds().length > 1;
  const names = [docNameOf(store), ...(tabId ? [store.tab(tabId).name, tabTitleOf(store, tabId)] : [])];
  const heading = tabId && several ? openingHeading(committed(store.doc(tabId)).blocks) : '';
  const title = given?.trim() || (tabId && several ? heading || tabTitleOf(store, tabId) : docNameOf(store));
  return { source: sourceOf(store, person, tabId, defaultPaper(), title, false), names: heading ? [...names, heading] : names };
}

export async function exportFile(store: DocStore, person: DocPerson, request: ExportRequest, allowBrowser = true): Promise<ExportFile> {
  const tabId = tabIdOf(store, request.tab);
  const title = tabId && store.tabIds().length > 1 ? tabTitleOf(store, tabId) : docNameOf(store);
  const { format } = request;
  const name = `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim() || 'Untitled'}.${EXTENSION[format]}`;
  const done = (bytes: Buffer, notes: ExportNote[], pages?: number): ExportFile => ({ format, name, mime: MIME[format], bytes, notes, ...(pages ? { pages } : {}) });
  if (format === 'markdown') {
    if (request.pictures === undefined) return done(Buffer.from(exportMarkdown(store, person, tabId), 'utf8'), []);
    const { files, places, notes } = await markdownPictures(sourceOf(store, person, tabId, defaultPaper(), title, false), request.pictures, allowBrowser);
    const text = Buffer.from(exportMarkdown(store, person, tabId, places), 'utf8');
    return files.size ? { format, name: `${path.basename(name, '.md')}.zip`, mime: 'application/zip', bytes: await zipWithPictures(name, text, files), notes } : done(text, notes);
  }
  // Plain text numbers its own footnotes, `[n]`, rather than raising digits as a page does.
  if (format === 'text') return done(Buffer.from(plainTextFile(sourceOf(store, person, tabId, request.paper ?? defaultPaper(), title, false)), 'utf8'), []);
  const source = sourceOf(store, person, tabId, request.paper ?? defaultPaper(), title);
  const stills = await stillsOf(source.tabs);
  source.still = id => stills.get(id) ?? null;
  if (format === 'html') {
    const notes = new ExportNotes();
    const page = printHtml(source, notes);
    const html = allowBrowser ? await drawnInChrome(page) : page;
    noteLeft(html, notes);
    return done(Buffer.from(html, 'utf8'), notes.list());
  }
  if (format === 'docx') {
    const { bytes, notes } = await renderDocx(source, allowBrowser);
    return done(bytes, notes);
  }
  const { bytes, notes, pages } = await renderPdf(source);
  return done(bytes, notes, pages);
}

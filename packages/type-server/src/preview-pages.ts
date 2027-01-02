/**
 * What a chat card's preview turns through, for each type the server draws: which places of the artifact are its pages,
 * and how the camera takes each one. Slides are told apart in `preview-slides.ts`.
 *
 * - design: the whole canvas, then each framed artboard alone, page by page in reading order;
 * - whiteboard: the board's pages;
 * - sheets: the visible tabs;
 * - motion: the scenes as cut, each at its middle, without the editor around the film;
 * - docs: the tabs, or the screens of a doc with one;
 * - everything else: the page's screens, but a dashboard's first one only (the card has its charts).
 */
import {
  boardsOnPage, normalizeCanvas, parseCanvas, readingOrder, type Canvas,
} from '@openartifactsai/design-core';
import {
  FILM_SCRIPT_PATH, MODULES_COLLECTION, RECUT_MODULE, buildClock, filmScenesText, filmSeconds, goneSceneIds, moduleDocumentPath,
  momentFragment, parseRecutRecord, parseScenesFile, partRecut, splitScenes, trimSpan, trimmedLength,
  type ClockPartInput, type JsonObject,
} from '@openartifactsai/motion-core';
import { BOARD_COLLECTIONS, boardPages, composeBoard, parseBoardContent, type DocumentMap } from '@openartifactsai/whiteboard-core';
import type { SnapshotRequest } from '@openartifactsai/server-sdk/snapshot';
import type { DbHost } from './db-host.ts';
import type { DocStore } from './docs/store.ts';
import { HttpError } from './http.ts';
import type { ArtifactStore } from './store.ts';

/** One page of a preview. */
export interface PreviewPlace {
  title?: string;
  /** Its fragment on the artifact's address, for the person's browser. */
  place?: string;
  /** How the camera takes it, beyond the page's address. */
  shot?: { hash?: string } & Pick<SnapshotRequest, 'width' | 'height'> & Partial<Pick<SnapshotRequest, 'ready' | 'area' | 'settleMs'>>;
}

const inScript = (value: unknown): string => JSON.stringify(value).replaceAll('<', '\\u003c');

/** An artboard's picture: the editor draws the one asked for alone, scaled to the window (its Thumbnail). */
const artboard = (board: string): string => `(() => {
  const canvas = document.querySelector('[data-design-cover]');
  if (canvas?.dataset.designCover === 'ready') return canvas.getBoundingClientRect().toJSON();
  if (canvas?.dataset.designCover === 'available') canvas.dispatchEvent(new CustomEvent('showthumbnailframe', { detail: { board: ${inScript(board)} } }));
  return null;
})()`;

/** The film's picture without the editor around it. */
const FILM = `document.querySelector('[data-video-stage] > iframe')?.parentElement?.getBoundingClientRect().toJSON()`;

export function designPages(canvas: Canvas): PreviewPlace[] {
  const pages: (string | null)[] = canvas.pages.length ? canvas.pages.map((page) => page.id) : [null];
  const boards = pages.flatMap((page) => readingOrder(canvas, boardsOnPage(canvas, page).filter((path) => !canvas.boards[path]!.frameless)));
  if (boards.length < 2) return [{}];
  return [{}, ...boards.map((path): PreviewPlace => {
    const board = canvas.boards[path]!;
    // No larger than it is drawn, no taller than a card shows well.
    const scale = Math.min(1, 1100 / board.w, 900 / board.h);
    return {
      title: board.title || path.replace(/^.*\//, '').replace(/\.dc\.html$/, ''),
      place: `#artboard-${encodeURIComponent(path)}`,
      shot: { width: Math.max(320, Math.round(board.w * scale)), height: Math.max(200, Math.round(board.h * scale)), area: artboard(path), settleMs: 600 },
    };
  })];
}

export function whiteboardPages(documents: DocumentMap): PreviewPlace[] {
  const pages = boardPages(parseBoardContent(composeBoard(documents).content));
  return pages.map(({ id, name }) => ({ title: name, place: `#page-${id}`, shot: { hash: `#page-${id}`, width: 1100, height: 680 } }));
}

/** The film's scenes, as a person has cut them (order, hidden, split, trimmed, over another length). */
export function motionPages(documents: ReadonlyMap<string, JsonObject>): PreviewPlace[] {
  const read = parseScenesFile(filmScenesText(documents));
  if (!read.ok) return [{}];
  const record = parseRecutRecord(documents.get(moduleDocumentPath(RECUT_MODULE))?.text);
  const pieces = splitScenes(read.file.scenes, record);
  const gone = goneSceneIds(record, pieces);
  const names = new Map(read.file.scenes.map((scene) => [scene.id, scene.name]));
  const parts = pieces.filter((piece) => !gone.has(piece.id)).map((piece, index, shown): ClockPartInput => {
    const whole = filmSeconds(piece.dur);
    const name = names.get(piece.piece?.of ?? piece.id) ?? piece.id;
    const before = shown.map((each) => ({ key: each.id, own: names.get(each.piece?.of ?? each.id) ?? each.id, filmDur: filmSeconds(each.dur), ...(each.piece ? { piece: each.piece } : {}) }));
    const { trim } = partRecut(record, before, index);
    const span = trim ? trimSpan(trim, whole) : null;
    return { key: piece.id, name, dur: filmSeconds(trimmedLength(trim, whole)), ...(piece.piece ? { piece: piece.piece } : {}), ...(span ? { whole, trimFrom: filmSeconds(span[0]) } : {}) };
  });
  return buildClock(parts, record).parts.map((part) => {
    const middle = momentFragment(part.playStart + part.playDur / 2, read.file.fps, false);
    return { title: part.label, place: middle, shot: { hash: middle, width: 1100, height: 680, area: FILM, settleMs: 900 } };
  });
}

export function docPages(store: Pick<DocStore, 'tabIds' | 'tab'>): PreviewPlace[] {
  return store.tabIds().map((id) => ({ title: store.tab(id).name, place: `#${id}`, shot: { hash: `#${id}`, width: 1100, height: 680 } }));
}

/** The visible tabs of a spreadsheet, from its `readSheets` answer. */
export function sheetPages(sheets: unknown): PreviewPlace[] {
  if (!Array.isArray(sheets)) return [{}];
  return (sheets as { name?: unknown; linkFragment?: unknown; isHidden?: unknown }[])
    .filter((sheet) => sheet.isHidden !== true && typeof sheet.linkFragment === 'string')
    .map((sheet) => ({ title: String(sheet.name ?? ''), place: String(sheet.linkFragment), shot: { hash: String(sheet.linkFragment), width: 1100, height: 680 } }));
}

/** Every document of a db-backed artifact's `collections`. */
function documentsOf(db: DbHost, collections: readonly string[]): Map<string, JsonObject> {
  return new Map(collections.flatMap((name) => db.list(name)).map((doc) => [doc.path, doc.data as JsonObject]));
}

/** What a preview of the artifact pages through; one place alone is drawn whole, without a pager. */
export async function previewPlaces(artifact: {
  type: string;
  store: ArtifactStore;
  db: DbHost | null;
  doc: { store: DocStore } | null;
  sheet: { agentRead(request: { kind: 'readSheets' }, revision: number): Record<string, unknown>; revision: number } | null;
}): Promise<PreviewPlace[]> {
  const { type, store, db, doc, sheet } = artifact;
  if (type === 'design') {
    const text = await store.read('project/canvas.json').then((file) => file.bytes.toString('utf8'), () => '');
    return designPages(text ? parseCanvas(text).canvas : normalizeCanvas({}));
  }
  if (type === 'whiteboard' && db) return whiteboardPages(documentsOf(db, BOARD_COLLECTIONS) as unknown as DocumentMap);
  if (type === 'motion' && db) {
    const documents = documentsOf(db, [MODULES_COLLECTION]);
    const script = db.get(FILM_SCRIPT_PATH);
    if (script) documents.set(FILM_SCRIPT_PATH, script as JsonObject);
    return motionPages(documents);
  }
  if (type === 'docs' && doc) return docPages(doc.store);
  if (type === 'sheets' && sheet) return sheetPages(sheet.agentRead({ kind: 'readSheets' }, sheet.revision).sheets);
  return [{}];
}

/** The place page `page` (from 1) shows. */
export function placeAt(places: readonly PreviewPlace[], page: number): PreviewPlace {
  const place = places[page - 1];
  if (!place) throw new HttpError(400, 'no_page', `No page ${page}: there are ${places.length}.`);
  return place;
}

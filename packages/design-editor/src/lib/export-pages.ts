/** What an export of every page holds: its pages, their folders in a .zip, and how far it goes. */

import { uiFormat } from '../i18n/locale.ts';
import { boardsOnPage, pageOf, type Canvas } from '@openartifactsai/design-core';
import { exportStem } from './export-names.ts';

/** A page with artboards to export. */
export interface ExportPage {
  id: string;
  name: string;
  /** Its place among all the pages, from 1. */
  number: number;
  /** Its artboards with a frame: rows, top to bottom, then left to right. */
  boards: string[];
}

const framed = (canvas: Canvas, page: string): string[] => boardsOnPage(canvas, page)
  .filter((path) => !canvas.boards[path]!.frameless)
  .sort((a, b) => canvas.boards[a]!.y - canvas.boards[b]!.y || canvas.boards[a]!.x - canvas.boards[b]!.x);

/** The pages with artboards to export, `first` ahead of the others. */
export function exportPages(canvas: Canvas, first: string | null): ExportPage[] {
  const pages = canvas.pages
    .map((page, index) => ({ id: page.id, name: page.name.trim() || uiFormat`Page ${index + 1}`, number: index + 1, boards: framed(canvas, page.id) }))
    .filter((page) => page.boards.length);
  return pages.sort((a, b) => Number(b.id === first) - Number(a.id === first));
}

/** Whether exporting every page would hold more than `page` does. */
export function otherPagesHaveArtboards(canvas: Canvas, page: string | null): boolean {
  return canvas.pages.some((other) => other.id !== page && framed(canvas, other.id).length > 0);
}

/** Whether `path` is still a framed artboard of `page`. */
export function stillOnPage(canvas: Canvas, path: string, page: string): boolean {
  const entry = canvas.boards[path];
  return entry !== undefined && !entry.frameless && pageOf(canvas, entry) === page;
}

const FOLDER_LENGTH = 60;

const trimEnd = (name: string): string => {
  let end = name.length;
  while (end > 0 && (name[end - 1] === ' ' || name[end - 1] === '.')) end--;
  return name.slice(0, end);
};

const RESERVED = new Set(['con', 'prn', 'aux', 'nul', ...Array.from({ length: 9 }, (_, n) => [`com${n + 1}`, `lpt${n + 1}`]).flat()]);

/** A page's folder name: safe on any file system, and `_` after a device name. */
function folderName(page: Pick<ExportPage, 'name' | 'number'>): string {
  const fallback = uiFormat`Page ${page.number}`;
  let name = exportStem(page.name, { fallback });
  // The stem guards a device name with a leading underscore; a folder keeps the name first.
  if (name.startsWith('_') && !page.name.trim().startsWith('_') && RESERVED.has(name.slice(1).split('.')[0]!.trimEnd().toLowerCase())) name = name.slice(1);
  name = trimEnd([...name].slice(0, FOLDER_LENGTH).join('')) || fallback;
  const dot = name.indexOf('.');
  const device = dot < 0 ? name : name.slice(0, dot);
  return RESERVED.has(device.toLowerCase()) ? `${device}_${name.slice(device.length)}` : name;
}

/** Each page's folder in the .zip, numbered apart when two would match. */
export function pageFolders(pages: readonly Pick<ExportPage, 'id' | 'name' | 'number'>[]): Map<string, string> {
  const taken = new Set<string>();
  const folders = new Map<string, string>();
  for (const page of [...pages].sort((a, b) => a.number - b.number)) {
    const base = folderName(page);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    taken.add(name.toLowerCase());
    folders.set(page.id, name);
  }
  return folders;
}

/** The most an export of every page's PNGs holds, in bytes. */
export interface PngLimits {
  image: number;
  total: number;
}

export const PNG_LIMITS: PngLimits = { image: 50_000_000, total: 150_000_000 };

/** The first of `scales` whose picture is within `limit` bytes; `null` when none is. */
export async function pngWithin(scales: readonly number[], capture: (scale: number) => Promise<Blob>, limit: number): Promise<Blob | null> {
  for (const scale of scales) {
    const picture = await capture(scale);
    if (picture.size <= limit) return picture;
  }
  return null;
}

/** How long an export of every page may take, counting only time the tab is in view. */
export const PAGES_TIME_BUDGET = 10 * 60_000;

/** The most one stretch between two readings counts, so a sleeping computer is not the export's time. */
const LONGEST_STRETCH = 60_000;

/** Time in view since it started. Read it when the tab's visibility changes and whenever the total matters. */
export function viewTime(now: () => number, hidden: () => boolean): () => number {
  let last = now();
  let away = hidden();
  let spent = 0;
  return () => {
    const at = now();
    if (!away) spent += Math.min(at - last, LONGEST_STRETCH);
    last = at;
    away = hidden();
    return spent;
  };
}

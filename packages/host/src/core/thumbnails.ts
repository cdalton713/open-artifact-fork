/**
 * The pictures a site shows for its pages: the one a page names for its card (`<link rel="artifact-thumbnail">` in its
 * `index.html`, a second one for the dark scheme), as the library of the computer it was made on shows it. A site takes
 * no picture of a page itself; any other artifact has the drawing of its type there.
 *
 * Which page names a picture is known without opening its files: the catalog keeps the picture's version, with the
 * change number the page had when it was looked at (`catalog.savePageThumbnails`). The library's list answers from that
 * and, once it has answered, has the pages looked at that changed since. So whatever writes a page (a linked computer, an
 * agent of the site, the page itself, an upload) needs to say nothing, and the pages a site already had get theirs. A
 * list that is open is told to read again (`thumbnails-changed`) when what it showed is no longer so.
 */

import { LIBRARY_ROUTES } from '@openartifactsai/protocol';
import type { Catalog } from './catalog/catalog.ts';
import type { HostEvents } from './events.ts';
import type { ArtifactRow } from './types.ts';

/** The type whose artifacts name their own picture. */
const PAGE_TYPE = 'page';
/** Most pages one list has looked at: the most recent first, the rest with the next lists. */
export const PAGES_PER_LOOK = 48;
/** How many of them are looked at together. */
const AT_ONCE = 4;

export interface PagePicture {
  bytes: Uint8Array;
  type: string;
  /** What {@link PagePictures.version} answers now. */
  version: string;
}

/** The pages' files, as far as their pictures go: the platform's. */
export interface PagePictures {
  /**
   * The version of the pictures the page names now, null when it names none: it changes with their contents, and has a
   * `-` when there is one for the dark scheme too.
   */
  version(id: string): Promise<string | null>;
  /** The picture itself, for the dark scheme when `dark` and there is one; null when the page names none. */
  read(id: string, dark: boolean): Promise<PagePicture | null>;
}

/** A page's thumbnail as the list says it (`ArtifactView`): its address, and whether it has a dark one. */
export function thumbnailOf(row: ArtifactRow): { thumbnail: string | null; thumbnailDark?: true } {
  if (row.type !== PAGE_TYPE || row.trashedAt !== null || !row.thumbnail) return { thumbnail: null };
  const query = new URLSearchParams({ id: row.id, v: row.thumbnail });
  return { thumbnail: `/api/open-artifacts.${LIBRARY_ROUTES.thumbnail}?${query}`, ...(row.thumbnail.includes('-') ? { thumbnailDark: true } : {}) };
}

/** What {@link PageThumbnails.look} needs of a request. */
export interface LookCtx {
  catalog: Pick<Catalog, 'savePageThumbnails'>;
  events: Pick<HostEvents, 'emit'>;
  log(line: string): void;
}

/** One for each process (a Worker's isolate): two lists at once do not look at the same pages. */
export class PageThumbnails {
  readonly #pictures: PagePictures;
  readonly #looking = new Set<string>();
  /**
   * The change number each page was last looked at with, once the catalog has it. A list may have read its rows before
   * that and come here after: its rows still say the page is due, and looking again would take the place of the next ones.
   */
  readonly #looked = new Map<string, number>();

  constructor(pictures: PagePictures) {
    this.#pictures = pictures;
  }

  /** The picture of a page as it is now, or null: it names none, or is no page. */
  async read(row: ArtifactRow, dark: boolean): Promise<PagePicture | null> {
    return row.type === PAGE_TYPE ? this.#pictures.read(row.id, dark) : null;
  }

  /** Looks at the listed pages that changed since they were last looked at; null when there is none. Does not throw. */
  look(rows: readonly ArtifactRow[], ctx: LookCtx): Promise<void> | null {
    const due = rows.filter((row) => row.type === PAGE_TYPE && row.trashedAt === null && this.#isDue(row)).slice(0, PAGES_PER_LOOK);
    return due.length ? this.#look(due, ctx) : null;
  }

  #isDue({ id, change = 0, thumbnailChange }: ArtifactRow): boolean {
    return thumbnailChange !== change && !this.#looking.has(id) && (this.#looked.get(id) ?? -1) < change;
  }

  async #look(rows: readonly ArtifactRow[], { catalog, events, log }: LookCtx): Promise<void> {
    for (const { id } of rows) this.#looking.add(id);
    const failed = (what: string, error: unknown): void => log(`thumbnails: ${what}: ${error instanceof Error ? error.message : String(error)}`);
    try {
      const found: Array<{ id: string; change: number; version: string | null }> = [];
      const queue = [...rows];
      const work = async (): Promise<void> => {
        for (let row = queue.shift(); row; row = queue.shift()) {
          try {
            // The number it had before its files were read: what is written meanwhile is found by the next look.
            found.push({ id: row.id, change: row.change ?? 0, version: await this.#pictures.version(row.id) });
          } catch (error) {
            failed(row.id, error);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, work));
      await catalog.savePageThumbnails(found);
      for (const { id, change } of found) this.#looked.set(id, change);
      const had = new Map(rows.map((row) => [row.id, row.thumbnail ?? null]));
      const ids = found.filter(({ id, version }) => had.get(id) !== version).map(({ id }) => id);
      if (ids.length) events.emit('thumbnails-changed', { ids });
    } catch (error) {
      failed('not kept', error);
    } finally {
      for (const { id } of rows) this.#looking.delete(id);
    }
  }
}

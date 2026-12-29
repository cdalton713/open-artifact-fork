/**
 * The pictures of artifacts' cards, in `<home>/thumbnails/`:
 *
 * - `<id>.picked.jpg`: the one the person chose in Edit thumbnail. It goes before every other.
 * - `<id>.jpg`: the one a host captured of the page. It is taken once, when the artifact has none, and then stays: a
 *   later capture is not kept, whatever changed since. A picture that shows nothing of the artifact (a page still
 *   loading, the editor round an artifact with nothing in it yet) counts as none: a host says that it saw the artifact
 *   drawn, and without its word the picture and the artifact's size tell. What takes a new one is the person choosing
 *   another cover in the editor (Set as thumbnail in a design or a film).
 * - `<id>.now.jpg`: only for an artifact shared to the web whose captured picture is of older content: its share's
 *   preview is never of anything but what the share holds.
 */

import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { almostEmptyPicture } from '@openartifactsai/library-page/library';
import type { ArtifactRecord } from '@openartifactsai/protocol';
import { onceAPass } from './one-pass.ts';
import { ensureDir, files, readJson, writeJson } from './paths.ts';

/** What is kept beside a captured picture. */
interface Captured {
  /** The content stamp it was taken at. */
  v: string;
  at?: string;
  /** A design's is of a whole board, not of the zoomed-out canvas older versions cropped. */
  fitted?: boolean;
  /** The host saw the artifact drawn before it took it, so it stands however little it shows. */
  drawn?: true;
  /** It was found to be of an artifact with nothing in it: no thumbnail, also once there is something. */
  empty?: true;
  /** The cover chosen in the editor that it shows ({@link Thumbnails.choice}); absent for none. */
  choice?: string;
  /** Its address's `v=` when that is not {@link v}: another picture had that address, and answers are cached for good. */
  stamp?: string;
}

/**
 * An artifact's files are together smaller than this while nothing is in it: what a type writes to start a blank one (a
 * sheet the most, 576 bytes once its page was open). Its page is not always an almost empty picture, as editors offer
 * ways to begin.
 */
const BARE_BYTES = 640;

export interface ThumbnailsOptions {
  /** The stamp of the artifact's newest content change. */
  contentAt(record: ArtifactRecord): string;
  /** How large the artifact's content files are together. */
  contentBytes(record: ArtifactRecord): number;
  /** The file of the picture a page names for its card, which stands in for a captured one; null for none. */
  declared(record: ArtifactRecord): string | null;
}

export class Thumbnails {
  private readonly o: ThumbnailsOptions;
  /** Whether a captured picture is almost empty, by artifact, for the file as it was looked at. */
  private readonly emptiness = new Map<string, { key: string; empty: boolean }>();
  private readonly choices = new Map<string, { at: string; choice: string | null }>();

  constructor(options: ThumbnailsOptions) {
    this.o = options;
  }

  private file(id: string, kind: '' | '.picked' | '.now', ext: 'jpg' | 'json'): string {
    return join(files.thumbnails(), `${id}${kind}.${ext}`);
  }

  // ---- the chosen one -------------------------------------------------------------------------------------------------

  /** When the person chose the thumbnail, or `null` when they did not (or went back to the captured one). */
  pickedAt(id: string): string | null {
    return onceAPass(this, `picked ${id}`, () => {
      const at = readJson<{ at?: string } | null>(this.file(id, '.picked', 'json'), null)?.at ?? null;
      return at && existsSync(this.file(id, '.picked', 'jpg')) ? at : null;
    });
  }

  /** Sets the chosen thumbnail, or with `null` removes it. */
  pick(id: string, image: Buffer | null): void {
    const meta = this.file(id, '.picked', 'json');
    if (!image) {
      rmSync(meta, { force: true });
      rmSync(this.file(id, '.picked', 'jpg'), { force: true });
      return;
    }
    ensureDir(files.thumbnails());
    writeFileSync(this.file(id, '.picked', 'jpg'), image);
    // A new address each time (`v=`), even within one millisecond: the thumbnail's answer is cached for good.
    const before = this.pickedAt(id);
    let at = new Date().toISOString();
    if (at === before) at = new Date(Date.parse(at) + 1).toISOString();
    writeJson(meta, { at });
  }

  // ---- the captured one -----------------------------------------------------------------------------------------------

  /** What is known of the captured picture that stands; null when there is none, or only one that shows nothing. */
  private captured(record: ArtifactRecord): Captured | null {
    return onceAPass(this, `captured ${record.id}`, () => this.readCaptured(record));
  }

  private readCaptured(record: ArtifactRecord): Captured | null {
    const meta = readJson<Captured | null>(this.file(record.id, '', 'json'), null);
    if (!meta?.v || meta.empty || (record.type === 'design' && !meta.fitted)) return null;
    if (this.isEmpty(record.id, meta)) return null;
    // Kept by a version that did not look: known now, while the artifact still is as it was then.
    if (!meta.drawn && meta.v === this.o.contentAt(record) && this.o.contentBytes(record) < BARE_BYTES) {
      writeJson(this.file(record.id, '', 'json'), { ...meta, empty: true });
      return null;
    }
    return meta;
  }

  /** Also true for a file that is not there. */
  private isEmpty(id: string, meta: Captured): boolean {
    const file = this.file(id, '', 'jpg');
    try {
      const stat = statSync(file);
      if (meta.drawn) return false;
      const key = `${stat.mtimeMs} ${stat.size}`;
      const known = this.emptiness.get(id);
      if (known?.key === key) return known.empty;
      const empty = almostEmptyPicture(readFileSync(file));
      this.emptiness.set(id, { key, empty });
      return empty;
    } catch {
      return true;
    }
  }

  /** The cover chosen in the editor: a design's board, a film's frame; null for none, or a type without the choice. */
  private choice(record: ArtifactRecord): string | null {
    if (record.type !== 'design' && record.type !== 'motion') return null;
    const at = this.o.contentAt(record);
    const known = this.choices.get(record.id);
    if (known?.at === at) return known.choice;
    let choice: string | null = null;
    if (record.type === 'design') {
      const cover = readJson<{ cover?: unknown } | null>(join(record.root, 'project', 'canvas.json'), null)?.cover;
      if (typeof cover === 'string') choice = cover;
    } else {
      const cover = readJson<unknown>(join(record.root, 'db', 'film', 'cover.json'), null);
      if (cover) choice = JSON.stringify(cover);
    }
    this.choices.set(record.id, { at, choice });
    return choice;
  }

  private chosenAnew(record: ArtifactRecord, have: Captured): boolean {
    return (have.choice ?? null) !== this.choice(record);
  }

  /** The picture of the artifact as it is now, for its web share: the captured one, else the one kept for that. */
  private currentFile(record: ArtifactRecord, have: Captured | null): string | null {
    const now = this.o.contentAt(record);
    if (have?.v === now) return this.file(record.id, '', 'jpg');
    return readJson<{ v?: string } | null>(this.file(record.id, '.now', 'json'), null)?.v === now ? this.file(record.id, '.now', 'jpg') : null;
  }

  /**
   * Whether a host should capture the page though it has a thumbnail: another cover was chosen in the editor, or the
   * artifact is shared to the web and there is no picture of what it holds now for the share's preview.
   */
  wanted(record: ArtifactRecord): boolean {
    if (this.pickedAt(record.id) !== null || this.o.declared(record) !== null) return false;
    const have = this.captured(record);
    if (!have) return false; // it has none, which says it already
    return this.chosenAnew(record, have) || (!!record.share && this.currentFile(record, have) === null);
  }

  /**
   * Takes in a captured picture, taken at content stamp `v` (now, when absent): kept when the artifact has none, or when
   * another cover was chosen in the editor since; dropped otherwise. `drawn`: the host saw the artifact drawn; without
   * it, a picture that shows next to nothing, or one of an artifact with nothing in it, is not kept either. Answers the
   * `v=` of the captured picture that stands, or null for none.
   */
  save(record: ArtifactRecord, image: Buffer, { v = this.o.contentAt(record), drawn = false }: { v?: string; drawn?: boolean } = {}): string | null {
    const have = this.captured(record);
    if (!drawn && (almostEmptyPicture(image) || this.o.contentBytes(record) < BARE_BYTES)) return have && (have.stamp ?? have.v);
    ensureDir(files.thumbnails());
    if (have && !this.chosenAnew(record, have)) {
      if (record.share && v !== have.v) {
        writeFileSync(this.file(record.id, '.now', 'jpg'), image);
        writeJson(this.file(record.id, '.now', 'json'), { v });
      }
      return have.stamp ?? have.v;
    }
    const before = readJson<Captured | null>(this.file(record.id, '', 'json'), null);
    const at = new Date().toISOString();
    // The picture is of the choice made by then only when nothing changed since it was taken.
    const choice = v === this.o.contentAt(record) ? this.choice(record) : null;
    const meta: Captured = {
      v,
      at,
      fitted: record.type === 'design',
      ...(drawn ? { drawn: true as const } : {}),
      ...(choice !== null ? { choice } : {}),
      ...(before?.v === v ? { stamp: at } : {}),
    };
    writeFileSync(this.file(record.id, '', 'jpg'), image);
    writeJson(this.file(record.id, '', 'json'), meta);
    return meta.stamp ?? v;
  }

  // ---- what others show -----------------------------------------------------------------------------------------------

  /**
   * The `v=` of the thumbnail's address, or `null` when there is none: when the chosen one was chosen, the content stamp
   * for the one a page names (so hosts see it is current), the content stamp the captured one was taken at.
   */
  version(record: ArtifactRecord): string | null {
    const picked = this.pickedAt(record.id);
    if (picked !== null) return picked;
    if (this.o.declared(record) !== null) return this.o.contentAt(record);
    const have = this.captured(record);
    return have && (have.stamp ?? have.v);
  }

  /** The chosen or the captured picture. Throws when there is neither. */
  read(record: ArtifactRecord): Buffer {
    return readFileSync(this.file(record.id, this.pickedAt(record.id) !== null ? '.picked' : '', 'jpg'));
  }

  /**
   * The picture sent with a share as its preview: the one the person chose, else the one a page names, else a captured
   * one of what the folder holds now, else `null` (nothing is drawn for it; the share goes without one). The hub sends
   * it with the type its bytes have, and only when it is at most 1 MiB.
   */
  sharePreview(record: ArtifactRecord): Uint8Array | null {
    const file =
      this.pickedAt(record.id) !== null
        ? this.file(record.id, '.picked', 'jpg')
        : this.o.declared(record) ?? this.currentFile(record, this.captured(record));
    try {
      return file === null ? null : readFileSync(file);
    } catch {
      return null;
    }
  }

  /**
   * Gives a new copy the original's pictures, so its card shows one at once: the one the person chose, and the captured
   * one (of its current content, when it was that of the original's).
   */
  copy(from: ArtifactRecord, to: ArtifactRecord): void {
    if (this.pickedAt(from.id) !== null) this.pick(to.id, readFileSync(this.file(from.id, '.picked', 'jpg')));
    const have = this.captured(from);
    if (!have) return;
    copyFileSync(this.file(from.id, '', 'jpg'), this.file(to.id, '', 'jpg'));
    const { stamp: _stamp, ...meta } = have;
    writeJson(this.file(to.id, '', 'json'), { ...meta, v: have.v === this.o.contentAt(from) ? this.o.contentAt(to) : have.v });
  }
}

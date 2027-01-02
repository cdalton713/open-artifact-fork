/**
 * What a page artifact's `index.html` says about itself in its head: the description search matches besides the title
 * (`<meta name="description">`), and the picture it names for its card (`<link rel="artifact-thumbnail">`, one for each
 * scheme). Read again only when the file changed.
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { descriptionInHtml, PAGE_THUMBNAIL_MAX_BYTES, pageThumbnailFile, thumbnailLinksInHtml, type PageThumbnailLinks } from '@openartifactsai/protocol';
import { onceAPass } from './one-pass.ts';

/** How much of `index.html` is read: its head is near the top. */
const HEAD_BYTES = 65_536;

export interface PageThumbnail {
  /** Absolute path of the picture, inside the artifact. */
  file: string;
  type: 'image/png' | 'image/jpeg';
  /** When the picture last changed (ms), for its address. */
  mtimeMs: number;
}

export interface PageMeta {
  description: string | null;
  thumbnail: PageThumbnail | null;
  thumbnailDark: PageThumbnail | null;
}

const NONE: PageMeta = Object.freeze({ description: null, thumbnail: null, thumbnailDark: null });

function readHead(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The picture at `href` under `root`: a PNG or JPEG file of at most {@link PAGE_THUMBNAIL_MAX_BYTES}, or null. */
function pictureAt(root: string, href: string | undefined): PageThumbnail | null {
  const named = pageThumbnailFile(href);
  if (!named) return null;
  const file = join(root, named.path);
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > PAGE_THUMBNAIL_MAX_BYTES) return null;
    return { file, type: named.type, mtimeMs: Math.floor(st.mtimeMs) };
  } catch {
    return null;
  }
}

/** Reads each page's head once per change of its `index.html`. */
export class PageMetaCache {
  private readonly seen = new Map<string, { stamp: string; description: string | null; links: PageThumbnailLinks }>();

  of(root: string): PageMeta {
    return onceAPass(this, root, () => this.read(root));
  }

  private read(root: string): PageMeta {
    const file = join(root, 'index.html');
    let stamp: string;
    try {
      const st = statSync(file);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      this.seen.delete(root);
      return NONE;
    }
    let kept = this.seen.get(root);
    if (!kept || kept.stamp !== stamp) {
      const html = readHead(file);
      if (html === null) return NONE;
      kept = { stamp, description: descriptionInHtml(html) ?? null, links: thumbnailLinksInHtml(html) };
      this.seen.set(root, kept);
    }
    // The pictures are looked at each time: one may change while index.html does not.
    return { description: kept.description, thumbnail: pictureAt(root, kept.links.light), thumbnailDark: pictureAt(root, kept.links.dark) };
  }
}

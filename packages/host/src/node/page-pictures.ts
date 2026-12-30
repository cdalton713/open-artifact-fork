/**
 * The pictures a page names for its card, read from its folder (`core/thumbnails.ts` says what the site does with them).
 * Also bundled into a Worker: an artifact's object reads its own files with this.
 */

import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PAGE_THUMBNAIL_MAX_BYTES, pageThumbnailFile, thumbnailLinksInHtml, type PageThumbnailLinks } from '@openartifactsai/protocol';
import type { PagePicture } from '../core/thumbnails.ts';

/** How much of `index.html` is read: the links are in its first 8 KB of text. */
const HEAD_BYTES = 32 * 1024;

type Named = Omit<PagePicture, 'version'>;

function linksOf(root: string): PageThumbnailLinks {
  let fd: number | null = null;
  try {
    const file = join(root, 'index.html');
    if (!lstatSync(file).isFile()) return {};
    fd = openSync(file, 'r');
    const head = Buffer.alloc(HEAD_BYTES);
    return thumbnailLinksInHtml(head.subarray(0, readSync(fd, head, 0, HEAD_BYTES, 0)).toString('utf8'));
  } catch {
    return {};
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The picture a link names, or null: it is not there, too large, or not a file of this folder (a symbolic link on the way). */
function pictureAt(root: string, href: string | undefined): Named | null {
  const named = pageThumbnailFile(href);
  if (!named) return null;
  try {
    const file = join(root, named.path);
    const info = lstatSync(file);
    if (!info.isFile() || info.size === 0 || info.size > PAGE_THUMBNAIL_MAX_BYTES) return null;
    if (relative(realpathSync(root), realpathSync(file)).split(sep).join('/') !== named.path) return null;
    return { bytes: readFileSync(file), type: named.type };
  } catch {
    return null;
  }
}

const stampOf = (picture: Named): string => createHash('sha256').update(picture.bytes).digest('hex').slice(0, 16);

/**
 * The page's picture (for the dark scheme when `dark` and it names one), with the version of what it names: the stamp of
 * the picture, and after a `-` that of the dark one. Null when it names none.
 */
export function pagePictureIn(root: string, dark = false): PagePicture | null {
  const links = linksOf(root);
  const light = pictureAt(root, links.light);
  if (!light) return null;
  const night = pictureAt(root, links.dark);
  return { ...((dark && night) || light), version: night ? `${stampOf(light)}-${stampOf(night)}` : stampOf(light) };
}

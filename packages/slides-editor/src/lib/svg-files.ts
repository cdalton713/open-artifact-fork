/** Which pictures are SVG files, and which files a drawing may show. */

import type { Crop, ImageNode } from '@openartifactsai/slides-core';

const UPLOADS = '/_blob/';
/** What is known of uploads, by id: an upload's address does not say its type. */
const uploads = new Map<string, boolean>();

/** An address without its query and fragment. */
const bare = (src: string): string => src.split(/[?#]/, 1)[0]!;

function uploadId(src: string): string | null {
  const at = bare(src).lastIndexOf(UPLOADS);
  const id = at < 0 ? '' : bare(src).slice(at + UPLOADS.length);
  return id.length === 32 && !/[^0-9a-f]/.test(id) ? id : null;
}

/** Whether the picture at `src` is an SVG; undefined for an upload whose type has not been read yet. */
export function svgPicture(src: string): boolean | undefined {
  if (src.startsWith('data:')) return src.toLowerCase().startsWith('data:image/svg+xml');
  const id = uploadId(src);
  return id ? uploads.get(id) : bare(src).toLowerCase().endsWith('.svg');
}

/** Remembers the media type an upload was served with. */
export function notePictureType(src: string, type: string): void {
  const id = src.startsWith('data:') ? null : uploadId(src);
  if (id) uploads.set(id, type.toLowerCase().startsWith('image/svg+xml'));
}

/** The crop a picture shows with. An SVG always shows whole: a crop written on it waits for a bitmap in its place. */
export function shownCrop(node: ImageNode): Crop | undefined {
  return node.src && svgPicture(node.src) ? undefined : node.crop;
}

/**
 * The full address of a file named in the drawing at `drawing` when it is one
 * of the artifact's: an upload, or a file of its `project` folder. `page` is
 * the address of the page that shows the drawing.
 */
export function artifactFile(name: string, drawing: string, page: string): string | null {
  try {
    const project = new URL('project/', page);
    const from = name.startsWith('project/') || /^(?:data|blob):/.test(drawing) ? page : new URL(drawing, page);
    const file = new URL(name, from);
    if (file.origin !== project.origin) return null;
    const own = file.pathname.startsWith(UPLOADS) ? uploadId(file.pathname) !== null : file.pathname.startsWith(project.pathname);
    return own ? file.href : null;
  } catch {
    return null;
  }
}

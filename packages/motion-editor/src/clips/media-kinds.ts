/** What kind of file was picked, by its type or else its name; and the film's videos kept on another computer. Pure. */

import { ASSETS_COLLECTION, LOCAL_VIDEO_REF_PATTERN, isAssetDocument } from '@openartifactsai/motion-core';

const PHOTO_EXTENSIONS = /\.(png|jpe?g|webp|gif|avif|svg|heic|heif)$/i;

export const isPhotoFileLike = (file: { name: string; type: string }): boolean => file.type.startsWith('image/') || PHOTO_EXTENSIONS.test(file.name);

/** The names of the film's videos kept on another computer (`local:` refs), in order. */
export function localVideoNames(documents: ReadonlyMap<string, unknown>): string[] {
  const prefix = `${ASSETS_COLLECTION}/`;
  const names: string[] = [];
  for (const [path, value] of documents) {
    if (path.startsWith(prefix) && isAssetDocument(value) && LOCAL_VIDEO_REF_PATTERN.test(value.ref)) names.push(path.slice(prefix.length));
  }
  return names.sort();
}

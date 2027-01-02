/** What a send asks of a page's folder: whether the page has an article part, and a picture that is a file there. */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { articleMarks } from '@openartifactsai/protocol';
import { inside, realInside } from '../paths.ts';
import { SendFailure } from './provider.ts';

/** A larger `index.html` is not read for it. */
const PAGE_MAX_BYTES = 16 << 20;

/** Whether the page's source marks exactly one element as its article (`data-oa-article`). */
export function hasArticlePart(root: string): boolean {
  const file = join(root, 'index.html');
  try {
    if (!realInside(root, file) || statSync(file).size > PAGE_MAX_BYTES) return false;
    return articleMarks(readFileSync(file, 'utf8')) === 1;
  } catch {
    return false;
  }
}

/** Folders and files of an artifact that are not its content: never a picture to send. */
const KEPT = /^(?:_.*|db|history|node_modules)$/i;

/** The file `file/<path>` names, in the artifact's folder. What it holds is checked where it is used. */
export function folderPicture(root: string, path: string): string {
  const parts = path.split(/[\\/]/);
  try {
    const file = inside(root, path);
    if (!KEPT.test(parts[0]!) && !parts.some((part) => !part || part.startsWith('.')) && realInside(root, file) && statSync(file).isFile()) return file;
  } catch {
    // Said below.
  }
  throw new SendFailure('invalid_request', `${path} is not a file of this artifact's folder.`);
}

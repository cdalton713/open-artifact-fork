/**
 * Which files of someone else's artifact a site takes from a person who may edit it: those their page there could write.
 * An agent writes what it likes in the folder of a copy, so the others stay on this computer, and are no reason to refuse
 * the rest. What the site alone knows (a page's own rules for its documents) it says itself: the path it refuses is left
 * out the same way ({@link refusedPath}).
 */

import type { TypeInfo } from '../types.ts';

const COMMENTS = 'comments.json';
const COMMENT_PICTURE = /^_comments\/[^/]+\/(marked\.png|thumb\.webp)$/;
const DOCUMENTS = 'db/';
/** One step of a document's path. */
const DOCUMENT_STEP = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
/** Top names a page keeps for its host. */
const HOSTS = new Set(['db', 'history', 'node_modules', 'doc', 'sheet', 'comments.json', 'skill.md']);
const PATH_MAX = 512;

const isDocument = (path: string): boolean => {
  const steps = path.slice(DOCUMENTS.length, -'.json'.length).split('/');
  return path.endsWith('.json') && steps.length % 2 === 0 && steps.length <= 16 && steps.every((step) => DOCUMENT_STEP.test(step) && step !== '.' && step !== '..');
};

export function editorWrites(path: string, type: Pick<TypeInfo, 'id' | 'scope' | 'store'> | null): boolean {
  if (path === COMMENTS || COMMENT_PICTURE.test(path)) return true;
  if (path.length > PATH_MAX) return false;
  const steps = path.split('/');
  const hidden = steps.some((step) => step.startsWith('.'));
  if (steps[0] === '_blobs') return steps.length === 2 && !hidden;
  const builtin = type?.scope === 'builtin' && type.id !== 'page';
  if (path.startsWith(DOCUMENTS)) return (!builtin || type.store === 'db') && isDocument(path);
  if (type?.store === 'doc' && steps[0] === 'doc') return true;
  if (type?.store === 'workbook' && steps[0] === 'sheet') return true;
  if (hidden) return false;
  if (builtin) return steps[0] === 'project' && steps.length > 1;
  // As a file system that ignores case, or how a letter is written, takes it.
  const [first = '', ...rest] = path.normalize('NFKC').toLowerCase().split('/');
  if (first.startsWith('_') || HOSTS.has(first) || path.toLowerCase().endsWith('.lock')) return false;
  // A type's own page is its type's.
  return type?.id === 'page' || !((first === 'index.html' && !rest.length) || first === 'artifact-type');
}

/** The file a site's refusal of a request names at its start, of those the request carried. */
export function refusedPath(message: string, sent: readonly string[]): string | undefined {
  return sent.filter((path) => message.startsWith(`${path} `)).sort((a, b) => b.length - a.length)[0];
}

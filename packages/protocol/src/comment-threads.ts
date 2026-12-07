import { OpenArtifactsError } from './errors.ts';

type LookupError = (code: 'not_found' | 'invalid_argument', message: string, status: number) => Error;
const toolError: LookupError = (code, message, status) =>
  new OpenArtifactsError(code, message, { status, fix: 'ArtifactComments {action: "read", url, all: true} lists every thread.' });

/** Resolves a thread the same way for agent tools and comment storage. Full IDs take precedence over prefixes. */
export function findCommentThread<T extends { id: string }>(threads: readonly T[], id: string, error: LookupError = toolError): T {
  const exact = threads.find((thread) => thread?.id === id);
  if (exact) return exact;
  if (typeof id === 'string' && id.length >= 3) {
    const matches = threads.filter((thread) => typeof thread?.id === 'string' && thread.id.startsWith(id));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw error('invalid_argument', `${id} matches ${matches.length} threads.`, 400);
  }
  throw error('not_found', `No comment thread ${id}.`, 404);
}

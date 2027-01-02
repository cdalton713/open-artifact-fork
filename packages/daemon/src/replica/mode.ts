/** How this computer works with a published artifact, as its record says (`ArtifactRemote.mode`). */

import { OpenArtifactsError, artifactUrl, type ArtifactRecord } from '@openartifactsai/protocol';

type Published = Pick<ArtifactRecord, 'remote'> | null | undefined;

/** Published, and worked on here as a whole copy that syncs from time to time. */
export const isLocalCopy = (record: Published): boolean => record?.remote?.mode === 'local';

/** Published, and edited on its site: its page, comments, title and tools are the site's. */
export const isEditedOnSite = (record: Published): boolean => !!record?.remote && record.remote.mode !== 'local';

/** This computer's copy of an artifact that someone else owns on its site. */
export const isSomeoneElses = (record: Published): boolean => !!record?.remote?.owner;

/** Of someone else's artifact, whether the person may change it on its site now, as the site said last. */
export const mayEdit = (record: Published): boolean => !isSomeoneElses(record) || record!.remote!.role === 'editor';

/** Whose artifact it is, in words: a site may have no name for them. */
export const ownerOf = (record: Published): string => record?.remote?.owner?.name || 'someone else';

/** Refuses what only the owner of an artifact may do: whose it is, and where that is done. `what` goes on after "may". */
export function ownersOnly(record: Pick<ArtifactRecord, 'id' | 'remote'>, what: string): OpenArtifactsError {
  const owner = record.remote?.owner?.name;
  return new OpenArtifactsError('not_granted', `${artifactUrl(record.id)} is ${owner ? `${owner}'s` : "someone else's"} artifact, and this computer has a copy of it: only ${owner || 'its owner'} may ${what}.`, {
    status: 403,
    fix: `That is done on its page on the site: ${record.remote?.url ?? ''}`,
  });
}

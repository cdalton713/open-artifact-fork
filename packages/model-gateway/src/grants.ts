/**
 * What the person allowed pages to use (`grants.json`'s object), changed without the file: a tier allowed with a
 * source, and `grants.revoke` (a tier's `sample` permission taken back, "not this page" recorded, or the tier recorded
 * again with another source). The daemon writes the result to `grants.json`; a browser to its own storage. Connector
 * permissions (`mcp`) are left as they are.
 */

import { OpenArtifactsError, type ArtifactGrants, type GrantScope, type GrantsFile, type GrantsRevokeRequest, type ProviderRef } from '@openartifactsai/protocol';

/**
 * The file with "allowed, with this source" recorded in a tier. An artifact grant says whether the page declared images,
 * and one of any tier when the person was told that the page can have the model search the web.
 */
export function allowGrant(
  current: GrantsFile,
  scope: GrantScope,
  target: { artifactId: string; typeId: string },
  provider: ProviderRef,
  imagesDeclared: boolean,
  at: string = new Date().toISOString(),
  who: { identity?: string; title?: string } = {},
  webSearchDeclared = false,
): GrantsFile {
  const file: GrantsFile = { ...current };
  // Who answers (an MCP client's own name), as the person saw it: another one later is asked about again.
  const named = { ...(who.identity ? { identity: who.identity } : {}), ...(who.identity && who.title ? { title: who.title } : {}), ...(webSearchDeclared ? { webSearch: true as const } : {}) };
  if (scope === 'all') file.all = { ...file.all, sample: { provider, ...named, at } };
  else if (scope === 'type') file.types = { ...file.types, [target.typeId]: { ...file.types?.[target.typeId], sample: { provider, ...named, at } } };
  else {
    const artifacts = { ...file.artifacts };
    artifacts[target.artifactId] = { ...artifacts[target.artifactId], sample: { provider, ...named, images: imagesDeclared, at } };
    file.artifacts = artifacts;
  }
  return file;
}

/**
 * `grants.revoke` applied: removes a tier's `sample` permission, or with `deny` (artifact only) records "not this page",
 * which holds over the `type` and `all` tiers; with `provider`, records the tier's permission again with that source
 * (an artifact's own keeps its `images`, or gets them with `images: true`; `webSearch` likewise, at every tier). The file is null when nothing changed. Throws `invalid_argument`.
 */
export function revokeGrant(current: GrantsFile, request: Partial<GrantsRevokeRequest>, at: string = new Date().toISOString(), who: { identity?: string; title?: string } = {}): GrantsFile | null {
  if (request.provider !== undefined) return switchGrant(current, request, at, who);
  const file: GrantsFile = { ...current };
  let changed = false;
  if (request.scope === 'all') {
    if (request.deny) throw new OpenArtifactsError('invalid_argument', 'deny: only with scope artifact.');
    if (file.all?.sample) {
      const { sample: _gone, ...rest } = file.all;
      file.all = rest;
      changed = true;
    }
  } else if (request.scope === 'type') {
    if (request.deny) throw new OpenArtifactsError('invalid_argument', 'deny: only with scope artifact.');
    const typeId = typeof request.typeId === 'string' ? request.typeId : '';
    if (!typeId) throw new OpenArtifactsError('invalid_argument', 'typeId: the type whose permission to take back.');
    if (file.types?.[typeId]?.sample) {
      const { sample: _gone, ...rest } = file.types[typeId]!;
      const types = { ...file.types };
      if (Object.keys(rest).length) types[typeId] = rest;
      else delete types[typeId];
      file.types = types;
      changed = true;
    }
  } else if (request.scope === 'artifact') {
    const artifactId = typeof request.artifactId === 'string' ? request.artifactId : '';
    if (!artifactId) throw new OpenArtifactsError('invalid_argument', 'artifactId: the artifact whose permission to take back.');
    const artifacts = { ...file.artifacts };
    const entry: ArtifactGrants = { ...artifacts[artifactId] };
    if (request.deny) {
      entry.sample = { denied: true, at };
      changed = true;
    } else if (entry.sample) {
      delete entry.sample;
      changed = true;
    }
    if (Object.keys(entry).length) artifacts[artifactId] = entry;
    else delete artifacts[artifactId];
    file.artifacts = artifacts;
  } else {
    throw new OpenArtifactsError('invalid_argument', 'scope: artifact, type or all.');
  }
  return changed ? file : null;
}

function switchGrant(current: GrantsFile, request: Partial<GrantsRevokeRequest>, at: string, who: { identity?: string; title?: string }): GrantsFile {
  const provider = typeof request.provider === 'string' ? request.provider : '';
  if (!provider) throw new OpenArtifactsError('invalid_argument', 'provider: the source to record the permission with.');
  if (request.deny) throw new OpenArtifactsError('invalid_argument', 'provider: not with deny.');
  // As for images below: the person was told of web search now, or when they allowed the tier.
  const searches = (had: ArtifactGrants['sample']): boolean => request.webSearch === true || (!!had && 'provider' in had && had.webSearch === true);
  if (request.scope === 'artifact') {
    const artifactId = typeof request.artifactId === 'string' ? request.artifactId : '';
    if (!artifactId) throw new OpenArtifactsError('invalid_argument', 'artifactId: the artifact whose source to change.');
    const own = current.artifacts?.[artifactId]?.sample;
    // The person was told now that the page can send images (`images: true`), or had allowed them before.
    const images = request.images === true || (!!own && 'provider' in own && own.images === true);
    return allowGrant(current, 'artifact', { artifactId, typeId: '' }, provider, images, at, who, searches(own));
  }
  if (request.scope === 'type') {
    const typeId = typeof request.typeId === 'string' ? request.typeId : '';
    if (!typeId) throw new OpenArtifactsError('invalid_argument', 'typeId: the type whose source to change.');
    return allowGrant(current, 'type', { artifactId: '', typeId }, provider, false, at, who, searches(current.types?.[typeId]?.sample));
  }
  if (request.scope === 'all') return allowGrant(current, 'all', { artifactId: '', typeId: '' }, provider, false, at, who, searches(current.all?.sample));
  throw new OpenArtifactsError('invalid_argument', 'scope: artifact, type or all.');
}

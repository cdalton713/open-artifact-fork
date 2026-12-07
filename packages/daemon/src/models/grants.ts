/**
 * `<home>/grants.json`: what the person allowed pages to use, in three tiers (one artifact, every artifact of a type,
 * every artifact), plus "not this page" denials. Never in an artifact's folder, so an export or a copy does not carry
 * it; an artifact's entry is dropped when the artifact is deleted. Written atomically with mode `0600`.
 */

import { join } from 'node:path';
import {
  lookupSampleGrant,
  type ArtifactGrants,
  type GrantScope,
  type GrantsFile,
  type GrantsRevokeRequest,
  type McpServerGrant,
  type ProviderRef,
  type SampleGrantLookup,
} from '@openartifactsai/protocol';
import { allowGrant, revokeGrant } from '@openartifactsai/model-gateway';
import { openArtifactsHome, readJson, writeJson } from '../paths.ts';

/** Where `grants.json` is. */
export const grantsFile = (): string => join(openArtifactsHome(), 'grants.json');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The recorded permissions, read from and written to {@link grantsFile}. */
export class GrantStore {
  readonly file: string;

  constructor(file = grantsFile()) {
    this.file = file;
  }

  /** The file as it is now (a missing or broken one reads as no permissions). */
  read(): GrantsFile {
    const raw = readJson<unknown>(this.file, null);
    return isRecord(raw) ? (raw as GrantsFile) : {};
  }

  #write(file: GrantsFile): void {
    writeJson(this.file, file, 0o600);
  }

  /** The permission that governs an artifact's `sample` calls. */
  lookup(artifactId: string, typeId: string, imagesDeclared: boolean): SampleGrantLookup {
    return lookupSampleGrant(this.read(), artifactId, typeId, imagesDeclared);
  }

  /** Records "allowed, with this source" in a tier. An artifact grant says whether the page declared images then. */
  allow(scope: GrantScope, target: { artifactId: string; typeId: string }, provider: ProviderRef, imagesDeclared: boolean, who?: { identity?: string; title?: string }): void {
    this.#write(allowGrant(this.read(), scope, target, provider, imagesDeclared, undefined, who));
  }

  /**
   * `grants.revoke`: removes a tier's `sample` permission, or with `deny` (artifact only) records "not this page",
   * which holds over the `type` and `all` tiers; with `provider`, records the tier's permission again with that source
   * (the person changed the source in the AI models panel or the settings). Answers whether anything changed.
   */
  revoke(request: Partial<GrantsRevokeRequest>, who?: { identity?: string; title?: string }): boolean {
    const next = revokeGrant(this.read(), request, undefined, who);
    if (next) this.#write(next);
    return !!next;
  }

  /**
   * Records an artifact's permission for one connector (page-mcp.ts), or with `null` takes it back. Connectors have
   * no `types` or `all` tier. Answers whether anything changed.
   */
  setMcp(artifactId: string, server: string, grant: McpServerGrant | null): boolean {
    const file = this.read();
    const artifacts = { ...file.artifacts };
    const entry: ArtifactGrants = { ...artifacts[artifactId] };
    const servers = { ...entry.mcp };
    if (grant) servers[server] = grant;
    else if (servers[server]) delete servers[server];
    else return false;
    if (Object.keys(servers).length) entry.mcp = servers;
    else delete entry.mcp;
    if (Object.keys(entry).length) artifacts[artifactId] = entry;
    else delete artifacts[artifactId];
    file.artifacts = artifacts;
    this.#write(file);
    return true;
  }

  /** Drops a deleted artifact's entry (its connector permissions too). Answers whether there was one. */
  forget(artifactId: string): boolean {
    const file = this.read();
    if (!file.artifacts?.[artifactId]) return false;
    const artifacts = { ...file.artifacts };
    delete artifacts[artifactId];
    file.artifacts = artifacts;
    this.#write(file);
    return true;
  }
}

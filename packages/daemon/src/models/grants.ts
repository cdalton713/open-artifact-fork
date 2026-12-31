/**
 * `<home>/grants.json`: what the person allowed pages to use, in three tiers (one artifact, every artifact of a type,
 * every artifact), plus "not this page" denials. Never in an artifact's folder, so an export or a copy does not carry
 * it; an artifact's entry is dropped when the artifact is deleted. Written atomically with mode `0600`.
 */

import { join } from 'node:path';
import {
  lookupSampleGrant,
  type ArtifactGrants,
  type DeviceConsentUnit,
  type DeviceGrants,
  type GrantScope,
  type GrantsFile,
  type GrantsRevokeRequest,
  type McpServerGrant,
  type MediaArtifactGrants,
  type MediaKind,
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
  lookup(artifactId: string, typeId: string, imagesDeclared: boolean, ownOnly = false, webSearchDeclared = false): SampleGrantLookup {
    return lookupSampleGrant(this.read(), artifactId, typeId, imagesDeclared, ownOnly, webSearchDeclared);
  }

  /** Records "allowed, with this source" in a tier. It says what the dialog told of then: images (an artifact grant), web search. */
  allow(scope: GrantScope, target: { artifactId: string; typeId: string }, provider: ProviderRef, imagesDeclared: boolean, who?: { identity?: string; title?: string }, webSearchDeclared = false): void {
    this.#write(allowGrant(this.read(), scope, target, provider, imagesDeclared, undefined, who, webSearchDeclared));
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

  /**
   * Changes an artifact's `media` entry: `change` gets a copy and edits it in place (an empty one is dropped, and the
   * artifact's entry with it when nothing else is left).
   */
  setMedia(artifactId: string, change: (media: MediaArtifactGrants) => void): void {
    const file = this.read();
    const artifacts = { ...file.artifacts };
    const entry: ArtifactGrants = { ...artifacts[artifactId] };
    const media: MediaArtifactGrants = structuredClone(isRecord(entry.media) ? entry.media : {});
    change(media);
    for (const key of ['allow', 'sources'] as const) if (media[key] && !Object.keys(media[key]!).length) delete media[key];
    if (Object.keys(media).length) entry.media = media;
    else delete entry.media;
    if (Object.keys(entry).length) artifacts[artifactId] = entry;
    else delete artifacts[artifactId];
    file.artifacts = artifacts;
    this.#write(file);
  }

  /**
   * Records the person's decision about some of a page's devices (`null`: forgotten). Answers the artifact's decisions.
   * Devices have no `types` or `all` tier.
   */
  setDevices(artifactId: string, units: readonly DeviceConsentUnit[], state: 'granted' | 'denied' | null): DeviceGrants {
    const file = this.read();
    const artifacts = { ...file.artifacts };
    const entry: ArtifactGrants = { ...artifacts[artifactId] };
    const devices: DeviceGrants = { ...(isRecord(entry.devices) ? entry.devices : {}) };
    for (const unit of units) {
      if (state) devices[unit] = state;
      else delete devices[unit];
    }
    if (Object.keys(devices).length) entry.devices = devices;
    else delete entry.devices;
    if (Object.keys(entry).length) artifacts[artifactId] = entry;
    else delete artifacts[artifactId];
    file.artifacts = artifacts;
    this.#write(file);
    return devices;
  }

  /** The source the person chose for an artifact's `kind` (`media.sources`), or undefined. */
  mediaSource(artifactId: string, kind: MediaKind): string | undefined {
    const chosen = this.read().artifacts?.[artifactId]?.media?.sources?.[kind];
    return typeof chosen === 'string' && chosen ? chosen : undefined;
  }

  /**
   * A guest of the local network changed the artifact's page: what the person allowed it (models, connectors, media,
   * devices) was for the page they knew, and is asked again. What they refused stays refused, and the media sources they
   * chose stay chosen. Answers whether anything was taken back.
   */
  guestEdited(artifactId: string): boolean {
    const file = this.read();
    const was = file.artifacts?.[artifactId];
    if (!was) return false;
    const kept: ArtifactGrants = {};
    if (was.sample && 'denied' in was.sample) kept.sample = was.sample;
    if (isRecord(was.media)) {
      const { allow: _taken, ...media } = was.media;
      if (Object.keys(media).length) kept.media = media;
    }
    if (isRecord(was.devices)) {
      const refused = Object.fromEntries(Object.entries(was.devices).filter(([, state]) => state === 'denied'));
      if (Object.keys(refused).length) kept.devices = refused;
    }
    if (JSON.stringify(kept) === JSON.stringify(was)) return false;
    const artifacts = { ...file.artifacts };
    if (Object.keys(kept).length) artifacts[artifactId] = kept;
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

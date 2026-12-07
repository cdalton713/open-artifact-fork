/**
 * Settings → Access, as logic: the "Always allow" state, the per-type allowances, which source the
 * switch records when it is turned on, and the limits form. No DOM, no store, so it runs under `node --test`.
 */

import type { GrantsFile, GrantsRevokeRequest, ModelsListResponse, ModelsSetRequest, ProviderRef } from '@openartifactsai/protocol';

/** "Always allow": on with its source, or off. */
export type AlwaysAllow = { on: true; provider: ProviderRef } | { on: false };

/** The state of "Always allow" in `grants.json`. */
export function alwaysAllowOf(grants: GrantsFile | null | undefined): AlwaysAllow {
  const provider = grants?.all?.sample?.provider;
  return typeof provider === 'string' && provider ? { on: true, provider } : { on: false };
}

/** One type allowed as a whole. */
export interface TypeAllowance {
  typeId: string;
  /** The type's name, or its id when it is not installed here. */
  title: string;
  provider: ProviderRef;
}

/** The types allowed as a whole, by name. */
export function typeAllowancesOf(grants: GrantsFile | null | undefined, titles: ReadonlyMap<string, string>): TypeAllowance[] {
  return Object.entries(grants?.types ?? {})
    .filter(([, entry]) => typeof entry?.sample?.provider === 'string')
    .map(([typeId, entry]) => ({ typeId, title: titles.get(typeId) || typeId, provider: entry.sample!.provider }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The source "Always allow" records when it is turned on: the default, else the first key source, else an available Harness. */
export function alwaysSourceOf(models: Pick<ModelsListResponse, 'default' | 'providers' | 'harnesses'> | null | undefined): ProviderRef | null {
  if (!models) return null;
  if (models.default && models.providers.some((p) => p.name === models.default)) return models.default;
  // Never a source that may be allowed for one artifact only (a read-only command line): "every page" is not its tier.
  return models.providers[0]?.name ?? (models.harnesses ?? []).find((h) => h.available && !h.artifactOnly)?.provider ?? null;
}

/** The switch turned on (recording a source) or off. */
export function alwaysAllowRequest(on: boolean, provider: ProviderRef | null): GrantsRevokeRequest | null {
  if (!on) return { scope: 'all' };
  return provider ? { scope: 'all', provider } : null;
}

/** The limits as typed. */
export interface LimitsDraft {
  perArtifactPerHour: string;
  maxOutputTokens: string;
}

/** `models.set`'s body for the limits, or which field is wrong. */
export function limitsRequestOf(draft: LimitsDraft): { request: ModelsSetRequest } | { problem: keyof LimitsDraft } {
  const perHour = Number(draft.perArtifactPerHour.trim());
  if (draft.perArtifactPerHour.trim() === '' || !Number.isInteger(perHour) || perHour < 0) return { problem: 'perArtifactPerHour' };
  const maxOutput = Number(draft.maxOutputTokens.trim());
  if (draft.maxOutputTokens.trim() === '' || !Number.isInteger(maxOutput) || maxOutput <= 0) return { problem: 'maxOutputTokens' };
  return { request: { limits: { perArtifactPerHour: perHour, maxOutputTokens: maxOutput } } };
}

/**
 * Microsoft Entra access tokens for the managed identity this process runs as, from the endpoint Azure Container Apps
 * and App Service give a container (`IDENTITY_ENDPOINT`, `IDENTITY_HEADER`). No Azure SDK.
 *
 * `AZURE_CLIENT_ID` names a user-assigned identity; unset, the system-assigned one is asked for. A token is kept until
 * {@link RENEW_BEFORE_MS} before it runs out, and requests at the same time share one call.
 */

import { ConfigError } from '../core/config.ts';

/** What a token is for. */
export const AZURE_STORAGE = 'https://storage.azure.com/';
export const AZURE_POSTGRES = 'https://ossrdbms-aad.database.windows.net';

const API_VERSION = '2019-08-01';
/** A token this close to its end is replaced before it is used. */
const RENEW_BEFORE_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

export type AzureTokens = (resource: string) => Promise<string>;

/** Whether this process has a managed identity to ask for tokens. */
export function hasAzureIdentity(env: Record<string, string | undefined>): boolean {
  return !!env.IDENTITY_ENDPOINT?.trim() && !!env.IDENTITY_HEADER?.trim();
}

/**
 * Tokens from the managed identity of `env`. `variable` is the setting that asked for one, named when there is no
 * identity here.
 */
export function azureTokens(env: Record<string, string | undefined>, variable: string, fetcher: typeof fetch = fetch): AzureTokens {
  const endpoint = env.IDENTITY_ENDPOINT?.trim();
  const secret = env.IDENTITY_HEADER?.trim();
  if (!endpoint || !secret) {
    throw new ConfigError(variable, 'needs an Azure managed identity, and this process has none (IDENTITY_ENDPOINT is not set): assign one to the container app.');
  }
  const client = env.AZURE_CLIENT_ID?.trim();
  const kept = new Map<string, { token: string; until: number }>();
  const asking = new Map<string, Promise<string>>();

  const ask = async (resource: string): Promise<string> => {
    const url = new URL(endpoint);
    url.searchParams.set('resource', resource);
    url.searchParams.set('api-version', API_VERSION);
    if (client) url.searchParams.set('client_id', client);
    const answer = await fetcher(url, { headers: { 'x-identity-header': secret }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await answer.text();
    // The answer holds a token when it is right and a reason when it is not: only the latter is ever shown.
    if (!answer.ok) throw new Error(`The managed identity gave no token for ${resource} (HTTP ${answer.status}): ${text.slice(0, 300)}`);
    const body = JSON.parse(text) as { access_token?: unknown; expires_on?: unknown };
    if (typeof body.access_token !== 'string' || !body.access_token) throw new Error(`The managed identity's answer for ${resource} has no access_token.`);
    // Unix seconds, as a string or a number; anything else is not kept.
    const seconds = Number(body.expires_on);
    if (Number.isFinite(seconds)) kept.set(resource, { token: body.access_token, until: seconds * 1000 - RENEW_BEFORE_MS });
    return body.access_token;
  };

  return (resource) => {
    const have = kept.get(resource);
    if (have && have.until > Date.now()) return Promise.resolve(have.token);
    let pending = asking.get(resource);
    if (!pending) {
      pending = ask(resource).finally(() => asking.delete(resource));
      asking.set(resource, pending);
    }
    return pending;
  };
}

/** Tokens of a managed identity (`azure-identity.ts`), against a stand-in for the platform's endpoint. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from '../src/core/config.ts';
import { AZURE_POSTGRES, AZURE_STORAGE, azureTokens, hasAzureIdentity } from '../src/node/azure-identity.ts';

const ENV = { IDENTITY_ENDPOINT: 'http://localhost:42356/msi/token', IDENTITY_HEADER: 'header-secret', AZURE_CLIENT_ID: 'client-1' };

function endpoint(lifeSeconds: number) {
  const calls: { url: URL; header: string | null }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), header: new Headers(init?.headers).get('x-identity-header') });
    return Response.json({ access_token: `token-${calls.length}`, expires_on: String(Math.floor(Date.now() / 1000) + lifeSeconds) });
  }) as typeof fetch;
  return { calls, fetcher };
}

test('a token is asked for as the platform documents it, once for calls at the same time, and kept', async () => {
  const { calls, fetcher } = endpoint(3600);
  const tokens = azureTokens(ENV, 'OA_DATABASE_AUTH', fetcher);
  assert.deepEqual(await Promise.all([tokens(AZURE_POSTGRES), tokens(AZURE_POSTGRES)]), ['token-1', 'token-1']);
  assert.equal(await tokens(AZURE_POSTGRES), 'token-1');
  assert.equal(calls.length, 1);
  const { url, header } = calls[0]!;
  assert.equal(url.searchParams.get('resource'), 'https://ossrdbms-aad.database.windows.net');
  assert.equal(url.searchParams.get('api-version'), '2019-08-01');
  assert.equal(url.searchParams.get('client_id'), 'client-1');
  assert.equal(header, 'header-secret');
  assert.equal(await tokens(AZURE_STORAGE), 'token-2', 'each resource has its own');
});

test('a token near its end is replaced', async () => {
  const { calls, fetcher } = endpoint(60);
  const tokens = azureTokens(ENV, 'OA_DATABASE_AUTH', fetcher);
  await tokens(AZURE_STORAGE);
  await tokens(AZURE_STORAGE);
  assert.equal(calls.length, 2);
});

test('no identity here is a configuration error; a refusal says what answered, not the secret', async () => {
  assert.equal(hasAzureIdentity({}), false);
  assert.equal(hasAzureIdentity(ENV), true);
  assert.throws(() => azureTokens({}, 'OA_DATABASE_AUTH'), (error: unknown) => error instanceof ConfigError && /OA_DATABASE_AUTH/.test(error.message));
  const tokens = azureTokens(ENV, 'OA_DATABASE_AUTH', (async () => new Response('no such identity', { status: 400 })) as typeof fetch);
  await assert.rejects(tokens(AZURE_STORAGE), (error: Error) => /400/.test(error.message) && !error.message.includes('header-secret'));
});

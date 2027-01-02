/**
 * Where the catalog is when it is not a SQLite file: `OA_DATABASE_URL` (a Postgres address) and `OA_DATABASE_AUTH`.
 * Apart from the driver (`postgres.ts`), which is loaded only when one is set.
 */

import { readFileSync } from 'node:fs';
import { isPrivateNetworkHostName } from '@openartifactsai/protocol';
import { ConfigError } from '../core/config.ts';

export interface PostgresSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string | undefined;
  /** `false`: no TLS. */
  tls: false | { rejectUnauthorized: boolean; ca?: string };
  /** The password is a Microsoft Entra token of this process's managed identity (`OA_DATABASE_AUTH=azure`). */
  azure: boolean;
}

/** `OA_DATABASE_URL` and `OA_DATABASE_AUTH`, or null when the catalog is a SQLite file. */
export function parseDatabaseEnv(env: Record<string, string | undefined>): PostgresSettings | null {
  const text = env.OA_DATABASE_URL?.trim();
  const auth = env.OA_DATABASE_AUTH?.trim() || 'password';
  if (auth !== 'password' && auth !== 'azure') throw new ConfigError('OA_DATABASE_AUTH', `must be password or azure, not "${auth}".`);
  if (!text) {
    if (auth === 'azure') throw new ConfigError('OA_DATABASE_AUTH', 'needs OA_DATABASE_URL.');
    return null;
  }
  // The address holds a password: no message repeats it.
  const refuse = (why: string): never => {
    throw new ConfigError('OA_DATABASE_URL', why);
  };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse('is not an address. Write postgres://user:password@host:5432/database (percent-encode special characters in the password).');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') refuse('must start with postgres:// (a SQLite catalog needs no address: leave it unset).');
  const decode = (part: string): string => {
    try {
      return decodeURIComponent(part);
    } catch {
      return refuse('has a % that is not an encoded character: write % itself as %25.');
    }
  };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const database = decode(url.pathname.replace(/^\//, ''));
  const user = decode(url.username);
  const password = decode(url.password);
  if (!host) refuse('names no host.');
  if (!database || database.includes('/')) refuse('names no database: end it with /<database>.');
  if (!user) refuse('names no user.');
  const azure = auth === 'azure';
  if (azure && password) refuse('has a password, and OA_DATABASE_AUTH=azure signs in with the managed identity: take the password out.');

  const mode = url.searchParams.get('sslmode') ?? (isPrivateNetworkHostName(host) ? 'disable' : 'verify-full');
  let tls: PostgresSettings['tls'];
  if (mode === 'disable') tls = false;
  else if (mode === 'no-verify') tls = { rejectUnauthorized: false };
  else if (mode === 'require' || mode === 'verify-ca' || mode === 'verify-full') tls = { rejectUnauthorized: true };
  else return refuse(`has sslmode=${mode}: use verify-full (the certificate is checked; require means the same here), no-verify or disable.`);
  const ca = url.searchParams.get('sslrootcert');
  if (ca && tls) {
    try {
      tls.ca = readFileSync(ca, 'utf8');
    } catch (error) {
      refuse(`names a certificate file that cannot be read (sslrootcert): ${(error as Error).message}`);
    }
  }
  if (azure && (!tls || !tls.rejectUnauthorized)) refuse('turns off the certificate check, and OA_DATABASE_AUTH=azure would send the identity\'s token over it: use sslmode=verify-full.');
  return { host, port: url.port ? Number(url.port) : 5432, database, user, password: password || undefined, tls, azure };
}

/** Where the catalog is, without the password: for the log. */
export const describeDatabase = (settings: PostgresSettings): string => `postgres://${settings.host}:${settings.port}/${settings.database}`;

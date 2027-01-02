import { MAX_PLUGIN_ID, PLUGIN_ID } from '@openartifactsai/host-plugin/contract';

/** The configured id in the sign-in provider name `oidc:<id>`. */
export const OIDC_PROVIDER_ID = /^[a-z0-9][a-z0-9_-]*$/;

/** Preserve group names exactly as supplied by the sign-in provider, including case and punctuation. */
export function validGroupName(name: string): boolean {
  return name.length <= 200 && name.trim() !== '' && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name);
}

/** Only plugin and OIDC providers have a second part. Any further colons belong to the name. */
export function parseGroupSubject(value: string): { provider: string; name: string } | null {
  let split = value.indexOf(':');
  if (split <= 0) return null;
  const kind = value.slice(0, split);
  if (kind === 'plugin' || kind === 'oidc') {
    const next = value.indexOf(':', split + 1);
    if (next < 0) return null;
    const id = value.slice(split + 1, next);
    if (kind === 'plugin' ? id.length > MAX_PLUGIN_ID || !PLUGIN_ID.test(id) : !OIDC_PROVIDER_ID.test(id)) return null;
    split = next;
  } else if (!/^[A-Za-z0-9._@-][A-Za-z0-9._@ /-]{0,127}$/.test(kind)) return null;
  const name = value.slice(split + 1);
  return validGroupName(name) ? { provider: value.slice(0, split), name } : null;
}

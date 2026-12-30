/**
 * Whether the library still takes this browser. Over HTTPS from another device (`open-artifacts access`) a sign-in
 * ends: after 12 hours, 30 days without use, a restart, or when the person signs the device out on their computer. A
 * page left open keeps what it shows, and every call it makes is refused.
 *
 * `null`: it cannot be told now (offline, the daemon restarting), or this is no such page. On the library's own computer
 * nobody signs in, and its pages are plain http.
 */
import { LIBRARY_ROUTES } from '@openartifactsai/protocol';

export async function stillSignedIn(fetcher: typeof fetch = (...args) => fetch(...args), protocol: string = location.protocol): Promise<boolean | null> {
  if (protocol !== 'https:') return null;
  try {
    const { ok, status } = await fetcher(`/api/open-artifacts.${LIBRARY_ROUTES.accessStatus}`, { cache: 'no-store' });
    return ok ? true : status === 401 ? false : null;
  } catch {
    return null;
  }
}

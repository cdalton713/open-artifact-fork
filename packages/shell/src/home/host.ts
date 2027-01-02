/**
 * The home page's side of the host protocol: an app that embeds the home
 * page answers `home_hello` with `host_hello`; with `sessions` it can show
 * an artifact's owner session (`open_session`). The messages are
 * `@openartifactsai/protocol`'s `HomeToHost`. The host may be older than the rename: what goes to it carries the
 * envelope under both keys, and a hello with `openArtifact` only is read as `openArtifacts` (`legacy-wire.ts`).
 */

import { adoptLegacyEnvelope, isShellMessage, withLegacyEnvelope, type HomeToHost, type HostCaps, type HostLibraryFilter } from '@openartifactsai/protocol';
import { HOME_BOOT_GLOBAL, homeBootOf, type HomeBootRead } from '../lib/cloud.ts';
import { followHomeLanguage } from '../lib/host-language.ts';
import { hostsForHellos } from '../lib/host-origins.ts';
import { setSiteModels } from '../lib/models-backend.ts';
import { siteModelsOf } from '../lib/site-models.ts';
import { setSiteMedia } from '../lib/media-backend.ts';
import { siteMediaOf } from '../lib/site-media.ts';
import { homeHostOf } from './model.ts';
import { useHome } from './store.ts';

/**
 * What the server inlined into the page: a cloud host replaces `HOME_BOOT_PLACEHOLDER` in `index.html` with a
 * {@link HomeBoot} as JSON (`{"cloud": {...}}`); the local daemon serves the file as it is, so it stays `null` and the
 * page is the local one.
 */
export const homeBoot: HomeBootRead = homeBootOf((window as unknown as Record<string, unknown>)[HOME_BOOT_GLOBAL]);

// A site whose `sample` the viewer's key answers: Settings → Models reads and writes this browser's.
setSiteModels(siteModelsOf(homeBoot.cloud, location.origin));
// A site whose pages make media: Settings → Models' media part reads and writes this browser's sources.
setSiteMedia(siteMediaOf(homeBoot.cloud, location.origin));

/** The host that embeds the home page. */
export interface HomeHost {
  origin: string;
  caps: HostCaps;
  /** The harness the host belongs to, when it said: its sessions are the ones it can open. */
  harness: string | null;
  agentName: string | null;
  /** A connected adapter declared the host's origin (else no adapter declared any: taken as before). */
  declared: boolean;
  /** What the host asked the list to show (its harness's, its workspace's), or `null` for all. */
  library: HostLibraryFilter | null;
  /** The language the host speaks, which the page follows; `null` when it did not say. */
  language: string | null;
}

const embedded = window.parent !== window;
/** The declared-host list for each `host_hello`, in order, as the Shell reads it. */
const helloHosts = hostsForHellos();

/** Sends a message to the host's origin. Does nothing without a host. */
export function toHost(message: HomeToHost): void {
  const host = useHome.getState().host;
  if (host) window.parent.postMessage(withLegacyEnvelope(message), host.origin);
}

function onMessage(event: MessageEvent): void {
  const message: unknown = adoptLegacyEnvelope(event.data);
  if (!embedded || event.source !== window.parent || !isShellMessage(message) || message.openArtifacts !== 'host_hello') return;
  const origin = event.origin;
  // As the Shell: only an origin a connected adapter declared, while any did; only the last hello counts.
  void helloHosts().then(({ hosts, latest }) => {
    if (!latest) return;
    const declared = !!hosts?.length && hosts.includes(origin);
    if (hosts?.length && !declared) {
      // Taken earlier while no list could be read: it goes, and its library filter with it.
      if (useHome.getState().host?.origin === origin) useHome.getState().setHost(null);
      return;
    }
    const host = homeHostOf(message, origin, declared);
    if (!host) return;
    useHome.getState().setHost(host);
    window.parent.postMessage(withLegacyEnvelope({ openArtifacts: 'home_ready' } satisfies HomeToHost), origin);
    followHomeLanguage(host.language);
  });
}

/** Starts listening for the host and says hello when framed. Returns a function that stops. */
export function startHost(): () => void {
  window.addEventListener('message', onMessage);
  if (embedded) window.parent.postMessage(withLegacyEnvelope({ openArtifacts: 'home_hello' } satisfies HomeToHost), '*');
  return () => window.removeEventListener('message', onMessage);
}

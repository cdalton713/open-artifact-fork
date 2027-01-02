/**
 * The devices a page gets in the app: the camera, the microphone and the location, and only once the person allowed
 * them for that artifact in the dialog of its Shell.
 *
 * In a browser there are two gates: the frame's `allow`, which the Shell writes for what was allowed, and the browser's
 * own question. The app has no second question, and the Shell delegates the camera and the microphone to the frame of
 * every type of artifact. So the app asks the daemon what the person decided (`grants.list`), and lets a request
 * through only when
 *
 * - it comes from an artifact's own origin (`<artifact id>.frame.localhost`),
 * - in a view that shows that artifact's Shell,
 * - for devices the person allowed for it.
 *
 * Not here: screen sharing (Electron names a picked screen and one taken without any picker the same,
 * `display-capture`), the motion sensors, MIDI (Electron asks for `midiSysex` whether or not the page wants
 * system-exclusive messages, so notes could not be given without the messages that rewrite a device), and a site's
 * pages (their decisions are kept in the site's own view). The Shell is told what is not lent ({@link NOT_LENT}), so
 * it does not ask the person for it.
 *
 * Electron only through what the caller passes: the tests check it without it.
 */
import { ARTIFACT_ID, type DeviceConsentUnit, type DeviceGrants } from '@openartifactsai/protocol';
import { shellArtifactId } from './navigation.ts';
import type { Log } from './types.ts';

/** What Electron says of a request (`mediaTypes`) or of a check (`mediaType`). */
export interface DeviceAsk {
  requestingUrl?: string;
  mediaTypes?: readonly string[];
  mediaType?: string;
}

export interface DeviceGateOptions {
  /** The person's decisions about an artifact's devices, as the daemon keeps them. */
  decisions: (artifactId: string) => Promise<DeviceGrants>;
  /** The computer's own permission for the camera or the microphone (macOS asks the first time). Absent: nothing to ask. */
  system?: (media: 'camera' | 'microphone') => Promise<boolean>;
  log: Log;
}

const FRAME_SUFFIX = '.frame.localhost';

/** The `Permissions-Policy` of the app's Shell pages: the features of the devices the app never gives a page. */
export const NOT_LENT = 'midi=(), accelerometer=(), gyroscope=(), magnetometer=(), display-capture=()';

/** The artifact on whose own origin `address` is (`http://<artifact id>.frame.localhost:<port>`), or null. */
export function frameArtifactId(address: string | null | undefined): string | null {
  let url: URL;
  try {
    url = new URL(address ?? '');
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !url.hostname.endsWith(FRAME_SUFFIX)) return null;
  const id = url.hostname.slice(0, -FRAME_SUFFIX.length);
  return ARTIFACT_ID.test(id) ? id : null;
}

/** The decisions a permission of Electron's needs, or null for one the app never gives a page. */
export function unitsOf(permission: string, ask: DeviceAsk): DeviceConsentUnit[] | null {
  if (permission === 'geolocation' || permission === 'geolocation-approximate') return ['geolocation'];
  if (permission !== 'media') return null;
  const types = ask.mediaTypes ?? (ask.mediaType ? [ask.mediaType] : []);
  if (!types.length || !types.every((type) => type === 'video' || type === 'audio')) return null;
  return [...new Set(types.map((type) => (type === 'video' ? ('camera' as const) : ('microphone' as const))))];
}

export class DeviceGate {
  private readonly options: DeviceGateOptions;
  /** What the daemon said last, per artifact: Electron's check is answered at once, so from here. */
  private readonly known = new Map<string, DeviceGrants>();

  constructor(options: DeviceGateOptions) {
    this.options = options;
  }

  /** The artifact whose frame asks, in a view that shows its Shell; else null. */
  private asking(requestingUrl: string | undefined, viewUrl: string): string | null {
    const id = frameArtifactId(requestingUrl);
    return id && shellArtifactId(viewUrl) === id ? id : null;
  }

  /** Reads an artifact's decisions again. A read that fails leaves it with none. */
  async refresh(artifactId: string): Promise<DeviceGrants> {
    try {
      const grants = await this.options.decisions(artifactId);
      this.known.set(artifactId, grants);
      return grants;
    } catch (error) {
      this.known.delete(artifactId);
      this.options.log(`devices: the decisions of ${artifactId} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  /** A permission request: whether to let it through. Reads the decisions each time, so a revoked one stops at once. */
  async request(permission: string, ask: DeviceAsk, viewUrl: string): Promise<boolean> {
    const id = this.asking(ask.requestingUrl, viewUrl);
    const units = unitsOf(permission, ask);
    if (!id || !units) return false;
    const grants = await this.refresh(id);
    if (!units.every((unit) => grants[unit] === 'granted')) return false;
    for (const unit of units) {
      if ((unit === 'camera' || unit === 'microphone') && this.options.system && !(await this.options.system(unit))) {
        this.options.log(`devices: this computer does not let the app use the ${unit}`);
        return false;
      }
    }
    return true;
  }

  /**
   * A permission check (`permissions.query`, the names in `enumerateDevices`): from the decisions last read. It does
   * not decide what a page gets; the request above does.
   */
  check(permission: string, ask: DeviceAsk, viewUrl: string): boolean {
    const id = this.asking(ask.requestingUrl, viewUrl);
    const units = unitsOf(permission, ask);
    const grants = id ? this.known.get(id) : undefined;
    return !!grants && !!units && units.every((unit) => grants[unit] === 'granted');
  }
}

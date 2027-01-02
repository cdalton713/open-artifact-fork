/**
 * The person's decisions about one artifact's devices (camera, microphone, …), and where they are kept:
 *
 * - this computer: the daemon's `grants.json` (`grants.devices`), beside the model and media permissions;
 * - a site, or a shared link's own server: this browser's `localStorage`, one record per account;
 * - a visitor nobody can remember an answer for: in memory, so they are asked at each visit.
 *
 * A change made in another tab of the same browser is heard over a `BroadcastChannel`.
 */

import type { DeviceConsentUnit, DeviceGrants, ShellBoot } from '@openartifactsai/protocol';
import { api } from './api.ts';

export interface DeviceConsent {
  read(): Promise<DeviceGrants>;
  /** Records the decision about these units (`null`: forgotten); answers the decisions as they are now. */
  write(units: readonly DeviceConsentUnit[], state: 'granted' | 'denied' | null): Promise<DeviceGrants>;
  /** Calls back when another tab changed this artifact's decisions; answers how to stop. */
  subscribe(changed: () => void): () => void;
}

/** A store and whether its viewer is a visitor (asked at every visit, and offered fewer devices). */
export interface DeviceConsentChoice {
  consent: DeviceConsent;
  visit: boolean;
}

const CHANNEL = 'open-artifacts.devices';
const STORAGE_PREFIX = 'oa.devices.v1:';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function withDecision(grants: DeviceGrants, units: readonly DeviceConsentUnit[], state: 'granted' | 'denied' | null): DeviceGrants {
  const next = { ...grants };
  for (const unit of units) {
    if (state) next[unit] = state;
    else delete next[unit];
  }
  return next;
}

/** Tells this browser's other tabs that `key`'s decisions changed, and hears it from them. */
function across(key: string): { tell(): void; subscribe(changed: () => void): () => void } {
  const channel = (): BroadcastChannel | null => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null);
  return {
    tell() {
      const out = channel();
      out?.postMessage({ key });
      out?.close();
    },
    subscribe(changed) {
      const listen = channel();
      if (!listen) return () => undefined;
      listen.onmessage = (event: MessageEvent<unknown>) => {
        if (isRecord(event.data) && event.data.key === key) changed();
      };
      return () => listen.close();
    },
  };
}

/** The daemon's record on this computer. */
export function daemonDeviceConsent(artifactId: string, routes: Pick<typeof api, 'grantsList' | 'grantsDevices'> = api): DeviceConsent {
  const tabs = across(`daemon:${artifactId}`);
  const read = async (): Promise<DeviceGrants> => (await routes.grantsList(artifactId)).grants.artifacts?.[artifactId]?.devices ?? {};
  return {
    read,
    async write(units, state) {
      const { devices } = await routes.grantsDevices({ artifactId, units: [...units], state });
      tabs.tell();
      return devices;
    },
    subscribe: tabs.subscribe,
  };
}

/** This browser's record for one account on a site. */
export function browserDeviceConsent(account: string, artifactId: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): DeviceConsent {
  const name = `${STORAGE_PREFIX}${account}`;
  const tabs = across(`${account}:${artifactId}`);
  // Where storage is refused (a private window), the decisions last as long as the tab.
  const memory: Record<string, DeviceGrants> = {};
  const all = (): Record<string, DeviceGrants> => {
    try {
      const value: unknown = JSON.parse(storage?.getItem(name) ?? 'null');
      return isRecord(value) ? (value as Record<string, DeviceGrants>) : memory;
    } catch {
      return memory;
    }
  };
  return {
    read: async () => all()[artifactId] ?? {},
    async write(units, state) {
      const file = { ...all() };
      const next = withDecision(file[artifactId] ?? {}, units, state);
      file[artifactId] = next;
      memory[artifactId] = next;
      try {
        storage?.setItem(name, JSON.stringify(file));
      } catch {
        // Full or refused: held in memory.
      }
      tabs.tell();
      return next;
    },
    subscribe: tabs.subscribe,
  };
}

/** Decisions that last as long as this page. */
export function memoryDeviceConsent(): DeviceConsent {
  let grants: DeviceGrants = {};
  return {
    read: async () => grants,
    async write(units, state) {
      grants = withDecision(grants, units, state);
      return grants;
    },
    subscribe: () => () => undefined,
  };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Where this Shell keeps the decisions of the artifact it shows. */
export function deviceConsentOf(boot: Pick<ShellBoot, 'id' | 'cloud' | 'typeServer'>): DeviceConsentChoice {
  if (boot.cloud) {
    return boot.cloud.user
      ? { consent: browserDeviceConsent(boot.cloud.user.id, boot.id), visit: false }
      : { consent: memoryDeviceConsent(), visit: true };
  }
  // A type server's own Shell (the CLI's, or a shared link's): no daemon behind it to keep them.
  if (boot.typeServer) {
    return boot.typeServer.role === 'owner'
      ? { consent: browserDeviceConsent('owner', boot.id), visit: false }
      : { consent: memoryDeviceConsent(), visit: true };
  }
  return { consent: daemonDeviceConsent(boot.id), visit: false };
}

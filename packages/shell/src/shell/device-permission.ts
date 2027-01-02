/**
 * The page's devices (camera, microphone, location, motion sensors, MIDI, screen capture), as its inner shell hands
 * them to this Shell (`devices`). This Shell decides: where each stands, when to ask the person, and what the
 * Permissions panel changes. The inner shell gives the page's frame only what is answered `granted` here.
 *
 * A page that asks too much is not heard: a refusal holds the next question back, a device refused twice is not asked
 * for again, and one view of a page opens the panel a few times only. The panel is where the person changes their mind.
 */

import { DEVICE_CONSENT_UNITS, deviceConsentUnit, isDeviceCapability, type DeviceCapability, type DeviceConsentUnit, type DeviceGrants, type DeviceStates } from '@openartifactsai/protocol';
import type { DeviceConsent } from '../lib/device-consent.ts';

/** After a refusal the person is not asked again for this long, except on a later click. */
export const COOLDOWN_MS = 30_000;
/** Refusals after which the cooldown no longer ends; a device refused this often is not asked for again. */
export const DECLINE_LIMIT = 2;
/** Just after a refusal, not even a click asks. */
export const SETTLE_MS = 6_000;
/** Questions asked on a click and not allowed, after which clicks stop asking. */
const CLICK_REFUSALS = 6;
/** How often one view of a page may open the panel. */
const PANEL_OPENS = 4;
/** What a visitor nobody can remember an answer for may be offered. */
const VISIT_DEVICES: ReadonlySet<DeviceCapability> = new Set(['camera', 'microphone', 'speech', 'motion']);

export type DeviceAnswer = 'allow' | 'deny' | 'dismiss';

export interface DeviceRow {
  unit: DeviceConsentUnit;
  on: boolean;
}

export interface DevicePanelHandle {
  /** Settles when the panel closes. */
  done: Promise<void>;
  close(): void;
}

export interface DeviceUi {
  /** Asks whether the artifact may use these; `dismiss` when the question was closed unanswered. */
  ask(units: readonly DeviceConsentUnit[]): Promise<DeviceAnswer>;
  panel(rows: readonly DeviceRow[], toggle: (unit: DeviceConsentUnit, on: boolean) => void, options: { visit: boolean; models: boolean }): DevicePanelHandle;
  /** The person is not looking: no question and no panel opens. */
  hidden(): boolean;
}

export interface DevicePermissions {
  /** The devices the page declares that this browser can give it; answers where each stands. */
  declare(names: readonly unknown[]): Promise<DeviceStates>;
  /** Asks about those of `names` not decided; `gesture`: a click is behind it. Answers every declared device. */
  request(names: readonly unknown[], gesture: boolean): Promise<DeviceStates>;
  /** Opens the panel; answers once it closes, or null when it does not open. */
  manage(options: { byPage: boolean; models?: boolean }): Promise<DeviceStates | null>;
  /** Stops hearing other tabs, and closes the panel. */
  destroy(): void;
}

export interface DevicePermissionsOptions {
  consent: DeviceConsent;
  /** A visitor asked at every visit. */
  visit: boolean;
  ui: DeviceUi;
  /** Whether this window can hand the device to a frame at all. One it cannot is never asked about. */
  delegates?: (name: DeviceCapability) => boolean;
  /** A decision changed in another tab. */
  changed?: (states: DeviceStates) => void;
  now?: () => number;
}

export function createDevicePermissions({ consent, visit, ui, delegates = () => true, changed, now: clock = Date.now }: DevicePermissionsOptions): DevicePermissions {
  let declared: DeviceCapability[] = [];
  let grants: DeviceGrants = {};
  const refusals = { cooldownUntil: 0, settleUntil: 0, count: 0, byName: new Map<DeviceCapability, number>(), onClick: 0 };
  let asking: { units: DeviceConsentUnit[]; done: Promise<void> } | null = null;
  let panel: DevicePanelHandle | null = null;
  let opens = 0;

  const state = (name: DeviceCapability): DeviceStates[DeviceCapability] => {
    if (!delegates(name) || (visit && !VISIT_DEVICES.has(name))) return 'unavailable';
    const unit = deviceConsentUnit(name);
    // Screen capture: the browser asks which screen each time, so there is nothing to decide here.
    if (unit === null) return 'granted';
    return grants[unit] ?? 'prompt';
  };
  const states = (): DeviceStates => Object.fromEntries(declared.map((name) => [name, state(name)]));
  const unitsOf = (names: readonly DeviceCapability[]): DeviceConsentUnit[] => DEVICE_CONSENT_UNITS.filter((unit) => names.some((name) => deviceConsentUnit(name) === unit));
  /** The declared devices decided with any of `units`: speech goes with the microphone. */
  const inUnits = (units: readonly DeviceConsentUnit[]): DeviceCapability[] =>
    declared.filter((name) => {
      const unit = deviceConsentUnit(name);
      return unit !== null && units.includes(unit);
    });

  const cooling = (at: number): boolean => refusals.count >= DECLINE_LIMIT || at < refusals.cooldownUntil;
  /** The person is not to be asked about `names` now. */
  function held(names: readonly DeviceCapability[], gesture: boolean): boolean {
    const at = clock();
    if (!cooling(at)) return false;
    if (!gesture || refusals.onClick >= CLICK_REFUSALS || at < refusals.settleUntil) return true;
    return inUnits(unitsOf(names)).some((name) => state(name) === 'denied' || (refusals.byName.get(name) ?? 0) >= DECLINE_LIMIT);
  }

  async function ask(names: readonly DeviceCapability[]): Promise<void> {
    const onCooldown = cooling(clock());
    const units = unitsOf(names);
    const open = inUnits(units).filter((name) => state(name) === 'prompt');
    const answer = await ui.ask(units);
    const at = clock();
    if (answer === 'allow') {
      grants = await consent.write(units, 'granted');
      if (onCooldown) refusals.settleUntil = Math.max(refusals.settleUntil, at + SETTLE_MS);
      return;
    }
    // A refusal is remembered; a question put away unanswered only counts against asking again.
    if (answer === 'deny') grants = await consent.write(units, 'denied');
    refusals.cooldownUntil = at + COOLDOWN_MS;
    refusals.settleUntil = Math.max(refusals.settleUntil, at + SETTLE_MS);
    refusals.count += 1;
    for (const name of open) refusals.byName.set(name, (refusals.byName.get(name) ?? 0) + 1);
    if (onCooldown) refusals.onClick += 1;
  }

  const named = (names: readonly unknown[]): DeviceCapability[] => [...new Set(names.filter(isDeviceCapability))];

  const unsubscribe = consent.subscribe(() => {
    void consent.read().then((now) => {
      grants = now;
      changed?.(states());
    }, () => undefined);
  });

  return {
    async declare(names) {
      declared = named(names);
      if (declared.length) grants = await consent.read();
      return states();
    },

    async request(names, gesture) {
      grants = await consent.read();
      const undecided = named(names).filter((name) => declared.includes(name) && state(name) === 'prompt');
      if (!undecided.length) return states();
      if (asking) {
        // The question already open may be about these: its answer is theirs too.
        const open = asking;
        if (!held(undecided, gesture) || unitsOf(undecided).some((unit) => open.units.includes(unit))) await open.done;
      } else if (!held(undecided, gesture) && !ui.hidden()) {
        const done = ask(undecided);
        asking = { units: unitsOf(undecided), done: done.catch(() => undefined) };
        try {
          await done;
        } finally {
          asking = null;
        }
      }
      return states();
    },

    async manage({ byPage, models = false }) {
      if (panel) {
        await panel.done;
        return states();
      }
      grants = await consent.read();
      const units = unitsOf(declared.filter((name) => state(name) !== 'unavailable'));
      // Another call may have opened it while the decisions were read.
      if (panel) return null;
      if (!units.length || ui.hidden() || (byPage && opens >= PANEL_OPENS)) return null;
      if (byPage) opens += 1;
      const had = new Set(units.filter((unit) => grants[unit] === 'granted'));
      let writes: Promise<unknown> = Promise.resolve();
      const opened = ui.panel(
        units.map((unit) => ({ unit, on: had.has(unit) })),
        (unit, on) => {
          writes = writes.then(async () => {
            grants = await consent.write([unit], on ? 'granted' : 'denied');
          }).catch(() => undefined);
          // Taking away a device the page has takes effect now, not when the panel closes.
          if (!on && had.has(unit)) void writes.then(() => opened.close());
        },
        { visit, models },
      );
      panel = opened;
      try {
        await opened.done;
        await writes;
      } finally {
        panel = null;
      }
      return states();
    },

    destroy() {
      unsubscribe();
      panel?.close();
    },
  };
}

/**
 * The Shell's side of `devices`: the inner shell's messages, answered by `device-permission.ts` over this artifact's
 * record, with the question and the Permissions panel drawn from the store (`components/DevicePermissions.tsx`).
 */

import { deviceConsentUnit, FRAME_DEVICE_CAPABILITIES, type DeviceCapability, type PageToShell, type ShellToPage } from '@openartifactsai/protocol';
import { deviceConsentOf } from '../lib/device-consent.ts';
import { createDevicePermissions, type DevicePermissions, type DeviceUi } from './device-permission.ts';
import { useShell } from './store.ts';

type Send = (message: ShellToPage) => void;

/** One per artifact shown; `send` is where its page is heard from. */
let bound: { id: string; permissions: DevicePermissions } | null = null;
let send: Send = () => undefined;

/**
 * Whether this window can hand the device to a frame at all: not where its host refuses it (an embed without it in
 * `allow`, a `Permissions-Policy` header). A browser that cannot say is taken to.
 */
function delegates(name: DeviceCapability): boolean {
  const policy = (document as Document & { featurePolicy?: { allowsFeature(feature: string): boolean } }).featurePolicy;
  return !policy || FRAME_DEVICE_CAPABILITIES[name].some((feature) => policy.allowsFeature(feature));
}

const ui: DeviceUi = {
  ask: (units) =>
    new Promise((resolve) => {
      const question = {
        units,
        answer(answer: 'allow' | 'deny' | 'dismiss') {
          if (useShell.getState().deviceQuestion !== question) return;
          useShell.setState({ deviceQuestion: null });
          resolve(answer);
        },
      };
      useShell.setState({ deviceQuestion: question, menuOpen: false, shareOpen: false });
    }),
  panel(rows, toggle, { visit, models }) {
    let done!: () => void;
    const closed = new Promise<void>((resolve) => {
      done = resolve;
    });
    const close = (): void => {
      useShell.setState({ devicePanel: null });
      done();
    };
    useShell.setState({
      menuOpen: false,
      shareOpen: false,
      devicePanel: {
        rows,
        visit,
        models,
        close,
        toggle(unit, on) {
          const panel = useShell.getState().devicePanel;
          if (!panel) return;
          useShell.setState({ devicePanel: { ...panel, rows: panel.rows.map((row) => (row.unit === unit ? { unit, on } : row)) } });
          toggle(unit, on);
        },
      },
    });
    return { done: closed, close };
  },
  hidden: () => document.visibilityState === 'hidden',
};

function permissionsHere(): DevicePermissions | null {
  const boot = useShell.getState().boot;
  if (!boot) return null;
  if (bound?.id !== boot.id) {
    bound?.permissions.destroy();
    const { consent, visit } = deviceConsentOf(boot);
    bound = { id: boot.id, permissions: createDevicePermissions({ consent, visit, ui, delegates, changed: (states) => send({ openArtifacts: 'devices_changed', states }) }) };
  }
  return bound.permissions;
}

/** One `devices` message from the page's inner shell. */
export async function onDevices(message: Extract<PageToShell, { openArtifacts: 'devices' }>, to: Send): Promise<void> {
  const { id, op, names } = message;
  const permissions = permissionsHere();
  if (!permissions || typeof id !== 'string' || !id || id.length > 200 || !Array.isArray(names) || names.length > 32) return;
  send = to;
  try {
    if (op === 'states') {
      const states = await permissions.declare(names);
      useShell.setState({ pageDevices: names.filter((name) => states[name] !== undefined && states[name] !== 'unavailable') });
      to({ openArtifacts: 'devices_r', id, states });
    } else if (op === 'request') {
      to({ openArtifacts: 'devices_r', id, states: await permissions.request(names, message.gesture === true) });
    } else if (op === 'manage') {
      to({ openArtifacts: 'devices_r', id, states: await permissions.manage({ byPage: true, models: message.models === true }) });
    }
  } catch {
    // The decisions could not be read or kept: the page's devices stay as they were.
    to({ openArtifacts: 'devices_r', id, states: null });
  }
}

/** Whether the page has a device the person decides about: the Permissions panel then has something to show. */
export function hasPermissions(names: readonly Parameters<typeof deviceConsentUnit>[0][]): boolean {
  return names.some((name) => deviceConsentUnit(name) !== null);
}

/** The Permissions panel, from the Shell's own menu; the page hears what changed once it closes. */
export async function openDevicePanel(): Promise<void> {
  const states = await permissionsHere()?.manage({ byPage: false }).catch(() => null);
  if (states) send({ openArtifacts: 'devices_changed', states });
}

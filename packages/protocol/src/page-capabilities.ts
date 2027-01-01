/**
 * The runtime capabilities of a frame page, and how a `page` artifact declares them: `Artifact` publish's
 * `capabilities` argument, kept in the artifact's record and `.artifact.json` (never in the page, which can rewrite
 * itself). Shared by frame-host, which grants them, and the daemon, which checks and stores them.
 */

/**
 * Capabilities frame-host backs on this computer; a declared one is granted. `artifact` and `permissions` always are.
 * `sample` needs the daemon's model gateway: a host without one answers it as stubbed (`tools_unavailable`). `mcp`
 * needs the daemon's connectors: a host without them answers every call `server_not_connected`. `media` needs the
 * daemon's media gateway: a host without one (an older daemon, a site) leaves it out (`use("media")` is null).
 * `artifacts` reads the person's other artifacts without showing them (a doc's tabs and their words); it needs the
 * daemon too, and a host without it leaves it out the same way.
 */
export const FRAME_BACKED_CAPABILITIES: readonly string[] = Object.freeze(['db', 'artifact', 'assets', 'downloads', 'comments', 'user', 'room', 'permissions', 'network', 'sample', 'mcp', 'media', 'artifacts']);

/**
 * Capabilities every page has on this computer without declaring them: `embed`, which shows other artifacts live in
 * the page. Declaring one changes nothing for a page. The page of a type people make has one only when the type
 * declares it (`"embed": {}`): its declaration is what a person who installs the type is shown.
 */
export const FRAME_UNDECLARED_CAPABILITIES: readonly string[] = Object.freeze(['embed']);

/** Declared capabilities that answer, but only with this error code: nothing on this computer can serve them. */
export const FRAME_STUBBED_CAPABILITIES: Readonly<Record<string, string>> = Object.freeze({
  tts: 'capability_disabled',
  paste: 'capability_disabled',
});

/**
 * Device capabilities: a page that declares one may use that device once the person viewing it allows it. `speech` is
 * decided together with `microphone`. `screenshare` is not asked about: the browser asks for a screen each time.
 */
export type DeviceCapability = 'camera' | 'microphone' | 'speech' | 'geolocation' | 'motion' | 'screenshare' | 'midi';

/** What a decision of the person is recorded about. */
export type DeviceConsentUnit = 'camera' | 'microphone' | 'geolocation' | 'motion' | 'midi';

/** A device capability as `permissions.state` answers it. */
export type DevicePermissionState = 'granted' | 'prompt' | 'denied' | 'unavailable';

/** Where each of a page's devices stands. */
export type DeviceStates = Partial<Record<DeviceCapability, DevicePermissionState>>;

/** Every device capability, with the Permissions Policy features that give a frame it. */
export const FRAME_DEVICE_CAPABILITIES: Readonly<Record<DeviceCapability, readonly string[]>> = Object.freeze({
  camera: ['camera'],
  microphone: ['microphone'],
  speech: ['microphone'],
  geolocation: ['geolocation'],
  motion: ['accelerometer', 'gyroscope', 'magnetometer'],
  screenshare: ['display-capture'],
  midi: ['midi'],
});

/** The units, in the order the person is shown them. */
export const DEVICE_CONSENT_UNITS: readonly DeviceConsentUnit[] = Object.freeze(['camera', 'microphone', 'geolocation', 'motion', 'midi']);

export function isDeviceCapability(name: unknown): name is DeviceCapability {
  return typeof name === 'string' && Object.hasOwn(FRAME_DEVICE_CAPABILITIES, name);
}

/** The unit a decision about `name` is recorded under; null when there is nothing to decide here. */
export function deviceConsentUnit(name: DeviceCapability): DeviceConsentUnit | null {
  return name === 'screenshare' ? null : name === 'speech' ? 'microphone' : name;
}

/** The devices a declaration asks for. One declared `optional: true` is not asked for. */
export function declaredDeviceCapabilities(declared: Record<string, unknown> | null | undefined): DeviceCapability[] {
  return (Object.keys(FRAME_DEVICE_CAPABILITIES) as DeviceCapability[]).filter((name) => {
    const value = isObject(declared) ? declared[name] : undefined;
    return value === true || (isObject(value) && value.optional !== true);
  });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What is wrong with a `capabilities` argument, or null: an object of `{name: true | false | {options}}`, as a page's
 * own declaration would be. Names are not checked here: one nothing serves only gets a note.
 */
export function capabilitiesProblem(value: unknown): string | null {
  if (!isObject(value)) return 'capabilities: an object such as {"db": true, "assets": true}; {} declares none.';
  for (const [name, config] of Object.entries(value)) {
    if (typeof config !== 'boolean' && !isObject(config)) return `capabilities.${name}: true, or an object of its options.`;
  }
  return null;
}

/** The capabilities a declaration turns on: its names whose value is not `false`. */
export function declaredCapabilities(value: Record<string, unknown> | null | undefined): Record<string, true | Record<string, unknown>> {
  const out: Record<string, true | Record<string, unknown>> = {};
  for (const [name, config] of Object.entries(isObject(value) ? value : {})) {
    if (config === true) out[name] = true;
    else if (isObject(config)) out[name] = config;
  }
  return out;
}

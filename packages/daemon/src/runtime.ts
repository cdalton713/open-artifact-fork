/**
 * The Open Artifacts runtime: which ones are on this computer, and how it updates itself (design 10.1, 10.2, 13).
 *
 * Runtimes (`@openartifactsai/cli` folders) come from three places: a host's own (registered in `hello`'s `runtime`,
 * kept in `<home>/runtimes.json`), the shared folder `<home>/runtime/<version>/`, and the command line's own build.
 * Which one starts the daemon is chosen in the kit (`@openartifactsai/harness-kit`, `runtimes.ts`): the newest
 * compatible. This module keeps the registry, copies the newest runtime a host brought into the shared folder (so
 * uninstalling that host does not take the machine back to an older daemon), and updates from npm.
 *
 * Updates. Source: the npm package `@openartifactsai/cli`, from the registry of the usual npm configuration
 * (`$npm_config_registry`, the `@openartifactsai:registry` or `registry` of `~/.npmrc`, then of the global npmrc
 * `$NPM_CONFIG_GLOBALCONFIG` names; the old scope's `@open-artifact:registry` still counts), overridden by `$OPEN_ARTIFACTS_REGISTRY` or `settings.json`
 * `runtime.registry`; plain `http` only for a loopback registry. A runtime installed as the last `@open-artifact/cli`
 * (the 0.23.0 bridge release, so 0.22 runtimes reach the renamed package) runs this same code and updates from
 * `@openartifactsai/cli` like any other. A check
 * requests the package's metadata (no credentials, no cookies, nothing about the person or their artifacts) and picks
 * the newest version that is no pre-release, not deprecated, within the person's pin, runs on this Node, and speaks the
 * Harness API of every adapter seen lately. An update downloads its tarball, refuses it unless its sha512 matches the
 * registry's `dist.integrity`, unpacks it (runtime-download.ts's reader) into a staging folder and renames that to
 * `<home>/runtime/<version>/`. When a version here is one of those the new one has a delta from, it downloads that
 * instead (runtime-delta.ts: about 1 MB, not 40) and takes the whole tarball when anything about it is not right. The
 * daemon switches to a newer runtime only once it is idle (no open pages, no tool call or long action running), or it
 * is used at the next start.
 *
 * Provenance: the registry's attestation (`dist.attestations`) is recorded as present or not and shown by
 * `runtime status`; it is not verified (that takes Sigstore's trust root, certificate chain and transparency-log
 * checks, which this runtime does not carry). What is verified is the integrity digest, which ties the tarball to
 * the registry's metadata, fetched over https.
 *
 * Policy (`prompt` by default): the person's `settings.json` `runtime.update` wins over the adapters' `runtime.update`
 * (the most conservative of the registered ones); `$OPEN_ARTIFACTS_RUNTIME_UPDATE=off` or a machine policy file with
 * `{"runtimeUpdate": "off"}` switches checks and updates off for the whole computer (`$OPEN_ARTIFACTS_MACHINE_POLICY`,
 * else `/Library/Application Support/Open Artifacts/policy.json`, `/etc/open-artifacts/policy.json`,
 * `%ProgramData%\Open Artifacts\policy.json`). `prompt` checks at most once a day and tells subscribed adapters
 * (`runtime/update`); `auto` also downloads; `bundled` never checks.
 */

import { appendFileSync, cpSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import {
  LEGACY_PROTOCOLS,
  RUNTIME_ENTRY,
  TRASH_PREFIX,
  compareVersions,
  copiedFromRuntime,
  coversTypes,
  isPrerelease,
  isWholeRuntime,
  keepRuntimeCopy,
  missingRuntimes,
  ownTypes,
  packageProtocols,
  parseVersion,
  protocolRangeOf,
  rangesMeet,
  rankRuntimes,
  readRuntimePin,
  readRuntimesFile,
  runtimeCandidates,
  runtimeEnv,
  runtimeFolderName,
  runtimeInfo,
  runtimesFileOf,
  satisfies,
  sharedCopyOf,
  sharedRuntimes,
  sharedRuntimesOf,
  trashFolder,
  validRange,
  type OwnRuntime,
  type RuntimeCandidate,
  type RuntimeRecord,
  type RuntimesFile,
} from '@openartifactsai/harness-kit';
import { isSharedHome } from '@openartifactsai/harness-kit/legacy';
import {
  OpenArtifactsError,
  PROTOCOL_MAX,
  PROTOCOL_MIN,
  type HelloParams,
  type ProtocolRange,
  type RuntimeCheck,
  type RuntimeSource,
  type RuntimeStatus,
  type RuntimeUpdateEvent,
  type RuntimeUpdatePolicy,
  type RuntimeUpdateResult,
} from '@openartifactsai/protocol';
import { embeddingHost } from './embedding-host.ts';
import { cacheProviders, providersExpected } from './media/package.ts';
import { ensureDir, files, openArtifactsHome, readJson, writeJson } from './paths.ts';
import { installDelta, planDelta, runtimeFolders } from './runtime-delta.ts';
import {
  DEFAULT_REGISTRY,
  RUNTIME_PACKAGE,
  attestationOf,
  fetchPackument as fetchPackumentFrom,
  installVersion,
  machineOff,
  npmRegistryUrl,
  sha512Of,
  type DownloadProgress,
  type PackageVersion,
  type Packument,
} from './runtime-download.ts';

// The registry, the tarball reader and the install itself live in runtime-download.ts (Node built-ins only), which
// the Doubao plugin's launcher bundles too; they are this module's exports as well.
export {
  DEFAULT_REGISTRY,
  RUNTIME_PACKAGE,
  machineOff,
  machinePolicyFile,
  readTarball,
  safeTarPath,
  verifyIntegrity,
  writeEntries,
  type InstallRecord,
  type PackageVersion,
  type Packument,
  type TarEntry,
} from './runtime-download.ts';

/** How often a background check may run. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60_000;
/** How long adapters' protocol ranges count for an update's compatibility. */
const ADAPTER_MEMORY_MS = 90 * 24 * 60 * 60_000;
/** Shared runtimes kept in a home that several apps use, besides the one running. */
const KEEP_SHARED = 3;
/** An update waits at most this long for the media providers of the new version, which it downloads beside it. */
const PROVIDERS_WAIT_MS = 5_000;
/** Old shared runtimes are looked for this long after the daemon's start (the one before it has left by then)… */
const PRUNE_DELAY_MS = 60_000;
/** …and this often after that, for one that was still in use. */
const PRUNE_INTERVAL_MS = 60 * 60_000;

/** `<home>/runtime-update.json`: the last check. */
export const runtimeCheckFile = (): string => join(openArtifactsHome(), 'runtime-update.json');

/** Appends a line to the daemon log (installs and switches are recorded there, design 13). */
export function runtimeLog(line: string): void {
  try {
    ensureDir(files.logs());
    appendFileSync(files.daemonLog(), `[${new Date().toISOString()}] runtime: ${line}\n`);
  } catch {
    /* nowhere to log */
  }
}

// ---- settings and policy --------------------------------------------------------------------------------------------

/** `settings.json`'s `runtime`: what the person set. */
export interface RuntimeSettings {
  update?: RuntimeUpdatePolicy;
  pin?: string;
  registry?: string;
}

const POLICIES: readonly RuntimeUpdatePolicy[] = ['auto', 'prompt', 'bundled'];
const isPolicy = (value: unknown): value is RuntimeUpdatePolicy => POLICIES.includes(value as RuntimeUpdatePolicy);

/** The person's runtime settings. */
export function runtimeSettings(): RuntimeSettings {
  const saved = readJson<{ runtime?: Record<string, unknown> } | null>(files.settings(), null)?.runtime ?? {};
  return {
    ...(isPolicy(saved.update) ? { update: saved.update } : {}),
    ...(typeof saved.pin === 'string' && validRange(saved.pin) ? { pin: saved.pin.trim() } : {}),
    ...(typeof saved.registry === 'string' && saved.registry ? { registry: saved.registry } : {}),
  };
}

/** Changes `settings.json`'s `runtime`: a value sets its key, `null` removes it. */
export function saveRuntimeSettings(patch: { [K in keyof RuntimeSettings]?: RuntimeSettings[K] | null }): void {
  const saved = readJson<Record<string, unknown> | null>(files.settings(), {}) ?? {};
  const runtime: Record<string, unknown> = { ...((saved.runtime as Record<string, unknown>) ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete runtime[key];
    else if (value !== undefined) runtime[key] = value;
  }
  const next = { ...saved, runtime };
  if (!Object.keys(runtime).length) delete (next as { runtime?: unknown }).runtime;
  writeJson(files.settings(), next);
}

/** The policies the registered adapters said, by harness (folders that are gone and the daemon's own entry left out). */
function adapterPolicies(): Map<string, RuntimeUpdatePolicy> {
  const home = openArtifactsHome();
  const missing = new Set(missingRuntimes(home).map((r) => r.dir));
  const out = new Map<string, RuntimeUpdatePolicy>();
  for (const record of readRuntimesFile(home).runtimes) {
    if (!record.update || missing.has(record.dir) || record.harness === 'daemon') continue;
    const harness = record.harness ?? record.dir;
    // One harness with several runtimes: its most conservative word counts.
    const seen = out.get(harness);
    if (!seen || STRICTNESS[record.update] > STRICTNESS[seen]) out.set(harness, record.update);
  }
  return out;
}

const STRICTNESS: Record<RuntimeUpdatePolicy, number> = { auto: 0, prompt: 1, bundled: 2 };

/**
 * The update policy in effect: machine off, else the person's setting, else the adapters', else `prompt`.
 *
 * Among adapters, one that says `bundled` (it ships its own runtime and updates it itself) abstains: it speaks for its own
 * runtime, not for the computer, so installing it does not silence updates for every other host. Of the others the more
 * conservative wins (`prompt` over `auto`). Only when every registered adapter says `bundled` is the result `bundled`.
 */
export function effectivePolicy(env: NodeJS.ProcessEnv = process.env): RuntimeStatus['policy'] {
  if (machineOff(env)) return { update: 'off', source: 'machine' };
  const own = runtimeSettings().update;
  if (own) return { update: own, source: 'settings' };
  const said = [...adapterPolicies().values()];
  if (!said.length) return { update: 'prompt', source: 'default' };
  const voting = said.filter((p) => p !== 'bundled');
  if (!voting.length) return { update: 'bundled', source: 'adapter' };
  return { update: voting.reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a)), source: 'adapter' };
}

/** The harnesses whose adapter said `bundled`: they get no `runtime/update` event (they update their own runtime). */
export function bundledHarnesses(): Set<string> {
  return new Set([...adapterPolicies()].filter(([, policy]) => policy === 'bundled').map(([harness]) => harness));
}

/** Whether a host may update the runtime over the Harness API: not when the person said `bundled` or the computer is off. */
export function hostUpdateRefusal(env: NodeJS.ProcessEnv = process.env): OpenArtifactsError | null {
  const off = machineOff(env);
  if (off) return new OpenArtifactsError('not_granted', `Runtime updates are switched off for this computer (${off}).`, { fix: 'Ask whoever manages this computer.' });
  if (runtimeSettings().update === 'bundled')
    return new OpenArtifactsError('not_granted', 'The person set runtime updates to bundled; a host may not update the runtime.', {
      fix: 'The person can run `open-artifacts runtime update` themselves, or change the setting with `open-artifacts runtime policy`.',
    });
  return null;
}

// ---- the registry ---------------------------------------------------------------------------------------------------

/**
 * The registry updates come from: `$OPEN_ARTIFACTS_REGISTRY`, `settings.json` `runtime.registry`, then npm's own
 * configuration (`npmRegistryUrl` in runtime-download.ts: the scope's and the plain `registry` of the variables, the
 * user `.npmrc` and the global npmrc a variable names), then {@link DEFAULT_REGISTRY}. Always ends with `/`.
 */
export function registryUrl(env: NodeJS.ProcessEnv = process.env): string {
  return npmRegistryUrl(env, env.OPEN_ARTIFACTS_REGISTRY || runtimeSettings().registry);
}

/** Fetches the package's metadata from `registry`. */
export function fetchPackument(registry: string = registryUrl()): Promise<Packument> {
  return fetchPackumentFrom(registry);
}

/** The protocol ranges an update must speak: this build's and every adapter's seen in the last 90 days. */
export function requiredProtocols(now = Date.now()): ProtocolRange[] {
  const ranges: ProtocolRange[] = [{ min: PROTOCOL_MIN, max: PROTOCOL_MAX }];
  for (const entry of Object.values(readRuntimesFile(openArtifactsHome()).adapters ?? {})) {
    const seen = Date.parse(entry.seenAt);
    if (!Number.isFinite(seen) || now - seen <= ADAPTER_MEMORY_MS) ranges.push(entry.protocols);
  }
  return ranges;
}

/** Why a version of the package may not be installed here, or `null` when it may. */
export function unusable(manifest: PackageVersion | undefined, options: { pin?: string | null; required: ProtocolRange[]; exact?: boolean }): string | null {
  if (!manifest || !parseVersion(manifest.version)) return 'not a version of the package';
  if (manifest.deprecated) return 'deprecated';
  if (!options.exact && isPrerelease(manifest.version)) return 'a pre-release';
  if (options.pin && !satisfies(manifest.version, options.pin)) return `outside the pin ${options.pin}`;
  const node = manifest.engines?.node;
  if (node && validRange(node) && !satisfies(process.versions.node, node)) return `needs Node ${node}`;
  const protocols = packageProtocols(manifest) ?? LEGACY_PROTOCOLS;
  if (!options.required.every((range) => rangesMeet(range, protocols))) return `speaks Harness API ${protocols.min}–${protocols.max}, which an adapter here does not`;
  if (!manifest.dist?.tarball || !sha512Of(manifest.dist.integrity).length) return 'no tarball with a sha512 integrity';
  return null;
}

/** The newest usable version newer than `newerThan` (or exactly `version`), or `null`. */
export function chooseVersion(packument: Packument, options: { pin?: string | null; required: ProtocolRange[]; newerThan?: string | null; version?: string }): PackageVersion | null {
  const versions = packument.versions ?? {};
  if (options.version) {
    const manifest = versions[options.version];
    const why = unusable(manifest, { ...options, pin: null, exact: true });
    if (why) throw new OpenArtifactsError('not_found', `${RUNTIME_PACKAGE}@${options.version} cannot be installed here: ${why}.`);
    return manifest!;
  }
  let best: PackageVersion | null = null;
  for (const manifest of Object.values(versions)) {
    if (unusable(manifest, options)) continue;
    if (options.newerThan && compareVersions(manifest.version, options.newerThan) <= 0) continue;
    if (!best || compareVersions(manifest.version, best.version) > 0) best = manifest;
  }
  return best;
}

// ---- installing -----------------------------------------------------------------------------------------------------

/** What {@link installFromRegistry} takes besides the version and the registry. */
export interface RegistryInstallOptions {
  /** The caller's own runtime: a delta may be applied to it. */
  own?: OwnRuntime;
  /** Told how the download goes. It starts again from 0 when a delta gives way to the whole package. */
  progress?: DownloadProgress;
  /** Whether a delta may be used (default: when this Node can read one). */
  deltas?: boolean;
}

/**
 * Installs one version from the registry into the shared folder. With a runtime here that the version has a delta from,
 * by that delta (`installDelta`); else, or when that fails in any way, by the version's tarball (`installVersion`).
 * Either way what is installed is checked against the registry's metadata of the version, and nothing is left behind
 * when a step fails. A version already there is not downloaded again.
 */
export async function installFromRegistry(manifest: PackageVersion, registry: string, options: RegistryInstallOptions = {}): Promise<string> {
  const home = openArtifactsHome();
  const install = { home, log: runtimeLog, ...(options.progress ? { progress: options.progress } : {}) };
  const plan = sharedCopyOf(home, manifest.version) ? null : planDelta(manifest, { home, ...(options.own ? { own: options.own } : {}), ...(options.deltas === undefined ? {} : { readable: options.deltas }) });
  if (plan) {
    try {
      return await installDelta(manifest, registry, plan, install);
    } catch (error) {
      runtimeLog(`no update to ${manifest.version} by a delta from ${plan.from}, downloading the whole package: ${(error as Error)?.message ?? error}`);
    }
  }
  return installVersion(manifest, registry, install);
}

/** A copy being made is called this (`stagingFolder` in the kit). */
const STAGING = '.staging-';
/** What is younger may be somebody's who is about to use it: a copy being made, or one just made to start a daemon from. */
const FRESH_MS = 60 * 60_000;
const isFresh = async (dir: string): Promise<boolean> => Date.now() - ((await fsp.stat(dir).catch(() => null))?.mtimeMs ?? Date.now()) <= FRESH_MS;

/** What {@link pruneShared} goes by. */
export interface PruneOptions {
  /** The version of the daemon that runs. */
  running?: string | null;
  /** What a copy of the runtime it runs is called (`runtimeFolderName`); left out: every copy of its version stays. */
  runningName?: string;
  /** Versions that stay whatever their age. */
  keep?: readonly string[];
  /** The home belongs to one app (`host.json`): nobody else starts the older versions. */
  oneApp?: boolean;
}

/**
 * Removes the old shared runtimes and returns their versions, newest first. The newest {@link KEEP_SHARED} stay; in the
 * home of one app, once its daemon runs, only what is not older than that daemon. What stays anywhere: the version that
 * runs and every newer one (the daemon switches to it), `keep`, and the one the person's pin chooses.
 *
 * An app that packages its runtime may change which built-in types are in it and not its version: in its home, a copy of
 * the version that runs with other types is an old one too, unless it was made just now (to start the next daemon from).
 *
 * A folder is renamed first and then deleted, because an entry that is there makes it a runtime. One that cannot be
 * renamed (on Windows, while a process works in it) stays whole until the next time.
 */
export async function pruneShared(options: PruneOptions = {}): Promise<string[]> {
  const home = openArtifactsHome();
  const root = sharedRuntimesOf(home);
  const running = options.running ?? null;
  const pin = readRuntimePin(home);
  const shared = sharedRuntimes(home);
  const pinned = pin ? shared.find((r) => satisfies(r.version, pin))?.version : undefined;
  const removed: string[] = [];
  const gone = new Set<string>();
  for (const runtime of shared.slice(options.oneApp && running ? 0 : KEEP_SHARED)) {
    const { version } = runtime;
    if (version === pinned || options.keep?.includes(version)) continue;
    const order = running ? compareVersions(version, running) : -1;
    const otherTypes = order === 0 && options.oneApp && !!options.runningName && basename(runtime.dir!) !== options.runningName && !(await isFresh(runtime.dir!));
    if (order >= 0 && !otherTypes) continue;
    try {
      await fsp.rename(runtime.dir!, trashFolder(home, basename(runtime.dir!)));
    } catch {
      continue;
    }
    removed.push(version);
    gone.add(resolve(runtime.dir!));
  }
  if (gone.size) {
    const file = readRuntimesFile(home);
    const runtimes = file.runtimes.filter((r) => !gone.has(resolve(r.dir)));
    if (runtimes.length < file.runtimes.length) writeJson(runtimesFileOf(home), { ...file, runtimes });
  }
  for (const name of await fsp.readdir(root).catch(() => [] as string[])) {
    const dir = join(root, name);
    const left = name.startsWith(TRASH_PREFIX) || (name.startsWith(STAGING) && !(await isFresh(dir)));
    // One that is not all gone is no runtime any more: the next time takes the rest.
    if (left) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
  return removed;
}

// ---- checking and updating ------------------------------------------------------------------------------------------

/** The newest runtime on this computer (any source), or `null`. */
function newestLocal(own?: OwnRuntime): string | null {
  const all = runtimeCandidates(openArtifactsHome(), own).map((c) => c.version);
  return all.sort((a, b) => compareVersions(b, a))[0] ?? null;
}

/** The last check (`runtime-update.json`), or `null`. */
export function lastCheck(): RuntimeCheck | null {
  const saved = readJson<RuntimeCheck | null>(runtimeCheckFile(), null);
  return saved && typeof saved.at === 'string' ? saved : null;
}

/** Whether a background check is due: never checked, or the last one is older than a day. */
export function checkDue(now = Date.now()): boolean {
  const at = Date.parse(lastCheck()?.at ?? '');
  return !Number.isFinite(at) || now - at >= CHECK_INTERVAL_MS || at > now;
}

/** What the last check says of the version it found, besides its number ({@link RuntimeCheck}). */
function offerOf(manifest: PackageVersion, newest: string | null, options: { own?: OwnRuntime; deltas?: boolean }): Omit<RuntimeCheck, 'at' | 'available' | 'error'> {
  const says = manifest.openArtifacts ?? {};
  const delta = planDelta(manifest, { home: openArtifactsHome(), ...(options.own ? { own: options.own } : {}), ...(options.deltas === undefined ? {} : { readable: options.deltas }) });
  const size = delta?.size ?? says.size;
  const desktop = (says.requires as { desktop?: unknown } | null | undefined)?.desktop;
  return {
    attestation: attestationOf(manifest),
    ...(Number.isSafeInteger(size) && (size as number) > 0 ? { size: size as number } : {}),
    ...(newest && typeof says.importantSince === 'string' && parseVersion(says.importantSince) && compareVersions(newest, says.importantSince) < 0 ? { important: true } : {}),
    ...(typeof desktop === 'string' && parseVersion(desktop) ? { requires: { desktop } } : {}),
  };
}

/**
 * Asks the registry whether a compatible version newer than every runtime here exists, and records the answer
 * (also a failure) in `runtime-update.json`. Sends only the metadata request.
 */
export async function checkForUpdate(options: { own?: OwnRuntime; deltas?: boolean } = {}): Promise<RuntimeCheck & { manifest?: PackageVersion }> {
  const at = new Date().toISOString();
  try {
    const packument = await fetchPackument(registryUrl());
    const newest = newestLocal(options.own);
    const manifest = chooseVersion(packument, { pin: runtimeSettings().pin ?? null, required: requiredProtocols(), newerThan: newest });
    const check: RuntimeCheck = { at, available: manifest?.version ?? null, ...(manifest ? offerOf(manifest, newest, options) : {}) };
    writeJson(runtimeCheckFile(), check);
    return { ...check, ...(manifest ? { manifest } : {}) };
  } catch (error) {
    const check: RuntimeCheck = { at, available: null, error: (error as Error)?.message ?? String(error) };
    writeJson(runtimeCheckFile(), check);
    return check;
  }
}

/** What {@link updateRuntime} takes. */
export interface UpdateOptions {
  /** Exactly this version; left out: the newest compatible one. */
  version?: string;
  own?: OwnRuntime;
  /** The version of the daemon that runs. */
  running?: string | null;
  /** Told how the download of `version` goes ({@link RegistryInstallOptions.progress}); first before it starts. */
  progress?: (version: string, received: number, total: number | null) => void;
  /** Whether a delta may be used (default: when this Node can read one). */
  deltas?: boolean;
}

/**
 * Installs the newest compatible version newer than every runtime here (or exactly `version`) into the shared folder.
 * Refused when updates are off for the whole computer. Errors (integrity, a bad tarball, an interrupted download) are
 * thrown and nothing is installed.
 */
export async function updateRuntime(options: UpdateOptions = {}): Promise<RuntimeUpdateResult> {
  const off = machineOff();
  if (off) throw new OpenArtifactsError('not_granted', `Runtime updates are switched off for this computer (${off}).`, { fix: 'Ask whoever manages this computer.' });
  const registry = registryUrl();
  const packument = await fetchPackument(registry);
  const newest = newestLocal(options.own);
  const manifest = chooseVersion(packument, { pin: runtimeSettings().pin ?? null, required: requiredProtocols(), newerThan: newest, ...(options.version ? { version: options.version } : {}) });
  const available = manifest && (!newest || compareVersions(manifest.version, newest) > 0) ? manifest.version : null;
  writeJson(runtimeCheckFile(), { at: new Date().toISOString(), available, ...(manifest ? offerOf(manifest, newest, options) : {}) } satisfies RuntimeCheck);
  if (!manifest) return { installed: null, pending: false, message: `Open Artifacts ${newest ?? ''} is the newest compatible runtime; nothing to update.`.replace('  ', ' ') };
  const progress = options.progress;
  progress?.(manifest.version, 0, null);
  const providers = fetchProviders(manifest.version, registry, options.own);
  const dir = await installFromRegistry(manifest, registry, {
    ...(options.own ? { own: options.own } : {}),
    ...(options.deltas === undefined ? {} : { deltas: options.deltas }),
    ...(progress ? { progress: (received: number, total: number | null) => progress(manifest.version, received, total) } : {}),
  });
  await providers;
  await pruneShared({ keep: [manifest.version], running: options.running ?? null, oneApp: !!embeddingHost() });
  const pending = !!options.running && compareVersions(manifest.version, options.running) > 0;
  return {
    installed: manifest.version,
    pending,
    message: pending
      ? `Installed Open Artifacts ${manifest.version} in ${dir}; the daemon (${options.running}) switches to it once no page is open and no tool call runs.`
      : `Installed Open Artifacts ${manifest.version} in ${dir}; it starts the next time the daemon starts.`,
  };
}

/**
 * Downloads the media providers of a new runtime version beside it, when this computer has had use for them
 * (`providersExpected`): the npm package of a runtime carries none, and the daemon of that version looks for its own.
 * Never throws: without them the daemon downloads them at their first use. Settles when they are there or cannot be had,
 * and after {@link PROVIDERS_WAIT_MS} at the latest, so an update does not hang on them.
 */
async function fetchProviders(version: string, registry: string, own: OwnRuntime | undefined): Promise<void> {
  if (!providersExpected(runtimeFolders(openArtifactsHome(), own))) return;
  const cached = cacheProviders(version, registry).catch((error: unknown) => runtimeLog(`the media providers ${version} are downloaded at their first use: ${(error as Error)?.message ?? error}`));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([cached, new Promise<void>((done) => (timer = setTimeout(done, PROVIDERS_WAIT_MS)))]);
  clearTimeout(timer);
}

// ---- status ---------------------------------------------------------------------------------------------------------

const sourceOf = (c: RuntimeCandidate): RuntimeSource => ({ source: c.source, dir: c.dir, version: c.version, protocols: c.protocols, ...(c.types ? { types: c.types } : {}), ...(c.harness ? { harness: c.harness } : {}) });

/** The runtimes, the policy and the last check, as `runtime status` shows them. */
export function runtimeStatus(options: { running: string | null; own?: OwnRuntime; pending?: string | null }): RuntimeStatus {
  const home = openArtifactsHome();
  const candidates = runtimeCandidates(home, options.own);
  const pin = readRuntimePin(home);
  const selected = rankRuntimes(candidates, { protocols: options.own?.protocols ?? { min: PROTOCOL_MIN, max: PROTOCOL_MAX }, pin })[0] ?? null;
  const pending = options.pending !== undefined ? options.pending : options.running && selected && compareVersions(selected.version, options.running) > 0 ? selected.version : null;
  return {
    running: options.running,
    selected: selected ? sourceOf(selected) : null,
    runtimes: candidates.map(sourceOf),
    missing: missingRuntimes(home).map((r) => ({ dir: r.dir, version: r.version, ...(r.harness ? { harness: r.harness } : {}) })),
    policy: effectivePolicy(),
    pin,
    registry: registryUrl(),
    check: lastCheck(),
    pending,
  };
}

/** `runtime status` for a person. */
export function runtimeStatusText(status: RuntimeStatus): string {
  const lines: string[] = [];
  lines.push(status.running ? `Daemon: ${status.running} (running)` : 'Daemon: not running');
  lines.push(status.selected ? `Starts: ${status.selected.version} (${status.selected.source}${status.selected.dir ? `, ${status.selected.dir}` : ''})` : 'Starts: no runtime found');
  if (status.pending) lines.push(`Pending: ${status.pending}, once the daemon is idle (no open page, no tool call running)`);
  lines.push('Runtimes:');
  for (const r of status.runtimes) lines.push(`  ${r.version.padEnd(12)} ${r.source.padEnd(10)} protocol ${r.protocols.min}–${r.protocols.max}  ${r.dir ?? '(this command)'}${r.harness ? `  [${r.harness}]` : ''}${r.types ? `  only ${r.types.join(', ')}` : ''}`);
  for (const m of status.missing) lines.push(`  ${m.version.padEnd(12)} gone       ${m.dir}${m.harness ? `  [${m.harness}]` : ''} (skipped)`);
  const policy = status.policy.update === 'off' ? 'off for this computer' : status.policy.update;
  lines.push(`Updates: ${policy} (${status.policy.source})${status.pin ? `, pinned to ${status.pin}` : ''}, from ${status.registry}`);
  const check = status.check;
  if (!check) lines.push('Last check: never');
  else if (check.error) lines.push(`Last check: ${check.at}, failed: ${check.error}`);
  else if (check.available) {
    const att = check.attestation;
    // The check stays as it was made until the next one: once the version is here, nothing is left to download.
    const here = status.runtimes.some((runtime) => runtime.version === check.available);
    const size = check.size && !here ? `, about ${Math.max(check.size / 1_000_000, 0.1).toFixed(1)} MB to download` : '';
    lines.push(`Last check: ${check.at}, ${check.available} is available (open-artifacts runtime update)${size}`);
    if (check.important && !here) lines.push('  Important: the runtimes here are older than a version you should not stay below.');
    if (check.requires?.desktop && !here) lines.push(`  Needs Open Artifacts Desktop ${check.requires.desktop} or later, where it is installed.`);
    lines.push(`  Provenance attestation: ${att?.present ? `listed by the registry (${att.predicateType ?? 'unknown kind'}), not verified here` : 'none listed'}; the tarball is checked against the registry's sha512 integrity.`);
  } else lines.push(`Last check: ${check.at}, up to date`);
  return lines.join('\n');
}

// ---- the daemon's side ----------------------------------------------------------------------------------------------

/** Options of {@link RuntimeManager}. */
export interface RuntimeManagerOptions {
  /** This daemon's version. */
  version: string;
  /** This daemon's own runtime (its folder is registered at start). */
  own?: OwnRuntime;
  log: (line: string) => void;
  /** Sends an event to subscribed adapters, except those of the harnesses in `skip`. */
  broadcast: (event: RuntimeUpdateEvent, skip: ReadonlySet<string>) => void;
  /** Whether nothing would be cut off by a switch: no open page, no tool call or long action running. */
  idle: () => boolean;
  /** The harnesses with an adapter connected now. */
  connected: () => string[];
  /** Hands over to another runtime: closes this daemon and starts `bin` with `env`. */
  switchTo: (candidate: RuntimeCandidate, env: NodeJS.ProcessEnv) => void;
  /** The first background check waits this long after the start, ms (default 10 min). */
  checkDelayMs?: number;
}

/** Validates `hello`'s `runtime`: an absolute runtime folder of a version. */
function runtimeOfHello(value: unknown): { dir: string; version: string; update?: RuntimeUpdatePolicy } | null {
  const runtime = value as { dir?: unknown; version?: unknown; update?: unknown } | null;
  if (!runtime || typeof runtime !== 'object' || typeof runtime.dir !== 'string' || !isAbsolute(runtime.dir) || typeof runtime.version !== 'string' || !parseVersion(runtime.version)) return null;
  return { dir: resolve(runtime.dir), version: runtime.version, ...(isPolicy(runtime.update) ? { update: runtime.update } : {}) };
}

/**
 * The daemon's runtime work: records what adapters say in `hello`, copies the newest runtime a host brought into the
 * shared folder, checks for updates as the policy says, and switches to a newer runtime once idle.
 */
export class RuntimeManager {
  private readonly options: RuntimeManagerOptions;
  private readonly startedAt = Date.now();
  private checking: Promise<unknown> | null = null;
  private copying: Promise<unknown> | null = null;
  private pruning: Promise<unknown> | null = null;
  private pruneAt = this.startedAt + PRUNE_DELAY_MS;
  private autoInstalling: Promise<unknown> | null = null;
  /** The one install that runs: what was asked for (`null`: the newest), and its end. */
  private updating: { version: string | null; done: Promise<RuntimeUpdateResult> } | null = null;
  /** How far its download is (`RuntimeStatus.download`). */
  private download: RuntimeStatus['download'] | null = null;
  private switching = false;
  private closed = false;

  constructor(options: RuntimeManagerOptions) {
    this.options = options;
  }

  /** At start: registers the daemon's own runtime folder, when it runs from one. */
  start(): void {
    if (this.options.own?.dir) this.register({ dir: this.options.own.dir, version: this.options.own.version, harness: 'daemon' });
  }

  private writeFile(mutate: (file: RuntimesFile) => void): void {
    const home = openArtifactsHome();
    const file = readRuntimesFile(home);
    mutate(file);
    writeJson(runtimesFileOf(home), file);
  }

  /** What an adapter said in `hello`: its protocol range, and the runtime it carries. */
  hello(harness: string, params: Pick<HelloParams, 'protocols' | 'runtime'>): void {
    const protocols = protocolRangeOf(params.protocols) ?? LEGACY_PROTOCOLS;
    this.writeFile((file) => {
      file.adapters = { ...file.adapters, [harness]: { protocols, seenAt: new Date().toISOString() } };
    });
    if (params.runtime === undefined) return;
    const runtime = runtimeOfHello(params.runtime);
    if (!runtime) return this.options.log(`runtime: ${harness} said a runtime that is not { dir (absolute), version }; not recorded`);
    const info = runtimeInfo(runtime.dir);
    if (!info) return this.options.log(`runtime: ${harness}'s runtime ${runtime.dir} has no ${RUNTIME_ENTRY.split(sep).join('/')}; not recorded`);
    if (info.version && info.version !== runtime.version) return this.options.log(`runtime: ${harness} says ${runtime.version} but ${runtime.dir} is ${info.version}; not recorded`);
    if (info.types && isSharedHome(openArtifactsHome())) return this.options.log(`runtime: ${harness}'s runtime ${runtime.dir} was packaged with ${info.types.join(', ')} only, and this home is for every agent app here; not recorded`);
    this.register({ ...runtime, harness });
  }

  /** Records a runtime in `runtimes.json` (one entry per folder) and copies it into the shared folder when it is the newest. */
  register(record: RuntimeRecord): void {
    this.writeFile((file) => {
      file.runtimes = [...file.runtimes.filter((r) => resolve(r.dir) !== resolve(record.dir)), { ...record, seenAt: new Date().toISOString() }];
    });
    this.adopt(record);
  }

  /**
   * Copies a registered runtime into `<home>/runtime/<version>/` when it is newer than every shared one with its built-in
   * types and is complete (`vendor/open-artifacts.mjs` beside the entry, or the old bundle of a 0.22 runtime), so the
   * machine keeps it after its host is gone.
   */
  private adopt(record: RuntimeRecord): void {
    const home = openArtifactsHome();
    if (this.copying || !isWholeRuntime(record.dir)) return;
    if (resolve(record.dir).startsWith(resolve(sharedRuntimesOf(home)) + sep)) return;
    const types = runtimeInfo(record.dir)?.types;
    if (sharedRuntimes(home).some((kept) => coversTypes(kept.types, types) && compareVersions(kept.version, record.version) >= 0)) return;
    // The same copy the kit makes before it starts a runtime its host replaces in place (`OwnRuntime.copy`).
    this.copying = keepRuntimeCopy(home, record.dir, record.version)
      .then(async (dir) => {
        this.options.log(`runtime: kept a copy of ${record.harness ?? 'a host'}'s runtime ${record.version} in ${dir}`);
        await this.prune([record.version]);
      })
      .catch((error: unknown) => {
        this.options.log(`runtime: could not copy ${record.dir}: ${(error as Error)?.message ?? error}`);
      })
      .finally(() => {
        this.copying = null;
      });
  }

  /** Removes the old shared runtimes ({@link pruneShared}), and says which. */
  private async prune(keep: readonly string[] = []): Promise<void> {
    const { version, own } = this.options;
    const removed = await pruneShared({ running: version, runningName: runtimeFolderName(version, ownTypes(own)), keep, oneApp: !!embeddingHost() });
    if (removed.length) this.options.log(`runtime: removed the old runtimes ${removed.join(', ')}`);
  }

  /**
   * Removes old copies a while after the start, then once an hour. The start is when there is something to remove: the
   * kit copies an app's runtime before it starts it, so an updated app's daemon runs from a new copy beside the old one.
   */
  private maybePrune(now: number): void {
    if (this.pruning || this.closed || now < this.pruneAt) return;
    this.pruneAt = now + PRUNE_INTERVAL_MS;
    this.pruning = this.prune()
      .catch((error: unknown) => this.options.log(`runtime: could not remove old runtimes: ${(error as Error)?.message ?? error}`))
      .finally(() => {
        this.pruning = null;
      });
  }

  /** Waits for a copy, check or auto-install in progress (tests, shutdown). */
  async settled(): Promise<void> {
    await this.pruning;
    await this.copying;
    await this.checking;
    await this.autoInstalling;
    await this.updating?.done.catch(() => undefined);
  }

  /** The protocol ranges a runtime this daemon switches to must speak: those of the adapters connected now. */
  private connectedProtocols(): ProtocolRange[] {
    const adapters = readRuntimesFile(openArtifactsHome()).adapters ?? {};
    return this.options.connected().map((name) => adapters[name]?.protocols ?? LEGACY_PROTOCOLS);
  }

  /** The newer runtime this daemon would switch to, or `null`. */
  pendingSwitch(): RuntimeCandidate | null {
    const home = openArtifactsHome();
    const required = this.connectedProtocols();
    // This daemon's own is only what they are measured by: one without a type it has takes nothing over from it.
    const usable = runtimeCandidates(home, this.options.own).filter((c) => c.source !== 'own' && required.every((range) => rangesMeet(c.protocols, range)));
    const best = rankRuntimes(usable, { protocols: { min: 1, max: Number.MAX_SAFE_INTEGER }, pin: readRuntimePin(home) })[0];
    return best && compareVersions(best.version, this.options.version) > 0 ? best : null;
  }

  /** `runtime.status`. */
  status(): RuntimeStatus {
    return {
      ...runtimeStatus({ running: this.options.version, ...(this.options.own ? { own: this.options.own } : {}), pending: this.pendingSwitch()?.version ?? null }),
      ...(this.download ? { download: { ...this.download } } : {}),
    };
  }

  /** Runs a registry check now (ignoring the once-a-day interval) and returns the updated status. Under `auto`, starts downloading an available update in the background. */
  async check(): Promise<RuntimeStatus> {
    const result = await checkForUpdate(this.options.own ? { own: this.options.own } : {});
    if (!result.error && result.available && !this.closed && effectivePolicy().update === 'auto') {
      this.startAutoInstall(result.available);
    }
    return this.status();
  }

  /** Downloads an available update in the background under `auto`, then broadcasts and switches once idle. */
  private startAutoInstall(version: string): void {
    if (this.closed || this.autoInstalling) return;
    const pending = this.pendingSwitch();
    if (pending && compareVersions(pending.version, version) >= 0) {
      this.maybeSwitch();
      return;
    }
    this.autoInstalling = this.update(version)
      .then((result) => {
        if (result.installed && !this.closed) {
          this.options.broadcast({ type: 'runtime/update', current: this.options.version, available: result.installed, installed: true }, bundledHarnesses());
          this.maybeSwitch();
        }
      })
      .catch((error: unknown) => this.options.log(`runtime: background update failed: ${(error as Error)?.message ?? error}`))
      .finally(() => {
        this.autoInstalling = null;
      });
  }

  /**
   * Changes the person's update policy (`auto`, `prompt`, `bundled`, or `default` to clear it). Refused when updates
   * are switched off for the whole computer. Switching to `auto` starts checking/downloading right away.
   */
  setPolicy(policy: RuntimeUpdatePolicy | 'default'): RuntimeStatus {
    const off = machineOff();
    if (off) throw new OpenArtifactsError('not_granted', `Runtime updates are switched off for this computer (${off}).`, { fix: 'Ask whoever manages this computer.' });
    if (policy !== 'default' && !isPolicy(policy)) {
      throw new OpenArtifactsError('invalid_argument', `runtime.policy: policy must be auto, prompt, bundled or default (not ${String(policy)}).`);
    }
    saveRuntimeSettings({ update: policy === 'default' ? null : policy });
    const status = this.status();
    this.options.log(`runtime: policy ${policy} (in effect: ${status.policy.update} from ${status.policy.source})`);
    if (status.policy.update === 'auto' && !this.closed) {
      if (status.pending) {
        this.maybeSwitch();
      } else if (
        status.check?.available &&
        compareVersions(status.check.available, this.options.version) > 0 &&
        (!status.selected?.version || compareVersions(status.check.available, status.selected.version) > 0)
      ) {
        this.startAutoInstall(status.check.available);
      } else if (!this.checking) {
        this.checking = checkForUpdate(this.options.own ? { own: this.options.own } : {})
          .then((check) => {
            if (check.error) return this.options.log(`runtime: update check failed: ${check.error}`);
            if (check.available && !this.closed && effectivePolicy().update === 'auto') this.startAutoInstall(check.available);
          })
          .catch((error: unknown) => this.options.log(`runtime: background update failed: ${(error as Error)?.message ?? error}`))
          .finally(() => {
            this.checking = null;
          });
      }
    }
    return status;
  }

  /**
   * Prepares an immediate switch to a pending newer runtime (even while pages are open), returning a callback for the
   * caller to run once its HTTP reply has flushed. Returns `{ restarting: false, to: null }` when nothing newer waits.
   */
  prepareSwitchNow(): { restarting: false; to: null } | { restarting: true; to: string; run: () => void } {
    if (this.switching || this.closed) return { restarting: false, to: null };
    const next = this.pendingSwitch();
    if (!next) return { restarting: false, to: null };
    this.switching = true;
    const candidates = runtimeCandidates(openArtifactsHome(), this.options.own);
    const env = runtimeEnv(process.env, next, candidates);
    return {
      restarting: true,
      to: next.version,
      run: () => {
        if (this.closed) return;
        this.options.log(`runtime: switching from ${this.options.version} to ${next.version} (${next.dir ?? next.bin}, requested)`);
        this.options.switchTo(next, env);
      },
    };
  }

  private async runUpdate(version: string | null): Promise<RuntimeUpdateResult> {
    try {
      const result = await updateRuntime({
        ...(version ? { version } : {}),
        ...(this.options.own ? { own: this.options.own } : {}),
        running: this.options.version,
        progress: (target, received, total) => {
          this.download = { version: target, received, total };
        },
      });
      this.options.log(`runtime: ${result.message}`);
      return result;
    } finally {
      this.download = null;
    }
  }

  /** Whether the install that runs is the one `version` asks for (`null`: the newest there is). */
  private sameUpdate(version: string | null): boolean {
    const running = this.updating!.version;
    if (version === running) return true;
    // One of the two named it: the newest the last check knows, or the version the running one turned out to install.
    return version === null ? running === lastCheck()?.available : version === this.download?.version;
  }

  /**
   * Downloads and installs now (`runtime.update` from a host or the home page, or the policy `auto`; unless off for the
   * computer); the switch follows once idle. Who asks while it runs for the same version gets the same answer; another
   * version waits for its turn.
   */
  async update(version?: string): Promise<RuntimeUpdateResult> {
    const wanted = version ?? null;
    while (this.updating) {
      if (this.sameUpdate(wanted)) return this.updating.done;
      await this.updating.done.catch(() => undefined);
    }
    const done = this.runUpdate(wanted).finally(() => {
      this.updating = null;
    });
    this.updating = { version: wanted, done };
    return done;
  }

  /** Answers the Harness API's `runtime.*` calls. */
  async call(method: string, raw: Record<string, unknown>): Promise<unknown> {
    if (method === 'runtime.status') return this.status();
    if (method === 'runtime.update') {
      const version = typeof raw.version === 'string' && raw.version ? raw.version : undefined;
      if (version && !parseVersion(version)) throw new OpenArtifactsError('invalid_argument', 'runtime.update: version is x.y.z.');
      // A host does not override the person: refused under their `bundled` or when the computer is off.
      const refusal = hostUpdateRefusal();
      if (refusal) throw refusal;
      return this.update(version);
    }
    throw new OpenArtifactsError('method_not_found', `Unknown method ${method}.`);
  }

  /** Runs a background check when the policy and the once-a-day limit allow, and acts on what it finds. */
  maybeCheck(now = Date.now()): void {
    if (this.checking || this.closed) return;
    const policy = effectivePolicy().update;
    if (policy === 'off' || policy === 'bundled') return;
    if (now - this.startedAt < (this.options.checkDelayMs ?? 10 * 60_000) || !checkDue(now)) return;
    this.checking = checkForUpdate(this.options.own ? { own: this.options.own } : {})
      .then(async (check) => {
        if (check.error) return this.options.log(`runtime: update check failed: ${check.error}`);
        if (!check.available || this.closed) return;
        if (policy === 'auto') {
          const result = await this.update(check.available);
          if (result.installed) this.options.broadcast({ type: 'runtime/update', current: this.options.version, available: result.installed, installed: true }, bundledHarnesses());
        } else {
          this.options.log(`runtime: ${check.available} is available (policy prompt: nothing downloaded)`);
          this.options.broadcast({ type: 'runtime/update', current: this.options.version, available: check.available, installed: false }, bundledHarnesses());
        }
      })
      .catch((error: unknown) => this.options.log(`runtime: background update failed: ${(error as Error)?.message ?? error}`))
      .finally(() => {
        this.checking = null;
      });
  }

  /** Switches to a newer runtime on this computer when the daemon is idle. Returns whether it did. */
  maybeSwitch(): boolean {
    if (this.switching || this.closed) return false;
    const next = this.pendingSwitch();
    if (!next || !this.options.idle()) return false;
    this.switching = true;
    const candidates = runtimeCandidates(openArtifactsHome(), this.options.own);
    this.options.log(`runtime: switching from ${this.options.version} to ${next.version} (${next.dir ?? next.bin})`);
    this.options.switchTo(next, runtimeEnv(process.env, next, candidates));
    return true;
  }

  /** Called from the daemon's timer. */
  tick(now = Date.now()): void {
    this.maybeCheck(now);
    if (!this.maybeSwitch()) this.maybePrune(now);
  }

  close(): void {
    this.closed = true;
  }
}

/** Copies a runtime folder (for tests and tools): the folder without the `node_modules` inside it. */
export function copyRuntime(from: string, to: string): void {
  cpSync(from, to, { recursive: true, filter: (path) => copiedFromRuntime(from, path) });
}

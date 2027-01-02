/**
 * The checks `open-artifacts doctor` runs, in order (the runner is `doctor.ts`).
 *
 * To add checks from another module: export a `DoctorCheck[]` there and spread it into {@link DOCTOR_CHECKS} below
 * (stage R's remote checks and the conformance suite come this way). Each finding is one line, and a `warn` or `fail`
 * carries one line of what to do.
 */

import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { api, daemonHealth, findDaemon } from '@openartifactsai/harness-kit';
import { HARNESS_NAME, harnessProviderRef, MEDIA_KINDS, mediaHarnessOf, mediaHarnessRef, type DaemonHealth, type HarnessesResponse, type KeyStorageView, type MediaListResponse, type ModelsListResponse, type SendListResponse, type ToolDefinition } from '@openartifactsai/protocol';
import { AGENT_PLUGIN_CHECKS } from './agent-apps/doctor.ts';
import type { DoctorCheck } from './doctor.ts';
import { CONFORMANCE_CHECKS } from './doctor-conformance.ts';
import { LOCATION_CHECKS } from './doctor-location.ts';
import { REMOTE_CHECKS } from './doctor-remote.ts';
import { SYNC_CHECKS } from './doctor-sync.ts';
import { ownRuntime } from './client.ts';
import { generateOf, harnessProfile } from './harness-profiles.ts';
import { KEY_STORE_WORDS, keyFiles, KeyKeeper, typedKeys } from './key-keeper.ts';
import { cliAvailable } from './models/cli/provider.ts';
import { keyVariableOf, readMedia } from './media/config.ts';
import { providersState } from './media/package.ts';
import { toolSourceDoctor, toolSourceLentLimit, toolSourceWords } from './media/tool-source.ts';
import { files, homeResolution, runnerFacts } from './paths.ts';
import { runtimeStatus } from './runtime.ts';
import { loadSettings } from './settings.ts';
import { TypeRegistry } from './types.ts';

/** The oldest Node.js the runtime runs on. */
const NODE_MIN = [22, 18];

const node: DoctorCheck = {
  id: 'node',
  title: 'Node.js',
  run: () => {
    const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
    const ok = major > NODE_MIN[0]! || (major === NODE_MIN[0] && minor >= NODE_MIN[1]!);
    const facts = runnerFacts();
    // The single-file executable carries its own Node.js: say so, since no `node` need be installed.
    const which = facts.sea ? `Node.js ${process.versions.node} (inside the single-file executable ${facts.execPath})` : `Node.js ${process.versions.node}`;
    return ok
      ? { status: 'ok', message: which }
      : { status: 'fail', message: `${which} is older than ${NODE_MIN.join('.')}`, fix: facts.sea ? 'Update Open Artifacts: this executable carries its own Node.js.' : `Install Node.js ${NODE_MIN.join('.')} or newer.` };
  },
};

const home: DoctorCheck = {
  id: 'home',
  title: 'Open Artifacts home',
  run: ({ home }) => {
    if (!existsSync(home)) return { status: 'warn', message: `The home ${home} does not exist yet`, fix: 'Nothing to do: it is made when the daemon first starts (open-artifacts daemon ensure).' };
    try {
      accessSync(home, constants.W_OK);
    } catch {
      return { status: 'fail', message: `The home ${home} is not writable`, fix: `Give your user write access to ${home} (or set OPEN_ARTIFACTS_HOME to a folder of yours).` };
    }
    // The home from before 0.23 (`~/.agents/open-artifact`) kept where it is: both folders are there, or it could not move.
    const found = homeResolution();
    if (found.path === home && found.fix && (found.choice === 'both' || found.choice === 'move-failed')) return { status: 'warn', message: found.note ?? `Home ${home}`, fix: found.fix };
    return { status: 'ok', message: found.path === home && found.note ? `Home ${home}. ${found.note}` : `Home ${home}` };
  },
};

const daemon: DoctorCheck = {
  id: 'daemon',
  title: 'Daemon',
  run: async ({ daemon }) => {
    const state = await daemon();
    const silent = state ? null : await findDaemon();
    if (silent && !silent.answers) {
      return { status: 'warn', message: `The daemon (pid ${silent.state.pid}) is running but does not answer`, fix: `Run open-artifacts doctor again in a moment. If it still does not answer, check that process ${silent.state.pid} is the daemon (its command line has "daemon run") and end it yourself.` };
    }
    if (!state) return { status: 'warn', message: 'The daemon is not running', fix: 'Nothing to do if no agent is using Open Artifacts; it starts on demand (or: open-artifacts daemon ensure).' };
    const found = [{ status: 'ok' as const, message: `Daemon ${state.version ?? '?'} running at ${state.url} (pid ${state.pid})` }];
    if (process.platform !== 'win32') {
      try {
        const mode = statSync(files.daemon()).mode & 0o777;
        if (mode & 0o077) return [...found, { status: 'fail' as const, message: `daemon.json (which holds the token) is readable by others (mode ${mode.toString(8)})`, fix: `chmod 600 ${files.daemon()}` }];
      } catch {
        /* gone meanwhile */
      }
    }
    return found;
  },
};

/** How the running daemon runs its Node.js type servers (`node-children.ts`), as its health answer says. */
const nodeChildren: DoctorCheck = {
  id: 'node-children',
  title: 'Type server processes',
  run: async ({ daemon }) => {
    const state = await daemon();
    if (!state) return { status: 'n/a', message: 'The daemon is not running' };
    let health: DaemonHealth | null = null;
    try {
      health = (await daemonHealth(state, 3000)) as DaemonHealth;
    } catch {
      return { status: 'warn', message: 'The daemon did not answer its health check', fix: 'Run open-artifacts doctor again; if it persists, restart the daemon (open-artifacts daemon stop).' };
    }
    const choice = health?.nodeChildren;
    if (!choice) return { status: 'n/a', message: `Daemon ${health?.version ?? '?'} does not say how it runs type servers (older than 0.14.1)` };
    const why = choice.reason === 'env' ? 'set by OPEN_ARTIFACTS_NODE_CHILDREN' : choice.reason === 'node' ? 'plain Node.js' : choice.detail;
    return {
      status: 'ok',
      message:
        choice.mode === 'threads'
          ? `Type servers run in worker threads of the daemon (${why}); no memory isolation from the daemon`
          : `Type servers run as child processes (${why})`,
    };
  },
};

const runtime: DoctorCheck = {
  id: 'runtime',
  title: 'Runtime',
  run: async ({ daemon }) => {
    const state = await daemon();
    const status = runtimeStatus({ running: state?.version ?? null, own: ownRuntime() });
    const found: Array<{ status: 'ok' | 'warn' | 'fail'; message: string; fix?: string }> = [];
    if (!status.selected) found.push({ status: 'fail', message: 'No runtime compatible with this command was found', fix: 'Reinstall the agent app plugin, or run: npx @openartifactsai/cli daemon ensure.' });
    else found.push({ status: 'ok', message: `Runtime ${status.selected.version} starts the daemon (${status.selected.source}${status.selected.dir ? `, ${status.selected.dir}` : ''})${status.selected.types ? `, packaged with ${status.selected.types.join(', ')}` : ''}${status.pin ? `, pinned to ${status.pin}` : ''}` });
    if (status.pending) found.push({ status: 'warn', message: `Runtime ${status.pending} is installed; the daemon (${status.running}) switches to it once idle`, fix: 'Nothing to do; close open artifact pages to switch sooner, or run open-artifacts daemon stop.' });
    for (const gone of status.missing) found.push({ status: 'warn', message: `${gone.harness ?? 'A host'} registered runtime ${gone.version} at ${gone.dir}, which is gone`, fix: 'Nothing to do if that app was uninstalled; it is skipped.' });
    const policy = status.policy;
    if (policy.update === 'off') found.push({ status: 'ok', message: 'Runtime updates are off for this computer' });
    else if (status.check?.error) found.push({ status: 'warn', message: `The last update check failed: ${status.check.error}`, fix: `Check the registry (${status.registry}) is reachable, or set OPEN_ARTIFACTS_REGISTRY.` });
    else if (status.check?.available) found.push({ status: 'warn', message: `Runtime ${status.check.available} is available (updates: ${policy.update}, ${policy.source})`, fix: 'Run open-artifacts runtime update.' });
    else found.push({ status: 'ok', message: `Runtime updates: ${policy.update} (${policy.source})${status.check ? `, checked ${status.check.at}` : ', not checked yet'}` });
    return found;
  },
};

const types: DoctorCheck = {
  id: 'types',
  title: 'Artifact types',
  run: () => {
    const registry = new TypeRegistry(loadSettings);
    try {
      const listed = registry.list(process.cwd(), { includeShadowed: true });
      const broken = listed.filter((t) => t.problems?.length);
      if (!listed.length) return { status: 'fail', message: 'No artifact types are installed', fix: 'Reinstall Open Artifacts (its built-in types are missing).' };
      if (!broken.length) return { status: 'ok', message: `${listed.length} artifact types` };
      return broken.map((t) => ({ status: 'warn' as const, message: `Type ${t.id} (${t.dir}): ${t.problems!.join('; ')}`, fix: 'Fix or remove that type folder (open-artifacts types lists them).' }));
    } finally {
      registry.close();
    }
  },
};

const harnessProfileCheck: DoctorCheck = {
  id: 'harness-profile',
  title: 'Harness profile',
  applies: ({ harness }) => !!harness,
  run: ({ harness }) => {
    if (!HARNESS_NAME.test(harness!)) return { status: 'fail', message: `${harness} is not a harness name`, fix: 'A harness name is lowercase letters, digits, . _ -.' };
    const profile = harnessProfile(harness!);
    if (!profile.source) return { status: 'warn', message: `No profile of ${harness}: the defaults apply (agent name "Agent", no session markers)`, fix: `Connect its adapter once (it reports a profile), or add one: open-artifacts harness add <profile.json>.` };
    const markers = profile.markers?.length ? `markers ${profile.markers.join(', ')}` : 'no session markers';
    return { status: 'ok', message: `Profile of ${harness} (${profile.source}): agent "${profile.agentName}", ${markers}` };
  },
};

const harnessAdapter: DoctorCheck = {
  id: 'harness-adapter',
  title: 'Adapter connection',
  applies: ({ harness }) => !!harness,
  run: async ({ harness, daemon }) => {
    const state = await daemon();
    if (!state) return { status: 'warn', message: `No adapter of ${harness} can be connected: the daemon is not running`, fix: `Open ${harness}; its adapter starts the daemon.` };
    const answer = await api<HarnessesResponse>(state, 'harnesses');
    const adapters = (answer.adapters ?? []).filter((a) => a.harness === harness);
    if (!adapters.length) return { status: 'warn', message: `No adapter of ${harness} is connected`, fix: `Open ${harness} (or check its Open Artifacts plugin is installed and enabled).` };
    const sessions = adapters.reduce((n, a) => n + a.sessions.length, 0);
    return { status: 'ok', message: `${adapters.length} adapter${adapters.length === 1 ? '' : 's'} of ${harness} connected, ${sessions} session${sessions === 1 ? '' : 's'} attached` };
  },
};

const WAY_WORDS = { adapter: 'its adapter (sample.create)', mcp: 'its MCP client (sampling/createMessage)', cli: 'its command line (generate)' } as const;

/**
 * Whether the app can answer pages' model calls, and how: the daemon's own list when it runs, else the profile's
 * `generate` and whether its program is on this computer. Looks only: never runs a model.
 */
const harnessGenerate: DoctorCheck = {
  id: 'harness-generate',
  title: 'Model source',
  applies: ({ harness }) => !!harness && HARNESS_NAME.test(harness),
  run: async ({ harness, daemon }) => {
    const name = harness!;
    const title = harnessProfile(name).title || name;
    const state = await daemon();
    if (state) {
      const list = await api<ModelsListResponse>(state, 'models.list').catch(() => null);
      const entry = list?.harnesses?.find((h) => h.provider === harnessProviderRef(name));
      if (entry?.available) return { status: 'ok', message: `${entry.title} can answer pages' model calls, by ${WAY_WORDS[entry.way ?? 'cli']}${entry.stream ? ', streaming' : ''}${entry.tools ? ', with native tools' : ''}` };
      if (entry) return { status: 'warn', message: `${entry.title} cannot answer pages' model calls now: ${entry.reason ?? 'not available'}`, fix: `Open ${entry.title} (its adapter or MCP client connects), or install its command line.` };
      if (list) return { status: 'ok', message: `${title} does not answer pages' model calls (its adapter declares no caps.sample, its MCP client no sampling, its profile no generate)` };
    }
    const generate = generateOf(name);
    if (!generate) return { status: 'ok', message: `${title} has no generate command line${state ? '' : ' (the daemon is not running: a connected adapter or MCP client was not checked)'}` };
    const found = await cliAvailable(generate);
    return found.available
      ? { status: 'ok', message: `${title} can answer pages' model calls by its command line (generate, ${generate.isolation})` }
      : { status: 'warn', message: `${title} cannot answer pages' model calls: ${found.reason}`, fix: `Install ${title}'s command line, or put it on PATH.` };
  },
};

/**
 * Whether the app makes speech, transcripts, pictures, music, sound effects or video for artifacts (its adapter's `caps.media`, `media.create`), and
 * which kinds it is chosen for: from the daemon's own list, nothing run.
 */
const harnessMedia: DoctorCheck = {
  id: 'harness-media',
  title: 'Media source',
  applies: ({ harness }) => !!harness && HARNESS_NAME.test(harness),
  run: async ({ harness, daemon }) => {
    const name = harness!;
    const title = harnessProfile(name).title || name;
    const state = await daemon();
    if (!state) return { status: 'ok', message: `${title}'s media: not checked (the daemon is not running)` };
    const list = await api<MediaListResponse>(state, 'media.list').catch(() => null);
    if (!list) return { status: 'ok', message: `${title}'s media: not checked (the daemon did not list its media sources)` };
    const entry = list.sources.find((s) => s.name === mediaHarnessRef(name));
    if (!entry) return { status: 'ok', message: `${title} makes no media for artifacts (its adapter declares no caps.media)` };
    const chosen = MEDIA_KINDS.filter((kind) => list.default[kind] === entry.name);
    const how = chosen.length ? `the person's ${chosen.join(', ')} source` : `answers the artifacts its sessions make for kinds no source is set up for`;
    if (!entry.available) return { status: 'warn', message: `${entry.label} makes ${entry.kinds.join(', ')} but is not connected now (${how})`, fix: `Open ${entry.label}: its adapter connects.` };
    return { status: 'ok', message: `${entry.label} makes ${entry.kinds.join(', ')} for artifacts by its adapter (media.create); ${how}` };
  },
};

const tools: DoctorCheck = {
  id: 'tools',
  title: 'Tools',
  run: async ({ daemon }) => {
    const state = await daemon();
    if (!state) return { status: 'ok', message: 'Tools: not checked (the daemon is not running)' };
    const answer = await api<{ tools?: ToolDefinition[] }>(state, 'tools');
    const names = new Set<string>((answer.tools ?? []).map((t) => t.name));
    const missing = ['Artifact', 'ArtifactData', 'ArtifactComments'].filter((name) => !names.has(name));
    return missing.length
      ? { status: 'fail', message: `The daemon does not list ${missing.join(', ')}`, fix: 'Restart the daemon (open-artifacts daemon stop), then try again.' }
      : { status: 'ok', message: `Tools: ${[...names].join(', ')}` };
  },
};

/** Settings that do not parse are read as the defaults; say so. */
const settings: DoctorCheck = {
  id: 'settings',
  title: 'Settings',
  run: ({ home }) => {
    const file = join(home, 'settings.json');
    if (!existsSync(file)) return { status: 'ok', message: 'Settings: the defaults (no settings.json)' };
    try {
      JSON.parse(readFileSync(file, 'utf8'));
      return { status: 'ok', message: `Settings: ${file}` };
    } catch (error) {
      return { status: 'fail', message: `settings.json is not valid JSON (${(error as Error).message})`, fix: `Fix or remove ${file}; until then the defaults apply.` };
    }
  },
};

/**
 * Who makes speech, transcripts, pictures, music, sound effects and video for artifacts: read from `models.json` and the providers package's place,
 * nothing run and nothing sent (a source is tested by the person, in Settings or with `open-artifacts media test`).
 */
const media: DoctorCheck = {
  id: 'media',
  title: 'Media sources',
  run: () => {
    const config = readMedia();
    const pkg = providersState();
    const found: Array<{ status: 'ok' | 'warn' | 'fail'; message: string; fix?: string }> = [];
    for (const kind of MEDIA_KINDS) {
      const name = config.default?.[kind];
      const source = name ? config.sources[name] : undefined;
      const app = name ? mediaHarnessOf(name) : null;
      if (app) {
        found.push({ status: 'ok', message: `${kind}: the agent app ${app}, by its adapter (while it is connected)` });
        continue;
      }
      if (!name || !source) {
        found.push({ status: 'ok', message: `${kind}: no source (an artifact's own app answers it when its adapter makes it; else artifacts do without it)` });
        continue;
      }
      // A tool of a connector: whether connectors.json sets it up (nothing started).
      if (source.tool) {
        const state = toolSourceDoctor(source);
        const limit = state.ok ? toolSourceLentLimit(source, kind) : '';
        found.push(
          limit
            ? { status: 'warn', message: `${kind}: ${name} (${toolSourceWords(source, kind)}); ${state.message}; but ${limit}`, fix: `Bind the tool from a connector of connectors.json, use a mapping that starts the job and asks after it (wait), or choose another ${kind} source in Settings > Models.` }
            : state.ok
              ? { status: 'ok', message: `${kind}: ${name} (${toolSourceWords(source, kind)}); ${state.message}` }
              : { status: 'warn', message: `${kind}: ${name} (${toolSourceWords(source, kind)}): ${state.message}`, fix: `Set up the connector in connectors.json, or choose another ${kind} source in Settings > Models.` },
        );
        continue;
      }
      const what = source.provider ? `provider ${source.provider}` : `command ${source.command?.[0] ?? ''}`;
      const variable = keyVariableOf(source.apiKey);
      if (variable && !process.env[variable]) {
        found.push({ status: 'warn', message: `${kind}: ${name} (${what}) takes its key from the variable ${variable}, which is not set here`, fix: `Set ${variable} where the daemon starts, or give ${name} its key in Settings > Models.` });
      } else if (source.provider && !pkg.available) {
        found.push({ status: 'ok', message: `${kind}: ${name} (${what}); the providers package is downloaded on first use` });
      } else {
        found.push({ status: 'ok', message: `${kind}: ${name} (${what})` });
      }
    }
    if (pkg.available) found.push({ status: 'ok', message: `Providers package ${pkg.version ?? ''} (${pkg.from ?? ''})` });
    return found;
  },
};

/**
 * Where the keys of model and media sources and send targets are kept: as the running daemon says (whether the key store
 * takes and gives them), else what the setting asks for. The key store itself is not opened here.
 */
const keys: DoctorCheck = {
  id: 'keys',
  title: 'Keys',
  run: async ({ daemon }) => {
    const state = await daemon();
    const [models, send] = state
      ? await Promise.all([api<ModelsListResponse>(state, 'models.list').catch(() => null), api<SendListResponse>(state, 'send.list').catch(() => null)])
      : [null, null];
    const own = KeyKeeper.ofHome();
    return keyFiles().map((file) => {
      const view: KeyStorageView = (file.kind === 'models' ? models?.keys : send?.keys) ?? own.view(file);
      const inFile = typedKeys(file);
      const name = file.kind === 'models' ? 'Keys of model and media sources' : 'Keys of send targets';
      const many = `${inFile} ${inFile === 1 ? 'key is' : 'keys are'} in ${file.path}, which only you can read`;
      if (view.problem && (inFile || view.storage === 'file' || view.store)) {
        return {
          status: 'warn' as const,
          message: `${name}: this computer's key store could not be used for all of them (${view.problem})${inFile ? `: ${many}` : ''}`,
          fix: 'Unlock or set up the key store, then restart the daemon (open-artifacts daemon restart), or enter the key again in Settings; open-artifacts config set keyStorage file keeps keys in the file.',
        };
      }
      if (view.storage === 'file') return { status: 'ok' as const, message: `${name}: kept in the file${inFile ? `: ${many}` : ''}` };
      if (view.problem) return { status: 'ok' as const, message: `${name}: none; a new one would go into the file (${view.problem})` };
      return { status: 'ok' as const, message: `${name}: kept in ${view.store ? KEY_STORE_WORDS[view.store] : "this computer's key store"}${inFile ? `; ${many} until the daemon starts` : ''}` };
    });
  },
};

/** Every check, in the order they run. Append another module's checks here. */
export const DOCTOR_CHECKS: readonly DoctorCheck[] = [node, home, settings, daemon, nodeChildren, runtime, types, harnessProfileCheck, harnessAdapter, harnessGenerate, harnessMedia, ...AGENT_PLUGIN_CHECKS, tools, media, keys, ...LOCATION_CHECKS, ...SYNC_CHECKS, ...REMOTE_CHECKS, ...CONFORMANCE_CHECKS];

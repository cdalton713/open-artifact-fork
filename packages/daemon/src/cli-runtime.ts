/**
 * `open-artifacts runtime status | update | pin | policy | pack` (design 10.2).
 *
 *   runtime status [--json] [--check]     the runtimes here, which one starts, the update policy and the last check
 *                                         (`--check` asks the registry now)
 *   runtime update [--version <x.y.z>]    install the newest compatible runtime (the person's decision)
 *   runtime pin <range> | --clear         keep the runtime within a version range (the person's decision)
 *   runtime policy [auto|prompt|bundled|default] [--json]
 *                                         with no word: the update policy in effect and where it comes from; with one:
 *                                         sets it in settings.json (`default` removes the person's setting)
 *   runtime pack <folder> --types <ids> | --add <ids> [--from <runtime>] [--json]
 *                                         for an app that carries Open Artifacts, in its own build: a copy of this
 *                                         runtime with only these built-in types; `--add` puts more in an earlier copy
 *
 * `update`, `pin` and setting the policy determine which code runs here. Agents need full access for them.
 * The person's own `runtime update` works under `bundled` (they typed it); only the machine switch refuses it.
 * `pack` writes a folder and changes nothing here: it is anybody's, and asks no daemon.
 */

import { resolve } from 'node:path';
import { packRuntime, readDaemon, validRange, type PackedRuntime } from '@openartifactsai/harness-kit';
import { BUILTIN_TYPE_IDS, OpenArtifactsError } from '@openartifactsai/protocol';
import type { PersonAct } from './agent-session.ts';
import { ownRuntime } from './client.ts';
import { checkForUpdate, effectivePolicy, runtimeStatus, runtimeStatusText, saveRuntimeSettings, updateRuntime } from './runtime.ts';

const POLICY_SOURCE: Record<string, string> = {
  machine: 'the machine switch: OPEN_ARTIFACTS_RUNTIME_UPDATE or the policy file of this computer',
  settings: 'your setting in settings.json',
  adapter: 'what the installed hosts said (one that bundles its own runtime abstains)',
  default: 'nothing set',
};

/** What the command line gives this module. */
export interface RuntimeCommandIo {
  args: string[];
  out: (value: unknown) => void;
  /** Ends the command when `act` is the person's and this runs inside an agent session. */
  personOnly: (act: PersonAct, command: string) => void;
}

const has = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};

const PACK_USAGE = `runtime pack <folder> --types <type,…> | --add <type,…> [--from <runtime folder>] [--json] (types: ${BUILTIN_TYPE_IDS.join(', ')})`;

const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

function packedText(made: PackedRuntime): string {
  const lines = [`Packed Open Artifacts ${made.version} in ${made.dir} with ${made.types.join(', ')}.`];
  if (made.added.length) lines.push(`${made.added.join(', ')} went in too: a type you listed uses ${made.added.length > 1 ? 'them' : 'it'}.`);
  lines.push(`${megabytes(made.bytes)} (the whole runtime: ${megabytes(made.sourceBytes)}).${made.left.length ? ` Left out: ${made.left.join(', ')}.` : ''}`);
  return lines.join('\n');
}

/** `runtime pack`: a copy of a runtime with some of the built-in types ({@link packRuntime}). */
function pack(args: string[]): PackedRuntime {
  const listed = valueOf(args, 'types');
  const more = valueOf(args, 'add');
  const from = valueOf(args, 'from') ?? ownRuntime().dir;
  const [to, ...rest] = args;
  if (!to || to.startsWith('--') || rest.length || (listed === undefined) === (more === undefined)) throw new OpenArtifactsError('invalid_argument', PACK_USAGE);
  if (!from) {
    throw new OpenArtifactsError('invalid_argument', 'runtime pack: this command runs from its source and is no runtime to copy.', {
      fix: 'Run it from the npm package (npx @openartifactsai/cli runtime pack …), or name a runtime folder with --from.',
    });
  }
  const types = (listed ?? more)!.split(',').map((id) => id.trim()).filter(Boolean);
  return packRuntime({ from: resolve(from), to: resolve(to), types, ...(more === undefined ? {} : { add: true }) });
}

/** Runs `open-artifacts runtime <sub>`. Throws `OpenArtifactsError` on a usage error or a failed update. */
export async function runtimeCommand(sub: string | undefined, io: RuntimeCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  if (sub === 'pack') {
    const made = pack(args);
    return out(json ? made : packedText(made));
  }
  const running = (await readDaemon())?.version ?? null;
  const own = ownRuntime();
  switch (sub ?? 'status') {
    case 'status': {
      if (has(args, 'check')) await checkForUpdate({ own });
      const status = runtimeStatus({ running, own });
      return out(json ? status : runtimeStatusText(status));
    }
    case 'update': {
      const version = valueOf(args, 'version');
      io.personOnly('runtime-update', `open-artifacts runtime update${version ? ` --version ${version}` : ''}`);
      const result = await updateRuntime({ ...(version ? { version } : {}), own, running });
      return out(json ? result : result.message);
    }
    case 'pin': {
      const clear = has(args, 'clear');
      const range = args[0];
      if (!clear && !range) throw new OpenArtifactsError('invalid_argument', 'runtime pin <range> | --clear (a range like ^0.14 or 0.13.x)');
      io.personOnly('runtime-pin', `open-artifacts runtime pin ${clear ? '--clear' : range}`);
      if (clear) {
        saveRuntimeSettings({ pin: null });
        return out(json ? { pin: null } : 'The runtime is not pinned any more: the newest compatible one starts.');
      }
      if (!validRange(range!)) throw new OpenArtifactsError('invalid_argument', `Not a version range: ${range} (try ^0.14, ~0.14.2, 0.14.x or >=0.14 <0.16).`);
      saveRuntimeSettings({ pin: range!.trim() });
      return out(json ? { pin: range!.trim() } : `Pinned the runtime to ${range!.trim()}: only versions in it start or are installed.`);
    }
    case 'policy': {
      const word = args[0];
      if (word === undefined) {
        const policy = effectivePolicy();
        return out(json ? policy : `${policy.update === 'off' ? 'off for this computer' : policy.update} (${policy.source}: ${POLICY_SOURCE[policy.source] ?? policy.source})`);
      }
      if (!['auto', 'prompt', 'bundled', 'default'].includes(word)) throw new OpenArtifactsError('invalid_argument', `runtime policy auto | prompt | bundled | default (not ${word}).`);
      io.personOnly('runtime-policy', `open-artifacts runtime policy ${word}`);
      saveRuntimeSettings({ update: word === 'default' ? null : (word as 'auto' | 'prompt' | 'bundled') });
      const policy = effectivePolicy();
      const now = `${policy.update === 'off' ? 'off for this computer' : policy.update} (${policy.source})`;
      return out(json ? policy : word === 'default' ? `Removed your update policy; in effect now: ${now}.` : `Set the update policy to ${word}; in effect now: ${now}.`);
    }
    default:
      throw new OpenArtifactsError('invalid_argument', 'runtime status [--json] [--check] | update [--version <x.y.z>] | pin <range> | --clear | policy [auto|prompt|bundled|default] | pack <folder> --types <type,…> | --add <type,…>');
  }
}

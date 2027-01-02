/**
 * `send.json`: the targets artifacts are sent to (a service, or a program of the person's), their settings and their
 * secrets. Mode 0600. A secret is a literal, `${NAME}`, read from the environment when a send runs, or a reference to
 * this computer's key store, which the service reads (key-keeper.ts); no view built here carries one. A change keeps the
 * secrets it leaves out, unless it changes where they would go.
 */

import { existsSync } from 'node:fs';
import {
  isKeyReference,
  keyHintOf,
  OpenArtifactsError,
  SEND_TARGET_NAME,
  sendProviderOf,
  sendTargetProblem,
  type ArticleOptions,
  type SendAgentLeave,
  type SendConfig,
  type SendDrafts,
  type SendField,
  type SendFormat,
  type SendSecretView,
  type SendSetRequest,
  type SendTargetConfig,
  type SendTargetView,
} from '@openartifactsai/protocol';
import { KEY_REFERENCE_MESSAGE } from '@openartifactsai/model-gateway';
import { expandVariables } from '../models/config.ts';
import { keyVariableOf } from '../media/config.ts';
import { files, readJson, writeJson } from '../paths.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The targets as the file has them, this version's unusable ones included; null for a file that is not JSON. */
function rawTargets(file: string): Record<string, unknown> | null {
  if (!existsSync(file)) return {};
  const read = readJson<unknown>(file, null);
  if (!isRecord(read)) return null;
  return isRecord(read.targets) ? read.targets : {};
}

/** `send.json` as read: entries that are not usable are left out (and stay in the file). */
export function readSend(file = files.send()): SendConfig {
  const targets: SendConfig['targets'] = {};
  for (const [name, value] of Object.entries(rawTargets(file) ?? {})) {
    if (SEND_TARGET_NAME.test(name) && !sendTargetProblem(value)) targets[name] = value as SendTargetConfig;
  }
  return { targets };
}

/** Writes one target (`null` takes it out), its secrets as given (the service writes through the key keeper). Atomic, mode 0600. */
export function writeSendTarget(name: string, target: SendTargetConfig | null, file = files.send()): void {
  writeJson(file, withSendTarget(name, target, file), 0o600);
}

/** The file's object with one target changed (`null` takes it out), the others as they are. */
export function withSendTarget(name: string, target: SendTargetConfig | null, file = files.send()): { targets: Record<string, unknown> } {
  const kept = rawTargets(file);
  // Edited by hand and broken: writing it anew would lose every target and key in it.
  if (!kept) throw new OpenArtifactsError('conflict', `${file} cannot be read: it is not JSON.`, { fix: 'Correct it, or move it away, then try again.' });
  // A changed one keeps its place in the list.
  const others = Object.entries(kept).flatMap(([other, value]) => (other !== name ? [[other, value]] : target ? [[name, target]] : []));
  if (target && !Object.hasOwn(kept, name)) others.push([name, target]);
  return { targets: Object.fromEntries(others) };
}

/** A target of this name, or undefined (never a property every object has). */
export const sendTargetOf = (config: SendConfig, name: string): SendTargetConfig | undefined => (Object.hasOwn(config.targets, name) ? config.targets[name] : undefined);

/** A target's name a request gives, checked. */
export function sendTargetName(value: unknown): string {
  if (typeof value !== 'string' || !SEND_TARGET_NAME.test(value)) {
    throw new OpenArtifactsError('invalid_argument', "name: the target's name, letters, digits, dot, dash or underscore (up to 64).");
  }
  return value;
}

const filled = (map: Record<string, string> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(map ?? {}).map(([name, text]) => [name, text.trim()] as const).filter(([, text]) => text));

/** A target entry a request gives, checked and cleaned: a setting or a secret left empty counts as left out. */
export function sendTargetFrom(value: unknown): SendTargetConfig {
  const problem = sendTargetProblem(value);
  if (problem) throw new OpenArtifactsError('invalid_argument', problem);
  const target = value as SendTargetConfig;
  const settings = filled(target.settings);
  const secrets = filled(target.secrets);
  const bad = Object.keys(settings).find((name) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name));
  if (bad !== undefined) throw new OpenArtifactsError('invalid_argument', `target.settings: ${JSON.stringify(bad.slice(0, 80))} is not a name a setting can have.`);
  const broken = /[\u0000-\u001f\u007f]/;
  if (target.command?.some((word) => word.includes('\0'))) throw new OpenArtifactsError('invalid_argument', 'target.command: the program and its arguments, a list of texts.');
  if (Object.values(secrets).some(isKeyReference)) throw new OpenArtifactsError('invalid_argument', `target.secrets: ${KEY_REFERENCE_MESSAGE}`);
  if (Object.values(secrets).some((secret) => broken.test(secret))) throw new OpenArtifactsError('invalid_argument', 'target.secrets: each is one line.');
  return {
    ...(target.provider ? { provider: target.provider } : { command: [...target.command!] }),
    ...(target.label ? { label: target.label.trim() } : {}),
    ...(target.format ? { format: target.format } : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(Object.keys(secrets).length ? { secrets } : {}),
  };
}

/** A target's settings with the service's defaults filled in; a program's as they are. */
export function sendSettingsOf(target: SendTargetConfig): Record<string, string> {
  const settings = sendProviderOf(target.provider)?.settings ?? [];
  return {
    ...Object.fromEntries(settings.filter((s) => !s.secret && s.default !== undefined).map((s) => [s.name, s.default!])),
    ...target.settings,
  };
}

/** The secrets a target may have: a service's secret settings, a program's one `key`. */
export const sendSecretNames = (target: SendTargetConfig): { name: string; label: string; required: boolean }[] =>
  target.command
    ? [{ name: 'key', label: 'The key', required: false }]
    : (sendProviderOf(target.provider)?.settings ?? []).filter((s) => s.secret).map((s) => ({ name: s.name, label: s.label, required: s.required === true }));

/** Where a target's secrets go: two targets that answer the same may hold the same secrets. */
function holderOf(target: SendTargetConfig): string {
  if (target.command) return JSON.stringify(['command', target.command]);
  const settings = sendSettingsOf(target);
  const binds = (sendProviderOf(target.provider)?.settings ?? []).filter((s) => s.binds).map((s) => settings[s.name] ?? '');
  return JSON.stringify(['provider', target.provider, binds]);
}

/**
 * Which place a target is, for the records of what was sent there: another account or region is another place, whose
 * drafts and documents an earlier record does not name. A program is one place however it is run.
 */
export const sendPlaceOf = (target: SendTargetConfig): string => (target.command ? 'command' : holderOf(target));

/**
 * What a target's sign-in was made with (its secrets themselves, not the references to them): once this changes, the
 * sign-in is of no use, or of another account.
 */
export const sendBindingOf = (target: SendTargetConfig): string =>
  JSON.stringify([holderOf(target), sendSecretNames(target).map(({ name }) => target.secrets?.[name] ?? '')]);

/** `next` with the secrets it leaves out taken from the target it changes, when they would still go to the same place. */
export function withKeptSecrets(next: SendTargetConfig, before: SendTargetConfig | undefined): SendTargetConfig {
  if (!before?.secrets || holderOf(before) !== holderOf(next)) return next;
  const secrets = { ...before.secrets, ...next.secrets };
  return Object.keys(secrets).length ? { ...next, secrets } : next;
}

/** What {@link applySendSet} did: the target as it is to be kept, and the words for the audit line. */
export interface SendSetChange {
  name: string;
  target: SendTargetConfig;
  before?: SendTargetConfig;
  said: string;
}

/** `send.set` applied to a target: checked, its kept secrets put in. Writes nothing. */
export function applySendSet(config: SendConfig, request: Partial<SendSetRequest>): SendSetChange {
  const name = sendTargetName(request.name);
  const before = sendTargetOf(config, name);
  if (request.add === true && before) throw new OpenArtifactsError('conflict', `There is a target ${name} already.`, { fix: 'Give this one another name, or change that one.' });
  const target = withKeptSecrets(sendTargetFrom(request.target), before);
  for (const setting of sendProviderOf(target.provider)?.settings ?? []) {
    if (setting.required && !setting.secret && !sendSettingsOf(target)[setting.name]) throw new OpenArtifactsError('invalid_argument', `target.settings.${setting.name}: ${setting.label} is needed.`);
  }
  // As the kept secrets: the person let agents send to that account or program, not to whatever the name stands for next.
  const agent = before?.agentMaySend === true;
  const same = !!before && holderOf(before) === holderOf(target);
  const stays = agent && same;
  if (stays) target.agentMaySend = true;
  // The host a test found for this site, which the person saw: another site's is found by a test of that one.
  if (same && typeof before.mediaHost === 'string') target.mediaHost = before.mediaHost;
  const held = sendSecretNames(target).filter(({ name: secret }) => target.secrets?.[secret]);
  const how = held.length ? (held.every(({ name: secret }) => keyVariableOf(target.secrets![secret])) ? 'its key from the environment' : 'with a key') : 'no key';
  const what = target.provider ? `provider ${target.provider}` : `command ${target.command![0]}`;
  return { name, target, ...(before ? { before } : {}), said: `${before ? 'changed' : 'added'} the send target ${name} (${what}, ${how})${agent && !stays ? '; agents may no longer send there' : ''}` };
}

/** What a target whose secret the key store did not give is told: nothing is sent in its place. */
const secretLost = (label: string): string => `${label}: this computer's key store did not give it. Enter it again in the settings of this target.`;

/** A target's secrets, read now, and the first one that is needed and missing, in words. A reference is no secret. */
export function sendSecretsOf(target: SendTargetConfig, env: NodeJS.ProcessEnv = process.env): { secrets: Record<string, string>; missing?: string } {
  const secrets: Record<string, string> = {};
  let missing: string | undefined;
  for (const { name, label, required } of sendSecretNames(target)) {
    const kept = target.secrets?.[name];
    const variable = keyVariableOf(kept);
    if (kept !== undefined && isKeyReference(kept)) {
      missing ??= secretLost(label);
      continue;
    }
    const value = kept === undefined ? '' : variable ? expandVariables(kept, env) : kept;
    if (value) secrets[name] = value;
    else if (kept !== undefined) missing ??= `The variable ${variable} is not set where Open Artifacts runs.`;
    else if (required) missing ??= `${label} is missing.`;
  }
  return { secrets, ...(missing ? { missing } : {}) };
}

/** A secret as lists show it: the end of a long one, or the variable's name. */
export function sendSecretView(kept: string, env: NodeJS.ProcessEnv = process.env): SendSecretView {
  const variable = keyVariableOf(kept);
  if (variable) return { env: { name: variable, set: !!expandVariables(kept, env) } };
  const hint = keyHintOf(kept);
  return hint ? { hint } : {};
}

/** What a target takes and leaves: the service's own facts, or what the program said of itself. */
export interface SendTargetInfo {
  label: string;
  format: SendFormat;
  article?: ArticleOptions;
  titleMax?: number;
  fields: SendField[];
  update: 'replace' | 'none';
  leaves: 'draft' | 'document';
  drafts?: SendDrafts;
}

/** A target as lists show it: never a secret. */
export function sendTargetView(
  name: string,
  target: SendTargetConfig,
  info: SendTargetInfo,
  state: { signIn?: SendTargetView['signIn']; problem?: string; agent?: SendAgentLeave | undefined },
  env: NodeJS.ProcessEnv = process.env,
): SendTargetView {
  return {
    name,
    label: info.label,
    ...(target.provider ? { provider: target.provider } : { command: [...target.command!] }),
    format: info.format,
    settings: { ...target.settings },
    secrets: Object.fromEntries(Object.entries(target.secrets ?? {}).map(([secret, kept]) => [secret, sendSecretView(kept, env)])),
    ...(info.titleMax ? { titleMax: info.titleMax } : {}),
    fields: info.fields,
    update: info.update,
    leaves: info.leaves,
    ...(info.drafts ? { drafts: info.drafts } : {}),
    ...(state.signIn ? { signIn: state.signIn } : {}),
    ...(state.agent ? { agent: state.agent } : {}),
    ready: !state.problem,
    ...(state.problem ? { problem: state.problem } : {}),
  };
}

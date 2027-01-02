/**
 * `models.json`: the person's key sources for a page's `sample` calls (OpenAI-, Anthropic- and Gemini-compatible
 * endpoints), the default one, the limits, and the model and effort chosen for agent apps' command lines (`harness`).
 *
 * It lives beside `settings.json` (`$OPEN_ARTIFACTS_MODELS`, else `$OPEN_ARTIFACTS_HOME/models.json`, else
 * `~/.agents/open-artifacts/models.json`), is written atomically with mode `0600`, and is read by nothing that reads
 * settings: it holds keys. An `apiKey` is a literal, `${NAME}` (`${NAME:-default}`), read from the environment when a
 * call is made, or a reference to this computer's key store, which the key keeper reads (`key-keeper.ts`). No view built
 * here carries a key: lists show a long key's last four characters, or which variable a `${NAME}` key names and whether
 * it is set.
 *
 * What the file's object means (checks, views, `models.set`, the source an entry stands for) is the model gateway's
 * (`sources.ts`), shared with a site's Shell, which keeps the same object in the browser; this module reads and writes
 * the file and hands in this process's environment.
 */

import { join, resolve } from 'node:path';
import type { ModelProviderConfig, ModelProviderView, ModelsFile } from '@openartifactsai/protocol';
import {
  expandVariables as expandWith,
  keyOf as keyWith,
  keySource as keySourceWith,
  modelsFileOf,
  providerView as viewWith,
  type FetchLike,
  type ResolvedSource,
} from '@openartifactsai/model-gateway';
import { expandHome, openArtifactsHome, readJson, writeJson } from '../paths.ts';

export { applyModelsSet, baseUrlOf, carryKey, KIND_LABELS, labelOf, limitsOf, providerFrom, removeSource, sourceName, type HarnessChoiceCheck, type ModelsSetChange } from '@openartifactsai/model-gateway';

/** Where `models.json` is. */
export function modelsFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OPEN_ARTIFACTS_MODELS) return resolve(expandHome(env.OPEN_ARTIFACTS_MODELS));
  return join(openArtifactsHome(), 'models.json');
}

/** Replaces `${NAME}` and `${NAME:-default}` with the environment's values (as `connectors.json` reads its strings). */
export function expandVariables(text: string, env: NodeJS.ProcessEnv = process.env): string {
  return expandWith(text, env);
}

/** `models.json` as read: entries that are not usable are left out (and the file is not changed for it). */
export function readModels(file = modelsFile()): ModelsFile {
  return modelsFileOf(readJson<unknown>(file, null));
}

/** Writes `models.json` (atomically, mode 0600), its keys as given (the services write through the key keeper). */
export function writeModels(models: ModelsFile, file = modelsFile()): void {
  writeJson(file, models, 0o600);
}

/** The key a source sends, read now (`${NAME}` from the environment); undefined when there is none. */
export function keyOf(config: ModelProviderConfig, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return keyWith(config, env);
}

/** A source as lists show it: never the key. */
export function providerView(name: string, config: ModelProviderConfig, env: NodeJS.ProcessEnv = process.env): ModelProviderView {
  return viewWith(name, config, env);
}

/** The source a `models.json` entry stands for, ready for the gateway. */
export function keySource(name: string, config: ModelProviderConfig, options: { fetch?: FetchLike; env?: NodeJS.ProcessEnv } = {}): ResolvedSource {
  return keySourceWith(name, config, { ...(options.fetch ? { fetch: options.fetch } : {}), env: options.env ?? process.env });
}

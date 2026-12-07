/**
 * The harnesses whose own command line can write for a page (a profile's `generate`), as sources the consent dialog
 * offers. Wiring them into the consent code is the caller's: {@link cliSources} only says which there are, whether
 * each can run on this computer, and makes the source.
 */

import type { ModelProvider } from '@openartifactsai/model-gateway';
import type { HarnessGenerate, HarnessGenerateIsolation, HarnessModelChoice, HarnessNoteCode, HarnessProfile, TierModels } from '@openartifactsai/protocol';
import { harnessProfile, listProfiles, validGenerate } from '../../harness-profiles.ts';
import { cliAvailable, createCliProvider, type CliProviderOptions } from './provider.ts';

export { buildArgs, effortsOf, takes, takesSystem, type GenerateValues } from './args.ts';
export { renderPrompt } from './prompt.ts';
export { outputParser, parseOutput, streams, type CliEvent, type CliOutputParser } from './parsers/index.ts';
export { runCli, killTree, type CliRunOptions, type CliRunOutcome } from './process.ts';
export {
  CHILD_ENV,
  CLI_AVAILABLE_CACHE_MS,
  CLI_FAILURE_MESSAGES,
  childEnv,
  cliAvailable,
  cliProgram,
  createCliProvider,
  stderrTail,
  type CliAvailability,
  type CliProviderOptions,
} from './provider.ts';

/** One harness whose command line can write for a page. */
export interface CliSource {
  harness: string;
  title: string;
  /** Its command line was found on this computer. */
  available: boolean;
  /** Why it is not available. */
  reason?: string;
  /** The line the consent dialog shows for it: whose plan pays, and for `read-only`, what it can still read. */
  note?: string;
  /** What {@link note} says, for the Shell to word ({@link cliNoteCode}). */
  noteCode?: HarnessNoteCode;
  isolation: HarnessGenerateIsolation;
  /** The source; with `models` (the person's choice merged in, {@link chosenModels}), its tiers are those. */
  provider(models?: TierModels): ModelProvider;
  /** Each tier's model from the profile (`default` is empty when the CLI's own default answers). */
  models: TierModels;
  /** The command, as the daemon trusts it (absent in tests that make a source by hand). */
  generate?: HarnessGenerate;
}

/**
 * The tier models of a command line with the person's choice: a tier they chose answers with their model, another
 * with the profile's (a tier neither names answers with the default). The default left empty: the app's own default.
 */
export function chosenModels(profile: TierModels, choice?: HarnessModelChoice): TierModels {
  const models: TierModels = { default: choice?.models?.default ?? profile.default };
  const quick = choice?.models?.quick ?? profile.quick;
  const complex = choice?.models?.complex ?? profile.complex;
  if (quick) models.quick = quick;
  if (complex) models.complex = complex;
  return models;
}

/**
 * The consent dialog's line for a command-line source of `title`, in English (a Shell words {@link cliNoteCode} in its
 * own language). For `read-only`, a warning: the command line reads files while it writes, the page's text can steer
 * it, and what it reads can come back to the page.
 */
export function cliNote(title: string, isolation: HarnessGenerateIsolation): string {
  const plan = `Uses your ${title} plan.`;
  return isolation === 'read-only'
    ? `${plan} Warning: while it writes, ${title}'s command line can read files on this computer. Text in the page can steer it, and what it reads can come back to this page.`
    : plan;
}

/** What {@link cliNote} says. */
export function cliNoteCode(isolation: HarnessGenerateIsolation): HarnessNoteCode {
  return isolation === 'read-only' ? 'cli-read-only' : 'plan';
}

/**
 * The command-line sources of `profiles` (default: every profile the daemon knows, as {@link harnessProfile} reads
 * it, so a `generate` an adapter reported is never among them). A profile whose `generate` does not have the
 * expected shape is left out.
 */
export async function cliSources(
  profiles: readonly HarnessProfile[] = listProfiles().map((listing) => harnessProfile(listing.name)),
  options: Omit<CliProviderOptions, 'label'> = {},
): Promise<CliSource[]> {
  const out: CliSource[] = [];
  for (const profile of profiles) {
    const generate = profile.generate === undefined ? null : validGenerate(profile.generate);
    if (!generate) continue;
    const title = profile.title || profile.name;
    const found = await cliAvailable(generate, options.home ? { home: options.home } : {});
    const models: TierModels = { default: generate.models?.default ?? '' };
    if (generate.models?.quick) models.quick = generate.models.quick;
    if (generate.models?.complex) models.complex = generate.models.complex;
    out.push({
      harness: profile.name,
      title,
      available: found.available,
      ...(found.reason ? { reason: found.reason } : {}),
      note: cliNote(title, generate.isolation),
      noteCode: cliNoteCode(generate.isolation),
      isolation: generate.isolation,
      provider: (chosen) =>
        createCliProvider(profile.name, chosen ? { ...generate, models: { ...chosen } } : generate, { ...options, label: title }),
      models,
      generate,
    });
  }
  return out;
}

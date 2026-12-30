/**
 * When a session of an agent app gets the artifact tools and their instructions, for the plugins that give the model the
 * tools themselves (DSH, Pi, OMP, OpenCode): `always` from its start, `on-demand` when it first needs them, with a short
 * text and one small tool until then (`@openartifactsai/protocol`'s `on-demand.ts` has the rules).
 *
 * The plugin's own setting comes first, then `OPEN_ARTIFACTS_LOADING` in the environment the app is started with, then
 * {@link DEFAULT_LOADING}.
 */
import type { ToolLoading } from '@openartifactsai/protocol';

/** The environment variable. */
export const LOADING_VARIABLE = 'OPEN_ARTIFACTS_LOADING';

/** What a plugin does when neither its setting nor the variable says. */
export const DEFAULT_LOADING: ToolLoading = 'on-demand';

export interface ToolLoadingOptions {
  /** This plugin's own default (default {@link DEFAULT_LOADING}). */
  fallback?: ToolLoading;
  env?: Record<string, string | undefined>;
  /** Told of a value that is neither `always` nor `on-demand`, which then counts as not given. */
  warn?: (message: string) => void;
}

/** How this plugin loads the tools. `setting`: what its own configuration says, `undefined` when nothing. */
export function toolLoading(setting?: unknown, options: ToolLoadingOptions = {}): ToolLoading {
  const given: Array<[string, unknown]> = [
    ['the setting loading', setting],
    [LOADING_VARIABLE, (options.env ?? process.env)[LOADING_VARIABLE]],
  ];
  for (const [what, value] of given) {
    if (value === undefined || value === '') continue;
    const asked = typeof value === 'string' ? value.trim().toLowerCase() : value;
    if (asked === 'always' || asked === 'on-demand') return asked;
    options.warn?.(`${what}: ${JSON.stringify(value)} is not one of always, on-demand`);
  }
  return options.fallback ?? DEFAULT_LOADING;
}

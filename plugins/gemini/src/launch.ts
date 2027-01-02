/**
 * The Gemini app's launcher settings (`launcher.ts` runs them; esbuild bundles both, with the shared light launcher,
 * into the light skill's `scripts/open-artifacts.mjs`). Gemini has no plugins: a person adds an MCP server by hand, one
 * command line, which `open-artifacts agents install gemini` gives them (`/bin/sh <the plugin folder>/mcp.sh`). That
 * script finds Node.js, or Open Artifacts Desktop's executable, and runs this launcher, which runs the newest Open
 * Artifacts runtime of this computer, or downloads the one it was built with (`packages/daemon/src/light-launcher.ts`).
 *
 * Gemini's part: the runtime runs as harness `gemini` (unless one is named); the plugin folder it is told of is the
 * one holding `mcp.sh`, two levels above the skill; Gemini passes no credentials of its own to the server; and the
 * lines for the agent are in English.
 */

import { resolve } from 'node:path';
import { ENGLISH_WORDS, type LightPlugin } from '@openartifactsai/daemon/light-launcher';

/** The Gemini app's plugin, for the light launcher. */
export const GEMINI: LightPlugin = {
  harness: 'gemini',
  secrets: [],
  words: ENGLISH_WORDS,
  pluginDir: (skillDir) => resolve(skillDir, '..', '..'),
};

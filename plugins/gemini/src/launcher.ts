/**
 * The light skill's `scripts/open-artifacts.mjs` (esbuild bundles this file, `launch.ts` and the shared light launcher
 * into it, for Node 22, with no dependencies): runs the Open Artifacts runtime of this computer, downloading the
 * plugin's own version the first time. `mcp.sh`, the command Gemini runs, starts it. See `launch.ts`.
 *
 *   node "<skill>/scripts/open-artifacts.mjs" <command> [...]   the runtime's command line, with these arguments
 *   node "<skill>/scripts/open-artifacts.mjs" runtime-path      which runtime runs (downloads and starts nothing)
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '@openartifactsai/daemon/light-launcher';
import { GEMINI } from './launch.ts';

/** This skill's folder: the one above `scripts/`. */
const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

process.exitCode = await launch(GEMINI, process.argv.slice(2), { skillDir });

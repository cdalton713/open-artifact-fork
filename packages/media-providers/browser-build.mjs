/**
 * The providers built for a web page (`src/browser.ts`): one ES module with no Node module in it. `node:fs/promises`
 * and `node:path` become the in-memory files of `src/browser/` (the providers read and write as on a computer), and
 * the modules only a computer's provider uses (Speech SDK) a stub that refuses (it never runs in a page). The Shell's
 * build emits it into its `assets/` (packages/shell/vite.config.ts); the tests build it the same way.
 */

import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** Where each Node module goes in the page build. */
export const BROWSER_MODULES = Object.freeze({
  'node:fs/promises': here('./src/browser/memfs.ts'),
  'node:path': here('./src/browser/path.ts'),
  'node:fs': here('./src/browser/unavailable.ts'),
  'node:child_process': here('./src/browser/unavailable.ts'),
  'node:module': here('./src/browser/unavailable.ts'),
  'node:os': here('./src/browser/unavailable.ts'),
  'node:url': here('./src/browser/unavailable.ts'),
});

/** esbuild options for the page build of `src/browser.ts` (`target`: the browsers the Shell is built for). */
export function browserBuildOptions(target = 'es2022') {
  return {
    entryPoints: [here('./src/browser.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target,
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    plugins: [
      {
        name: 'open-artifacts-media-browser',
        setup(build) {
          build.onResolve({ filter: /^node:/ }, (args) => {
            const to = BROWSER_MODULES[args.path];
            if (!to) return { errors: [{ text: `${args.path} has no page version: the providers built for a web page must not use it.` }] };
            return { path: to };
          });
        },
      },
    ],
  };
}

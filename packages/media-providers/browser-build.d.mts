import type { BuildOptions } from 'esbuild';

/** Where each Node module goes in the page build. */
export declare const BROWSER_MODULES: Readonly<Record<string, string>>;

/** esbuild options for the page build of `src/browser.ts` (`target`: the browsers the Shell is built for). */
export declare function browserBuildOptions(target?: string): BuildOptions & { write: false };

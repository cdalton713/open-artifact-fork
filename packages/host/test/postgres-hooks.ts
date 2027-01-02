/**
 * Loaded with `--import` by `postgres-catalog.test.ts`: points the host's tests' `../src/node/sqlite.ts` at
 * `postgres-shim.ts`, so the same tests run on Postgres.
 */
import { registerHooks } from 'node:module';

const shim = new URL('./postgres-shim.ts', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../src/node/sqlite.ts' && context.parentURL?.includes('/packages/host/test/')) return { url: shim, shortCircuit: true };
    return next(specifier, context);
  },
});

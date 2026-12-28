/**
 * The built-in types this copy of Open Artifacts has: where their folders are, and which of them an app left out when
 * it packaged the runtime (`open-artifacts runtime pack`, `types` in `vendor/runtime.json`).
 *
 * A type that was left out keeps its `artifact-type.json`, so it is still known by name: what is asked of it is refused
 * with that reason (`hostRefusal`, code `package`) and not as a type nobody has heard of.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The built-in type root: `$OPEN_ARTIFACTS_BUILTIN_TYPES`, else the repository's
 * `artifact-types/` folder resolved from this module's location.
 */
export function defaultBuiltinTypesDir(): string {
  return process.env.OPEN_ARTIFACTS_BUILTIN_TYPES || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'artifact-types');
}

const read = new Map<string, string[] | undefined>();

/**
 * The built-in types the runtime was packaged with, by the `runtime.json` beside the folder of the built-in types;
 * undefined when it has them all. Read once: a runtime is replaced as a whole, together with its daemon.
 */
export function packagedTypes(typesDir: string = defaultBuiltinTypesDir()): string[] | undefined {
  const file = join(dirname(resolve(typesDir)), 'runtime.json');
  if (!read.has(file)) {
    let types: unknown;
    try {
      types = (JSON.parse(readFileSync(file, 'utf8')) as { types?: unknown } | null)?.types;
    } catch {
      // A source checkout has none.
    }
    read.set(file, Array.isArray(types) ? types.filter((id): id is string => typeof id === 'string') : undefined);
  }
  return read.get(file);
}

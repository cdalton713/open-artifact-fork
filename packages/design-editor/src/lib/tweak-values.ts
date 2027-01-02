import type { PropsSpec } from '@openartifactsai/dc';

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a);
  return left.length === Object.keys(b).length && left.every(([key, value]) => Object.hasOwn(b, key) && sameValue(value, Reflect.get(b, key)));
}

/** Retain local previews only while their original defaults still apply. */
export function retainedTweaks(changes: Record<string, unknown>, next: PropsSpec | null, previous?: PropsSpec | null): Record<string, unknown> {
  const kept: [string, unknown][] = [];
  for (const [name, spec] of Object.entries(next ?? {})) {
    if (name === '$preview' || !spec) continue;
    const nextValue = 'default' in spec ? spec.default : undefined;
    const old = previous?.[name];
    if (!Object.hasOwn(changes, name) || sameValue(changes[name], nextValue)) continue;
    if (previous !== undefined && !sameValue(nextValue, old && 'default' in old ? old.default : undefined)) continue;
    kept.push([name, changes[name]]);
  }
  return Object.fromEntries(kept);
}

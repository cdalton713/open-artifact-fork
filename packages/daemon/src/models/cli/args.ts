/**
 * A `generate` command's argument list for one round (see {@link HarnessGenerate.args}).
 *
 * The rule for optional arguments: a plain string is always passed; a list in `args` is a group, passed whole when
 * every placeholder in it has a value and left out whole when one has none. So `["--model", "${model}"]` passes
 * `--model sonnet`, or nothing at all when the tier has no model; a flag is never left without its value, and nothing
 * is guessed from positions. A group with `${image}` is repeated once per image. Each placeholder is filled into the
 * argument it is in, once: what is filled in is never read again, so a prompt that says `${model}` stays as it is.
 */

import { SAMPLE_EFFORTS, type HarnessGenerate, type ModelEffort } from '@openartifactsai/protocol';

/** The values of one round; an absent or empty one leaves out the groups that name it. */
export interface GenerateValues {
  system: string;
  prompt: string;
  model?: string;
  effort?: string;
  /** The images' files, in order. */
  images?: readonly string[];
}

const PLACEHOLDER = /\$\{(system|prompt|model|effort|image)\}/g;

function fill(arg: string, values: Record<string, string>): string {
  return arg.replace(PLACEHOLDER, (_, name: string) => values[name] ?? '');
}

/** Whether every placeholder of `parts` has a value. */
function complete(parts: readonly string[], values: Record<string, string | undefined>): boolean {
  return parts.every((part) => [...part.matchAll(PLACEHOLDER)].every((m) => !!values[m[1]!]));
}

/** The arguments of `generate` with this round's values filled in. */
export function buildArgs(args: HarnessGenerate['args'], values: GenerateValues): string[] {
  const base: Record<string, string | undefined> = {
    system: values.system,
    prompt: values.prompt,
    ...(values.model ? { model: values.model } : {}),
    ...(values.effort ? { effort: values.effort } : {}),
  };
  const out: string[] = [];
  for (const arg of args) {
    if (typeof arg === 'string') {
      out.push(fill(arg, base as Record<string, string>));
      continue;
    }
    if (arg.some((part) => part.includes('${image}'))) {
      for (const image of values.images ?? []) {
        const withImage = { ...base, image };
        if (complete(arg, withImage)) out.push(...arg.map((part) => fill(part, withImage as Record<string, string>)));
      }
      continue;
    }
    if (complete(arg, base)) out.push(...arg.map((part) => fill(part, base as Record<string, string>)));
  }
  return out;
}

/** The arguments name `${system}`: the platform's instructions go there rather than into the prompt. */
export function takesSystem(args: HarnessGenerate['args']): boolean {
  return args.some((arg) => (typeof arg === 'string' ? [arg] : arg).some((part) => part.includes('${system}')));
}

/** The arguments name `${placeholder}` (in a group or not). */
export function takes(args: HarnessGenerate['args'], placeholder: 'model' | 'effort'): boolean {
  const token = `\${${placeholder}}`;
  return args.some((arg) => (typeof arg === 'string' ? [arg] : arg).some((part) => part.includes(token)));
}

/** The levels a command line's `${effort}` takes: its profile's `efforts`, else low, medium and high; none without one. */
export function effortsOf(generate: Pick<HarnessGenerate, 'args' | 'efforts'>): ModelEffort[] {
  if (!takes(generate.args, 'effort')) return [];
  return [...(generate.efforts ?? SAMPLE_EFFORTS)];
}

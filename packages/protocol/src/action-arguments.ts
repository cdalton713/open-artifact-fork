/**
 * Which arguments each action of the tools takes. The lean tools (`lean-tools.ts`) declare the arguments of the
 * everyday actions alone; the others go in one open object, `args`, and an agent that needs one asks for it
 * (`{action: "help", name: "<action>"}`) or is told by the call that was refused. Both answers come from this table and
 * the texts of the whole definitions, so there is one place that says what an action takes.
 *
 * {@link toolInput} puts a call back into the form the tools read, for the declared arguments and those in `args` alike.
 *
 * Platform neutral: no Node or DOM APIs.
 */

import { OpenArtifactsError } from './errors.ts';
import { HELP_ACTION, type ToolDefinition, type ToolName } from './tools.ts';

/** By tool and action, what the action takes besides `action`, the ones it needs first. */
export const ACTION_ARGUMENTS: Record<ToolName, Record<string, readonly string[]>> = {
  Artifact: {
    quickstart: ['intent', 'type', 'title', 'related', 'library_folder'],
    list: ['scope', 'type', 'query', 'limit', 'cursor', 'library_folder'],
    publish: ['type_url', 'title', 'folder', 'location', 'library_folder', 'base', 'open', 'have_instructions', 'url', 'files', 'if_match', 'check', 'capabilities'],
    move: ['url', 'library_folder', 'from'],
    read: ['url', 'path', 'paths', 'at', 'limit', 'cursor', 'type_url'],
    history: ['url', 'all'],
    open: ['url', 'panel'],
    call: ['url', 'name', 'args'],
    adopt: ['url', 'folder'],
    import: ['source', 'folder', 'location', 'open'],
    share: ['url', 'cloud', 'lan', 'role'],
    sync: ['url', 'answers', 'mode'],
    delete: ['url'],
  },
  ArtifactData: {
    get: ['url', 'path', 'collection', 'doc_id', 'out_file'],
    list: ['url', 'path', 'collection', 'limit', 'cursor', 'out_file'],
    query: ['url', 'collection', 'where', 'order_by', 'limit', 'cursor', 'out_file'],
    set: ['url', 'path', 'collection', 'doc_id', 'data', 'file_path', 'if_match'],
    update: ['url', 'path', 'collection', 'doc_id', 'data', 'file_path', 'if_match'],
    delete: ['url', 'path', 'collection', 'doc_id', 'if_match'],
    str_replace: ['url', 'path', 'collection', 'doc_id', 'field', 'old', 'new', 'if_match'],
    batch: ['url', 'writes', 'out_file'],
  },
  ArtifactComments: {
    read: ['url', 'thread_id', 'all', 'since'],
    reply: ['url', 'thread_id', 'text', 'resolve', 'asked_in', 'acknowledge_duplicate'],
    resolve: ['url', 'thread_id', 'asked_in'],
    reopen: ['url', 'thread_id', 'asked_in'],
    wait: ['url', 'timeout_ms'],
  },
};

/** What an action reads besides, which no text names: an older name of an argument, or one whose own refusal says what to do. */
const ALSO_READ: Record<ToolName, Record<string, readonly string[]>> = {
  Artifact: { quickstart: ['query'], publish: ['type', 'file_path', 'asset'], adopt: ['title', 'type_url'], share: ['links'] },
  ArtifactData: { list: ['doc_id'], query: ['path', 'doc_id'] },
  ArtifactComments: {},
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const actionOf = (tool: ToolName, action: unknown): string | null => {
  const named = typeof action === 'string' && action ? action : tool === 'Artifact' ? 'publish' : '';
  return Object.hasOwn(ACTION_ARGUMENTS[tool], named) ? named : null;
};

/** The arguments of the action that `definition` has: a type that is not offered, or sharing that is not allowed, leaves some out. */
const argumentsOf = (definition: ToolDefinition, action: string): string[] =>
  (ACTION_ARGUMENTS[definition.name][action] ?? []).filter((name) => Object.hasOwn(definition.inputSchema.properties, name));

/** The lines of a tool's description that start with one of `actions` (`- read {url, …}: …`, `- move, adopt: …`). */
function linesOf(description: string, actions: readonly string[]): string[] {
  return description.split('\n').filter((line) => {
    const named = /^- ([a-z_, ]+)/.exec(line)?.[1];
    return !!named && named.split(',').some((name) => actions.includes(name.trim()));
  });
}

/**
 * What one action takes, from the whole `definition`: its own line, then each argument with its type and text. Without
 * an action (or with one the tool does not have): a short tool's whole contents, or the list of actions to ask about,
 * then `topics`, the line that names what else `help` answers (`helpTopicsLine` in `skill.ts`).
 */
export function actionHelp(definition: ToolDefinition, action?: unknown, topics?: string): string {
  const { name: tool, description, inputSchema } = definition;
  const all = Object.keys(ACTION_ARGUMENTS[tool]);
  const one = typeof action === 'string' && Object.hasOwn(ACTION_ARGUMENTS[tool], action) ? action : null;
  if (!one && tool === 'Artifact') {
    // What a type can do is not an action of the tool: `upload` and `check` are looked for here all the same.
    const asked = typeof action === 'string' && action && action !== HELP_ACTION ? `Artifact has no action ${action}. If it is a type or a template (/open-artifacts ${action}), make one with {action: "quickstart", type: "${action}", intent}. If it is one of an artifact's own actions, run it with {action: "call", url, name: "${action}", args}; {action: "read", url} lists those.\n` : '';
    return `${asked}Ask {action: "${HELP_ACTION}", name: "<action>"} what one takes: ${all.join(', ')}.${topics ? `\n${topics}` : ''}`;
  }
  const takes = [...new Set((one ? [one] : all).flatMap((name) => argumentsOf(definition, name)))];
  const lines = one ? linesOf(description, [one]) : [description];
  const own = one ? [`${one} takes ${takes.join(', ')}.`] : all.map((name) => `- ${name} takes ${argumentsOf(definition, name).join(', ')}.`);
  const texts = takes.map((name) => {
    const { type, enum: values, description: text } = inputSchema.properties[name]!;
    const kind = values ? values.join(' | ') : type;
    return `  ${name}${kind ? ` (${kind})` : ''}${text ? `: ${text}` : ''}`;
  });
  return [...lines, ...own, ...texts, 'Give an argument the tool does not list in args, beside action.'].join('\n');
}

/** `value` as the JSON it is written as, where the argument takes that kind and got a text: `"{\"db\": true}"`, `"5"`, `"true"`. */
function parsed(type: string | undefined, value: unknown): unknown {
  if (typeof value !== 'string' || !type || type === 'string') return value;
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    return value;
  }
  const fits =
    type === 'object' ? isObject(read) : type === 'array' ? Array.isArray(read) : type === 'boolean' ? typeof read === 'boolean' : (type === 'integer' || type === 'number') && typeof read === 'number';
  return fits ? read : value;
}

/** An `if_match` with the text `"null"` as null: no sha256 is written so, and a model that cannot leave a type out writes it. */
const matched = (value: unknown): unknown =>
  value === 'null' ? null : isObject(value) ? Object.fromEntries(Object.entries(value).map(([path, sha]) => [path, sha === 'null' ? null : sha])) : value;

/**
 * A call's arguments as the tools read them, whichever way the agent gave them:
 *
 * - What an action other than `call` has in `args` stands beside `action`. A name given in both places counts as it
 *   stands beside `action`: approvals and the checks before a call read it there.
 * - `call` with its action's name inside `args` (`{args: {name: "check"}}`, `{args: {name, args}}`) has it where it belongs.
 * - An object, a list, a number or a yes or no written as a text is read as what it is, `"null"` as null, and `type`
 *   names the type to create as `type_url` does.
 *
 * Refused (`invalid_argument`, its fix saying what the action takes): an `action` inside `args`, which the approval of
 * the call did not see; a name in `args` that the action does not take; and, with `strict` (the lean tools, which do
 * not declare most names), such a name beside `action` that the tool does not have at all.
 */
export function toolInput(definition: ToolDefinition, given: Record<string, unknown>, options: { strict?: boolean } = {}): Record<string, unknown> {
  const tool = definition.name;
  const action = actionOf(tool, given.action);
  // An unknown action is the tool's own to refuse, but for what it may bring along.
  const refuse = (message: string): never => {
    throw new OpenArtifactsError('invalid_argument', message, { fix: actionHelp(definition, action ?? undefined) });
  };
  let input: Record<string, unknown> = { ...given };
  const called = tool === 'Artifact' && action === 'call';
  const args = parsed('object', given.args === '' ? undefined : (given.args ?? undefined));
  if (called) {
    if (args !== given.args) input.args = args;
    if (input.name === undefined && isObject(args) && typeof args.name === 'string' && (isObject(args.args) || Object.keys(args).every((key) => key === 'name'))) {
      input = { ...input, name: args.name, args: args.args ?? {} };
    }
  } else if (args !== undefined && !isObject(args)) {
    refuse('args is an object of arguments.');
  } else if (isObject(args)) {
    if (Object.hasOwn(args, 'action') && args.action !== given.action) refuse('action goes beside args, not in it.');
    const { args: _args, ...beside } = input;
    const { action: _action, ...inside } = args;
    const takes = action ? [...ACTION_ARGUMENTS[tool][action]!, ...(ALSO_READ[tool][action] ?? [])] : null;
    const odd = takes ? Object.keys(inside).filter((name) => !takes.includes(name)) : [];
    if (odd.length) refuse(`${action} takes no ${odd.join(', ')}.`);
    input = { ...inside, ...beside };
  }
  if (options.strict) {
    const known = new Set([...Object.values(ACTION_ARGUMENTS[tool]).flat(), ...Object.values(ALSO_READ[tool]).flat(), 'action', 'args']);
    const odd = Object.keys(input).filter((name) => !known.has(name));
    if (odd.length) refuse(`${action ?? tool} takes no ${odd.join(', ')}.`);
  }
  for (const [name, value] of Object.entries(input)) {
    if (!(called && name === 'args')) input[name] = parsed(definition.inputSchema.properties[name]?.type, value);
  }
  if ('if_match' in input) input.if_match = matched(input.if_match);
  if (tool === 'ArtifactData' && Array.isArray(input.writes)) {
    input.writes = input.writes.map((write: unknown) =>
      isObject(write) ? { ...write, ...('data' in write ? { data: parsed('object', write.data) } : {}), ...('if_match' in write ? { if_match: matched(write.if_match) } : {}) } : write,
    );
  }
  if (tool === 'Artifact' && action === 'publish' && input.url === undefined && input.type_url === undefined && typeof input.type === 'string') {
    const { type, ...rest } = input;
    input = { ...rest, type_url: type };
  }
  return input;
}

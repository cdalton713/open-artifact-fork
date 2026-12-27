/** The items of a Markdown list, as its preview reads them and as Enter in the source goes on with them. */

export interface ListItem {
  indent: string;
  /** What a numbered item is numbered, as written; null for a bullet. */
  number: string | null;
  /** The bullet, or what stands after the number. */
  close: string;
  words: string;
}

/** The item on `line`, or null. */
export function itemIn(line: string): ListItem | null {
  const found = /^(?<indent>\s*)(?<number>\d+(?=[.)]))?(?<close>[-*.)])\s+(?<words>.*)$/.exec(line)?.groups;
  if (!found || (found.number === undefined) !== '-*'.includes(found.close!)) return null;
  return { indent: found.indent!, number: found.number ?? null, close: found.close!, words: found.words! };
}

/** A bullet that is a task: whether it is done, and what it says. */
export function taskIn(words: string): { done: boolean; words: string } | null {
  const [, tick, task] = /^\[([xX ])\]\s+(.*)$/.exec(words) ?? [];
  return tick === undefined ? null : { done: tick !== ' ', words: task! };
}

/** What a new line after an item starts with (a task starts undone); null for a line that is no item, or an empty one. */
export function nextItem(line: string): string | null {
  const item = itemIn(line);
  if (!item) return null;
  const { indent, number, close, words } = item;
  const task = number === null ? taskIn(words) : null;
  if (!(task?.words ?? words).trim()) return null;
  return `${indent}${number === null ? '' : Number(number) + 1}${close} ${task ? '[ ] ' : ''}`;
}

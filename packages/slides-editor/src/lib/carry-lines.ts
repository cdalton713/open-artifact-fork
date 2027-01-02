/** Which line each line of a text was before it was typed in. */

/**
 * For every line of `after`, the line of `before` it goes on: lines that still say the same are paired up from both
 * ends, whichever way they moved. In between, the first one stays itself when lines were joined, or when it is the
 * start of what it was; undefined for a line that is new.
 */
export function lineOrigins(before: readonly string[], after: readonly string[]): Array<number | undefined> {
  const added = after.length - before.length;
  if (!added) return after.map((_, i) => i);
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return after.map((words, i) => {
    if (i < head) return i;
    if (i >= after.length - tail) return i - added;
    const itself = i === head && (added < 0 || (words !== '' && before[i]?.startsWith(words) === true));
    return itself ? i : undefined;
  });
}

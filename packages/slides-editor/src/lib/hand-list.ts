/** Lines typed as a list, with a dash or a number of their own, and the list they become. */

import { editTextSubject, normalizeRuns, setListKind, sliceRuns, type ListItem, type Run, type SlideNode, type TextBlock, type TextBoxNode, type TextNode } from '@openartifactsai/slides-core';
import { splitRunsByLine } from './text-lines.ts';

export type ListTag = 'ul' | 'ol';

interface HandMark {
  length: number;
  /** As typed; absent for a dash. */
  number?: string;
}

function handMark(line: string): HandMark | null {
  const found = /^(?:-|(\d+)[.)])\s+/.exec(line);
  return found && { length: found[0].length, number: found[1] };
}

const wordsOf = (runs: readonly Run[]): string => runs.map((run) => run.text).join('');

/** The list that lines typed one under the other make: all of them dashed, or counting up from 1 with blank lines counted too. */
export function handList(lines: readonly string[]): ListTag | null {
  const marks = lines.flatMap((line, i) => (line.trim() ? [{ place: String(i + 1), mark: handMark(line) }] : []));
  if (marks.length < 2) return null;
  if (marks.every(({ mark }) => mark && mark.number === undefined)) return 'ul';
  return marks.every(({ place, mark }) => mark?.number === place) ? 'ol' : null;
}

/** The node with its hand-typed list made a real one; the same node when it holds none. */
export function withHandList(node: SlideNode): SlideNode {
  return editTextSubject(node, (text) => {
    if (text.kind !== 'text' && text.kind !== 'textbox') return text;
    const blocks: TextBlock[] = text.kind === 'text' ? [text] : text.blocks;
    if (text.tabs?.length || !blocks.every((block): block is TextNode => block.kind === 'text')) return text;
    const lines = blocks.flatMap((block) => splitRunsByLine(block.runs));
    const words = lines.map(wordsOf);
    const tag = words.some((line) => line.includes('\t')) ? null : handList(words);
    if (!tag) return text;
    const items = lines.map((runs, i): ListItem => ({ runs: normalizeRuns(sliceRuns(runs, handMark(words[i]!)?.length ?? 0, Infinity)) }));
    if (text.kind === 'text') return { ...setListKind(text, tag), items };
    return { ...text, blocks: [{ kind: 'list', tag, style: blocks[0]!.style, items }] };
  });
}

/** The list a line starts whose words before the caret are `words`, just after a space. `around` is the list it is in already. */
export function listStarted(words: string, around: ListTag | null, heading: boolean): ListTag | null {
  const mark = /^(\S\.?)[ \u00a0]$/.exec(words.replaceAll('\n', ''))?.[1];
  if (heading) return mark === '-' && around !== 'ol' ? 'ul' : null;
  const tag = mark === '1.' ? 'ol' : mark === '-' || mark === '*' ? 'ul' : null;
  return around && tag !== around ? null : tag;
}

/** Whether the lines of a text stay as typed though one of them starts like a list: they are numbered by hand, or make up a heading. */
export function keepsLines(lines: readonly string[], heading: boolean): boolean {
  const worded = lines.filter((line) => line.trim());
  return worded.length > 1 && (heading || worded.every((line) => handMark(line)?.number !== undefined));
}

/**
 * The text with line `at` made a list item, less what the person typed to
 * start it. Text that says more becomes a box, with the list between its
 * other lines; null where it cannot.
 */
export function lineAsList(node: TextNode, at: number, tag: ListTag, inShape: boolean): SlideNode | null {
  const lines = splitRunsByLine(node.runs);
  const line = lines[at];
  if (!line) return null;
  const typed = /^(?:[-*]|1\.)\s?/.exec(wordsOf(line))?.[0].length ?? 0;
  const runs = normalizeRuns(sliceRuns(line, typed, Infinity));
  if (lines.length === 1) return setListKind({ ...node, runs }, tag);
  if (inShape || node.style['align-content']) return null;
  const { runs: _runs, tag: level, starter: _starter, kind: _kind, ...rest } = node;
  const textOf = (some: readonly Run[][]): TextBlock[] =>
    some.length ? [{ kind: 'text', tag: level, style: {}, runs: normalizeRuns(some.flatMap((words, i) => (i ? [{ text: '\n' }, ...words] : words))) }] : [];
  return {
    ...rest,
    kind: 'textbox',
    blocks: [...textOf(lines.slice(0, at)), { kind: 'list', tag, style: {}, items: [{ runs }] }, ...textOf(lines.slice(at + 1))],
  } satisfies TextBoxNode;
}

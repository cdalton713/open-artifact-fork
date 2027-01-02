/**
 * Lines a page breaks inside one paragraph (`<br>`, or line ends its style shows) come in as paragraphs, blank ones left
 * out. Headings, and what lists, quotes and cells hold, keep their breaks. Blanks a page only spaces its text with stay
 * behind.
 */
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import { schema } from '../editor/schema.ts';

const { paragraph, hardBreak } = schema.nodes;
const { code, highlight, strike, underline } = schema.marks;

/** The most lines one paste is parted into. */
const MOST_LINES = 2000;

const isBreak = (node: PMNode): boolean => node.type === hardBreak;
/** Blanks draw nothing, unless a mark shows on them. */
const isUnseen = (node: PMNode): boolean =>
  node.isText && !/[^\s\p{Cf}]/u.test(node.text!) && !node.marks.some(({ type }) => [code, highlight, strike, underline].includes(type));

/** The lines `content` shows. */
function linesOf(content: Fragment): PMNode[][] {
  const lines: PMNode[][] = [[]];
  for (const node of content.content) {
    if (isBreak(node)) lines.push([]);
    else lines[lines.length - 1]!.push(node);
  }
  return lines.filter(line => !line.every(isUnseen));
}

/** `slice` with a paragraph for each line. Words that come in alone go on as `line`, the one they land in. */
export function linesApart(slice: Slice, line: PMNode | null): Slice {
  const { content, openStart, openEnd } = slice;
  const bare = !!content.firstChild?.isInline;
  const blocks = bare ? [paragraph!.create({ heading: line?.type === paragraph ? line!.attrs.heading : null }, content)] : content.content;
  let count = 0;
  const apart = blocks.flatMap(block => {
    const lines = block.type === paragraph && (bare || !block.attrs.heading) ? linesOf(block.content) : [];
    count += Math.max(1, lines.length);
    if (lines.length < 2) return block;
    return lines.map((words, at) => paragraph!.create(at && bare ? null : { ...block.attrs, bid: null }, words, block.marks));
  });
  if (count === blocks.length || count > MOST_LINES) return slice;
  return bare ? new Slice(Fragment.from(apart), 1, 1) : new Slice(Fragment.from(apart), openStart, openEnd);
}

const isBlankLine = (node: PMNode): boolean => node.isTextblock && !node.type.spec.code && node.content.content.every(held => isBreak(held) || (held.isText && !held.text!.trim()));

/** `content` without the breaks its lines start and end with. */
function trimmed(content: Fragment): Fragment {
  return Fragment.from(
    content.content.map(node => {
      if (node.type.spec.code || node.isLeaf) return node;
      if (!node.isTextblock) return node.copy(trimmed(node.content));
      const words = node.content.content;
      const from = words.findIndex(held => !isBreak(held));
      return node.copy(Fragment.from(from < 0 ? null : words.slice(from, words.findLastIndex(held => !isBreak(held)) + 1)));
    }),
  );
}

/** What a page copied, without the blank lines between its paragraphs. */
export function withoutSpacers(slice: Slice): Slice {
  const content = trimmed(slice.content);
  const last = content.childCount - 1;
  return new Slice(Fragment.from(content.content.filter((node, at) => at === 0 || at === last || !isBlankLine(node))), slice.openStart, slice.openEnd);
}

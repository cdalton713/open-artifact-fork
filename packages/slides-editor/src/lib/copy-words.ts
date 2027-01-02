import { isSafeHref, linkedHtml, normalizeRuns, type ListNode, type Run, type SlideNode, type TextBlock } from '@openartifactsai/slides-core';
import { isSeen, lineText, type PasteLine } from './paste-lines.ts';
import { runsForCopy } from './raised-digits.ts';
import { itemLevel, readRuns } from './richtext.ts';

/** The words a copy gives other applications: lines with their list markers, as plain text and as simple markup. */

/** The lines of `runs`, one for each break. */
function brokenAt(runs: readonly Run[]): Run[][] {
  const lines: Run[][] = [[]];
  for (const run of runs) {
    run.text.split('\n').forEach((text, i) => {
      if (i) lines.push([]);
      if (text) lines.at(-1)!.push({ ...run, text });
    });
  }
  return lines;
}

const headingOf = (tag: string): number | undefined => (/^h\d$/i.test(tag) ? Number(tag[1]) : undefined);

function linesOfText(runs: readonly Run[], heading: number | undefined): PasteLine[] {
  return brokenAt(runs).map((line) => ({ runs: line, ...(heading && { heading }) }));
}

/** An item is one line: its breaks become spaces. */
const itemRuns = (runs: readonly Run[]): Run[] => normalizeRuns(runs.map((run) => ({ ...run, text: run.text.replaceAll('\n', ' ') })));

function linesOfList(list: ListNode): PasteLine[] {
  const outer = list.items.filter((item) => !item.level).length;
  const step = list.reversed ? -1 : 1;
  let next = list.start ?? (list.reversed ? outer : 1);
  return list.items.map(({ runs, level = 0 }) => {
    const kind = list.levelTags?.[level] ?? list.tag;
    const line: PasteLine = { runs: itemRuns(runs), list: kind, ...(level > 0 && { level }) };
    if (level > 0) return line;
    const number = next;
    next += step;
    return kind === 'ol' ? { ...line, number } : line;
  });
}

/** The lines of a text, a list, a text box or a shape's label; undefined for anything else. */
export function linesOfNode(node: SlideNode): PasteLine[] | undefined {
  const block = (part: TextBlock): PasteLine[] => (part.kind === 'list' ? linesOfList(part) : linesOfText(part.runs, headingOf(part.tag)));
  switch (node.kind) {
    case 'text':
    case 'list':
      return block(node);
    case 'textbox':
      return node.blocks.flatMap(block);
    case 'shape':
      return node.label ? linesOfNode(node.label) : [];
    default:
      return undefined;
  }
}

/** The lines with their raised numbers as other applications can show them. */
export const readyToCopy = (lines: readonly PasteLine[]): PasteLine[] => lines.map((line) => ({ ...line, runs: runsForCopy(line.runs) }));

/** Every space after a space as a hard one: markup shows a run of plain spaces as one. */
export const keepSpaces = (markup: string): string => markup.replace(/(?<= ) /g, '&nbsp;');

const ENTITIES: Readonly<Record<string, string>> = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' };
const escaped = (text: string): string => text.replace(/[&<>"]/g, (char) => `&${ENTITIES[char]};`);

/** The tags other applications know around `run`, outermost first; colors and lettering stay behind. */
function tagsOf({ marks = {} }: Run): string[] {
  const { look = {} } = marks;
  const bold = marks.b || (!marks.regular && Number(look['font-weight']) >= 600);
  const italic = marks.i || look['font-style'] === 'italic';
  const struck = look['text-decoration-line']?.includes('line-through');
  const tags = [bold && 'b', italic && 'i', marks.u && 'u', struck && 's', marks.sup ? 'sup' : marks.sub && 'sub'];
  return tags.filter((tag) => typeof tag === 'string');
}

/** Whether the run at `index` is in a link other applications can use: a safe address over words that show. */
function inUsableLink(runs: readonly Run[], index: number): boolean {
  const href = runs[index]!.marks?.href;
  if (!href || !isSafeHref(href)) return false;
  const from = runs.findLastIndex((run, i) => i < index && run.marks?.href !== href) + 1;
  const to = runs.findIndex((run, i) => i > index && run.marks?.href !== href);
  return isSeen(runs.slice(from, to < 0 ? runs.length : to).map((run) => run.text).join(''));
}

function runsMarkup(runs: readonly Run[]): string {
  const linked = runs.map((run, i) => (inUsableLink(runs, i) ? run : { ...run, marks: { ...run.marks, href: undefined } }));
  return linkedHtml(linked, (run) => tagsOf(run).reduceRight((inner, tag) => `<${tag}>${inner}</${tag}>`, escaped(run.text)));
}

/** List lines in a row as nested lists; an item says its number where counting on would give another. */
function listsMarkup(lines: readonly PasteLine[]): string {
  let at = 0;
  const levelAt = (index: number): number => (index < lines.length ? (lines[index]!.level ?? 0) : -1);
  const under = (parent: number): string => {
    let markup = '';
    while (levelAt(at) > parent) {
      const { list, number: start = 1 } = lines[at]!;
      let next = start;
      markup += `<${list}${list === 'ol' && start !== 1 ? ` start="${start}"` : ''}>`;
      while (levelAt(at) > parent && lines[at]!.list === list) {
        const { runs, number = next, level = 0 } = lines[at++]!;
        markup += `<li${list === 'ol' && number !== next ? ` value="${number}"` : ''}>${runsMarkup(runs)}${under(level)}</li>`;
        next = number + 1;
      }
      markup += `</${list}>`;
    }
    return markup;
  };
  return under(-1);
}

const isBlank = (line: PasteLine): boolean => lineText(line).trim() === '';

/** The lines as paragraphs, headings and lists. Blank ones count only between words. */
export function linesMarkup(lines: readonly PasteLine[]): string {
  const end = lines.findLastIndex((line) => !isBlank(line)) + 1;
  let markup = '';
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (line.list) {
      const after = lines.findIndex((other, at) => at > i && !other.list);
      const until = after < 0 ? lines.length : after;
      markup += listsMarkup(lines.slice(i, until));
      i = until;
      continue;
    }
    const tag = line.heading ? `h${line.heading}` : 'p';
    if (!isBlank(line)) markup += `<${tag}>${runsMarkup(line.runs)}</${tag}>`;
    else if (markup && i < end) markup += '<p><br></p>';
    i += 1;
  }
  return markup;
}

/** The number a list counts for `item`, on from the last item at or before it that names its own. */
export function listItemNumber(list: Element, item: Element): number {
  const items = [...list.children].filter((child) => child.tagName === 'LI');
  const index = items.indexOf(item);
  const named = items.findLastIndex((other, i) => i <= index && other.hasAttribute('value'));
  const step = list.hasAttribute('reversed') ? -1 : 1;
  if (named >= 0) return Number(items[named]!.getAttribute('value')) + step * (index - named);
  const natural = step < 0 ? items.length : 1;
  return Number(list.getAttribute('start') ?? natural) + step * index;
}

/** The words of `line` inside `range`, with the marks they have there. */
function runsWithin(line: Element, range: Range): Run[] {
  const part = document.createRange();
  part.selectNodeContents(line);
  if (line.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
  if (line.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
  let words: Node = part.cloneContents();
  const common = part.commonAncestorContainer;
  for (let at = common instanceof Element ? common : common.parentElement; at && at !== line; at = at.parentElement) {
    const shell = at.cloneNode(false);
    shell.appendChild(words);
    words = shell;
  }
  const holder = document.createElement('p');
  holder.appendChild(words);
  return readRuns(holder);
}

const isList = (el: Element): boolean => el.tagName === 'UL' || el.tagName === 'OL';

/** Whether `range` ends in `line` with nothing before its end there. */
function stopsAtStart(line: Element, range: Range): boolean {
  if (!line.contains(range.endContainer)) return false;
  const before = document.createRange();
  before.selectNodeContents(line);
  before.setEnd(range.endContainer, range.endOffset);
  return before.toString() === '' && !before.cloneContents().querySelector('br');
}

/** Whether an item shows a number: in a list with nested items every numbered one names its own. */
function isNumbered(list: Element, item: Element): boolean {
  if (item.hasAttribute('value')) return true;
  const items = [...list.children];
  return list.tagName === 'OL' && !(items.some((other) => itemLevel(other) > 0) && items.some((other) => other.hasAttribute('value')));
}

function itemLine(list: Element, item: Element, runs: Run[]): PasteLine {
  const level = itemLevel(item);
  const place = { runs, ...(level > 0 && { level }) };
  return isNumbered(list, item) ? { ...place, list: 'ol', number: listItemNumber(list, item) } : { ...place, list: 'ul' };
}

export interface CopiedWords {
  lines: PasteLine[];
  /** The selection goes past the end of its last line. */
  closed: boolean;
}

/** The words selected in `el`, a text being edited. Words out of one list item have no marker. */
export function selectedWords(el: HTMLElement, range: Range): CopiedWords | undefined {
  if (!el.contains(range.commonAncestorContainer)) return undefined;
  const blocks = el.classList.contains('open-artifacts-textbox') ? [...el.children] : [el];
  const touched = blocks.flatMap((block) => (isList(block) ? [...block.children] : [block])).filter((line) => range.intersectsNode(line));
  const last = touched.at(-1);
  if (!last) return undefined;
  const closed = touched.length > 1 && stopsAtStart(last, range);
  if (closed) touched.pop();
  const lines = touched.flatMap((line): PasteLine[] => {
    const runs = runsWithin(line, range);
    const within = line.contains(range.commonAncestorContainer);
    if (line === el || line.tagName !== 'LI') return linesOfText(runs, within ? undefined : headingOf(line.tagName));
    return [within ? { runs: itemRuns(runs) } : itemLine(line.parentElement!, line, itemRuns(runs))];
  });
  return { lines, closed };
}

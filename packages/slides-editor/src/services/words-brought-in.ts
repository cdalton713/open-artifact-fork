/**
 * What a screen reader hears in a show: which slide is on, and the words a
 * step brings onto it. Text is said line by line as each line comes in, a
 * picture by its description, a table one sentence a row ("Name: Gulls,
 * Count: 12."), a chart by its title and the series or categories that
 * just appeared.
 */

import {
  altIsFileName, buildTableSpanGrid, nodeText, runsText, slideTitle,
  type CellPicture, type ChartNode, type Slide, type SlideNode, type TableCell, type TableNode, type TextBoxNode, type TextBlock,
} from '@openartifactsai/slides-core';
import { uiLocale } from '@openartifactsai/ui/language';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { pagerText } from '../lib/inline-view.ts';
import { buildPhases, hiddenFragments, type BuildStep } from './present.ts';

/** What a step leaves off the slide: elements by path ("2.0"), and parts of one by {@link partKey}. */
export type OffSlide = ReadonlySet<string>;

const pathKey = (path: readonly number[]): string => path.join('.');

/** A line of a text, or a series or category of a chart, that comes in by itself. */
export const partKey = (path: readonly number[], part: number): string => `${pathKey(path)}#${part}`;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The elements off the slide after `done` steps. */
export function offSlide(slide: Slide, steps: readonly BuildStep[], done: number): OffSlide {
  const off = new Set<string>();
  for (const [child, state] of buildPhases(slide, steps, done, false)) {
    const whole = typeof state === 'object' ? state.whole : state;
    if (whole === 'before' || whole === 'gone') off.add(pathKey([child]));
    if (typeof state !== 'object') continue;
    // A box's children are its parts.
    const key = slide.children[child]!.kind === 'box' ? (part: number) => pathKey([child, part]) : (part: number) => partKey([child], part);
    for (const [part, phase] of state.parts) if (phase === 'before') off.add(key(part));
  }
  const fragments = hiddenFragments(slide, steps, done);
  const visit = (node: SlideNode, path: number[]): void => {
    if (node.origin !== undefined && fragments.has(node.origin)) off.add(pathKey(path));
    if (node.kind === 'box') node.children.forEach((child, i) => visit(child, [...path, i]));
  };
  if (fragments.size > 0) slide.children.forEach((child, i) => visit(child, [i]));
  return off;
}

/** The words that steps `before + 1` to `after` bring in; empty when the show goes back or nothing can be said. */
export function wordsBroughtIn(slide: Slide, steps: readonly BuildStep[], before: number, after: number): string {
  if (after <= before) return '';
  return revealedWords(slide, offSlide(slide, steps, before), offSlide(slide, steps, after));
}

/** The words that are on the slide now and were not before. */
export function revealedWords(slide: Slide, before: OffSlide, now: OffSlide): string {
  const words: string[] = [];
  const visit = (node: SlideNode, path: number[], withParent: boolean): void => {
    const key = pathKey(path);
    if (now.has(key)) return;
    const appears = withParent || before.has(key);
    const partAppears = (part: number): boolean => before.has(partKey(path, part)) && !now.has(partKey(path, part));
    switch (node.kind) {
      case 'text':
      case 'list':
      case 'textbox':
        words.push(...linesBroughtIn(textLines(node), appears, (line) => before.has(partKey(path, line)), (line) => now.has(partKey(path, line))));
        break;
      case 'shape':
        if (appears) words.push(nodeText(node));
        break;
      case 'image':
      case 'svg':
      case 'icon':
        if (appears) words.push(described(node));
        break;
      case 'table':
        if (appears) words.push(...tableSentences(node));
        break;
      case 'chart':
        if (appears) words.push(node.chart.title ?? '');
        words.push(...chartParts(node).filter((_name, part) => partAppears(part)));
        break;
      case 'box':
        node.children.forEach((child, i) => visit(child, [...path, i], appears));
    }
  };
  slide.children.forEach((child, i) => visit(child, [i], false));
  return words.map(oneLine).filter(Boolean).join(' ');
}

interface TextLine {
  text: string;
  level: number;
}

function textLines(node: TextBlock | TextBoxNode): TextLine[] {
  if (node.kind === 'textbox') return node.blocks.flatMap(textLines);
  if (node.kind === 'list') return node.items.map((item) => ({ text: runsText(item.runs), level: item.level ?? 0 }));
  return runsText(node.runs).split('\n').map((text) => ({ text, level: 0 }));
}

/** A line set in under another comes in with it, unless it has a step of its own. */
function linesBroughtIn(lines: readonly TextLine[], appears: boolean, wasOff: (line: number) => boolean, isOff: (line: number) => boolean): string[] {
  const above: Array<{ level: number; was: boolean; is: boolean }> = [];
  return lines.flatMap(({ text, level }, i) => {
    while (above.length > 0 && above.at(-1)!.level >= level) above.pop();
    const own = level === 0 || wasOff(i) || !above.length;
    const state = own ? { level, was: wasOff(i), is: isOff(i) } : { ...above.at(-1)!, level };
    above.push(state);
    return (appears || state.was) && !state.is ? [text] : [];
  });
}

/** The parts a chart comes in by: its series, or else its categories. */
function chartParts({ chart }: ChartNode): string[] {
  return chart.build === 'series' ? chart.series.map((series) => series.name) : chart.categories;
}

/** A picture's description. An icon without one has none here, and its name only in a table cell. */
function described(picture: { kind: string; alt?: string }): string {
  if (picture.kind === 'image' && picture.alt !== undefined && altIsFileName(picture.alt)) return '';
  return picture.alt ?? '';
}

/** The words of a cell with the names of the pictures beside them; a picture named like the text is not said twice. */
export function cellWords(cell: TableCell): string {
  const text = runsText(cell.runs);
  const names = (pictures: readonly CellPicture[] = []): string[] =>
    pictures.map((picture) => (picture.kind === 'icon' ? (picture.ariaLabel ?? picture.name) : described(picture))).filter((name) => name !== text);
  return oneLine([...names(cell.before), text, ...names(cell.after)].join(' '));
}

/** A table as sentences, one a row, each cell after the heading of its column. */
export function tableSentences(table: TableNode): string[] {
  const { cols, slots } = buildTableSpanGrid(table);
  const owner = (row: number, col: number): string | undefined => {
    const slot = slots[row]?.[col];
    return slot && `${slot.ownerRow}.${slot.ownerCol}`;
  };
  const words = (row: number, col: number): string => {
    const slot = slots[row]?.[col];
    return slot ? cellWords(table.rows[slot.ownerRow]!.cells[slot.ownerCol]!) : '';
  };
  const rows = table.rows.map((_row, row) => row);
  const columns = Array.from({ length: cols }, (_, col) => col);
  if (rows.every((row) => columns.every((col) => words(row, col) === ''))) return [];

  const sameAsLeft = (row: number, col: number): boolean => col > 0 && owner(row, col) === owner(row, col - 1);
  const wholeRow = (row: number): boolean => cols > 1 && columns.every((col) => col === 0 || sameAsLeft(row, col));
  const continues = (row: number): boolean => columns.every((col) => (slots[row]?.[col]?.ownerRow ?? row) < row);
  const headed = table.rows[0]!.cells.every((cell) => cell.tag === 'th');
  const headings = headed && !wholeRow(0) && rows.some((row) => row > 0 && !wholeRow(row) && !continues(row));

  const cellSentence = (row: number, col: number): string => {
    const text = words(row, col) || uiText('empty');
    const heading = headings && !wholeRow(row) && (slots[row]?.[col]?.ownerRow ?? row) > 0 ? words(0, col) : '';
    return heading === '' ? text : uiFormat`${heading}: ${text}`;
  };
  const list = new Intl.ListFormat(uiLocale('en'), { type: 'conjunction', style: 'narrow' });
  return rows.flatMap((row) => {
    if ((headings && row === 0) || continues(row)) return [];
    if (wholeRow(row)) return words(row, 0) === '' ? [] : [uiFormat`${words(row, 0)}.`];
    const spoken = columns.filter((col) => !(headed && sameAsLeft(0, col) && sameAsLeft(row, col)));
    return [uiFormat`${list.format(spoken.map((col) => cellSentence(row, col)))}.`];
  });
}

const TITLE_MAX = 42;

/** "Slide 2 of 9: Plan": the slide a show is on, counted among the slides that play. */
export function slideWords(slide: Slide, index: number, count: number): string {
  return pagerText(index, count, slideTitle(slide, TITLE_MAX)).announcement;
}

/** Where a show was when it last spoke. */
export interface Spoken {
  id: string;
  done: number;
  blank: boolean;
}

/**
 * What to say on reaching `done` steps of a slide. Moving through the steps
 * of the slide the show last spoke on says what came in, or how far along
 * the slide is; anything else says which slide this is.
 */
export function stepWords(slide: Slide, steps: readonly BuildStep[], done: number, place: { index: number; count: number }, last: Spoken | null): string {
  if (last?.id !== slide.id || last.blank || last.done === done || done === 0) return slideWords(slide, place.index, place.count);
  return wordsBroughtIn(slide, steps, last.done, done) || uiFormat`Step ${done} of ${steps.length}`;
}

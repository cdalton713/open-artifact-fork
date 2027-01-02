/** Commands on the selected words take part in the browser's typing history. */
import { formatRgba, isUnderlined, markedWeight, normalizeRuns, runsLength, sliceRuns, toRgba, withBold, withHighlight, withoutHighlight, withUnderline, type Marks, type Rgba, type Run, type SlideNode, type StyleMap, textSubject } from '@openartifactsai/slides-core';
import { copyAppearance, type CopiedStyle } from './copied-style.ts';
import { readRuns, runsToHtml } from './richtext.ts';
import { stepFontSize } from './text-keys.ts';

export function wordAppearance(node: SlideNode, selection: Range): CopiedStyle {
  const copied = copyAppearance(textSubject(node));
  const start = selection.startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  if (!element) return copied;
  const css = getComputedStyle(element);
  const scale = Number(css.getPropertyValue('--open-artifacts-fit')) || 1;
  const size = Math.max(1, Math.round(parseFloat(css.fontSize) / scale * 100) / 100);
  const style: StyleMap = {
    ...copied.style,
    'font-size': `${size}px`,
    'font-weight': css.fontWeight,
    'font-style': css.fontStyle,
    'letter-spacing': css.letterSpacing,
    'text-transform': css.textTransform,
    color: css.color,
  };
  if (['underline', 'line-through'].includes(css.textDecorationLine)) style['text-decoration'] = css.textDecorationLine;
  return { ...copied, style, family: 'text' };
}

/** True when the selection was made from its end towards its start. */
export function isBackward(selection: Selection | null): boolean {
  if (!selection?.anchorNode || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  return selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
}

/** Keep selection boundaries through inline wrappers. The offsets here count text nodes only. */
function selectCharacters(root: HTMLElement, offset: number, length: number, backward: boolean): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let start = 0;
  const range = document.createRange();
  let begun = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = start + (node.nodeValue?.length ?? 0);
    if (!begun && offset < end) {
      range.setStart(node, offset - start);
      begun = true;
    }
    if (begun && offset + length <= end) {
      range.setEnd(node, offset + length - start);
      const { startContainer: from, startOffset: at, endContainer: to, endOffset: until } = range;
      if (backward) window.getSelection()?.setBaseAndExtent(to, until, from, at);
      else window.getSelection()?.setBaseAndExtent(from, at, to, until);
      return;
    }
    start = end;
  }
}

const PARAGRAPHS = 'p,h1,h2,h3,li,td,th,pre,div';

/** The paragraphs of an edited text a range is in: its innermost blocks, or the text itself when it has none. */
function paragraphsIn(root: HTMLElement, range: Range): HTMLElement[] {
  const blocks = [...root.querySelectorAll<HTMLElement>(PARAGRAPHS)].filter((block) => !block.querySelector(PARAGRAPHS));
  return blocks.length ? blocks.filter((block) => range.intersectsNode(block)) : [root];
}

/** How many characters of the runs a piece of an edited text holds. */
function charsIn(piece: Range): number {
  return piece.toString().replace(/\u200b/g, '').length + piece.cloneContents().querySelectorAll('br').length;
}

/** Where the words of a range are in the characters of a paragraph it touches. */
function placeIn(paragraph: HTMLElement, range: Range): { start: number; end: number } {
  const before = document.createRange();
  before.selectNodeContents(paragraph);
  const within = before.cloneRange();
  if (paragraph.contains(range.startContainer)) {
    before.setEnd(range.startContainer, range.startOffset);
    within.setStart(range.startContainer, range.startOffset);
  } else before.collapse(true);
  if (paragraph.contains(range.endContainer)) within.setEnd(range.endContainer, range.endOffset);
  const start = charsIn(before);
  return { start, end: start + charsIn(within) };
}

/** The color the text of an element is drawn in, as the file would write it. */
export function inkOf(el: Element): string {
  const { color } = getComputedStyle(el);
  const ink = toRgba(color);
  return ink ? formatRgba(ink) : color;
}

const weightOf = (el: Element): number => Number(getComputedStyle(el).fontWeight) || 400;

/** Puts `html` where `place` is, as a step of the browser's typing history. */
function writeOver(place: Range, html: string): boolean {
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(place);
  return document.execCommand('insertHTML', false, html);
}

/** Changes the marks of the selected words; `fn` also gets the paragraph they are in, and its weight. */
export function changeWords(
  root: HTMLElement,
  range: Range | null,
  fn: (marks: Marks | undefined, weight: number, paragraph: HTMLElement) => Marks,
  backward = isBackward(window.getSelection()),
): boolean {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return false;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const offset = before.toString().length;
  const chars = range.toString().length;
  // A cloned range omits its enclosing link or style span, and the browser rewrites the styles of a piece it joins
  // to other words. Work from full paragraphs, with marks, so that even a selection exactly inside a link keeps it.
  const touched = paragraphsIn(root, range).map((paragraph) => {
    const { start, end } = placeIn(paragraph, range);
    const runs = readRuns(paragraph, true);
    const weight = weightOf(paragraph);
    const middle = sliceRuns(runs, start, end).map((run) => ({ text: run.text, marks: fn(run.marks, weight, paragraph) }));
    const html = runsToHtml(normalizeRuns([...sliceRuns(runs, 0, start), ...middle, ...sliceRuns(runs, end, Infinity)]));
    return { paragraph, html, changed: start < end && end <= runsLength(runs) };
  });
  if (!touched.some(({ changed }) => changed)) return false;
  root.focus({ preventScroll: true });
  const place = document.createRange();
  const [first, last] = [touched[0]!.paragraph, touched.at(-1)!.paragraph];
  if (first !== last && touched.every(({ paragraph }) => paragraph.tagName === 'LI' && paragraph.parentElement === first.parentElement)) {
    // The items of a list can be put in together, as one step to undo. Other blocks would end up inside each other.
    place.setStart(first, 0);
    place.setEnd(last, last.childNodes.length);
    const items = touched.map(({ paragraph, html }) => {
      const item = paragraph.cloneNode(false) as HTMLElement;
      item.innerHTML = html || '<br>';
      return item.outerHTML;
    });
    if (!writeOver(place, items.join(''))) return false;
  } else {
    for (const { paragraph, html, changed } of touched) {
      place.selectNodeContents(paragraph);
      if (changed && !writeOver(place, html)) return false;
    }
  }
  selectCharacters(root, offset, chars, backward);
  return true;
}

/** The link a caret rests in or a selection touches. */
function touchedLink(root: HTMLElement, range: Range): HTMLAnchorElement | undefined {
  return [...root.querySelectorAll('a')].find((link) => range.intersectsNode(link));
}

/** The words an underline command works on where a link is involved: the selection, or for a caret the whole link around it. */
function linkedWords(root: HTMLElement, range: Range | null): { range: Range; runs: Run[] } | null {
  const link = range && touchedLink(root, range);
  if (!range || !link) return null;
  let words = range;
  if (range.collapsed) {
    if (!link.contains(range.startContainer)) return null;
    words = document.createRange();
    words.selectNodeContents(link);
  }
  const runs = selectedRuns(root, words).map(({ run }) => run);
  return runs.some((run) => run.marks?.href) ? { range: words, runs } : null;
}

/** True when the range holds part of a link that draws no line. */
export function touchesPlainLink(root: HTMLElement, range: Range): boolean {
  return Boolean(linkedWords(root, range)?.runs.some((run) => run.marks?.plainLink));
}

function allUnderlined(runs: readonly Run[]): boolean {
  return runs.every((run) => isUnderlined(run.marks));
}

/** Whether the selected words are underlined, a link's own line included; null where no link is involved and the browser can tell. */
export function linkUnderline(root: HTMLElement, range: Range | null): boolean | null {
  const words = linkedWords(root, range);
  return words && allUnderlined(words.runs);
}

/** Turns the underline of the selected words, or of the link the caret is in, on or off; false where no link is involved. */
export function toggleLinkUnderline(root: HTMLElement, range: Range | null): boolean {
  const words = linkedWords(root, range);
  if (!words) return false;
  const on = !allUnderlined(words.runs);
  return changeWords(root, words.range, (marks) => withUnderline(marks, on));
}

/** What clearing the format leaves of the marks: the link with its line on or off, and a formula. */
export function unformatted(marks?: Marks): Marks {
  return { href: marks?.href, plainLink: marks?.plainLink, math: marks?.math };
}

export function sizeWords(
  root: HTMLElement,
  range: Range | null,
  value: { size: number } | { step: 1 | -1 },
  backward?: boolean,
): boolean {
  const fallback = Number.parseFloat(getComputedStyle(root).fontSize) || 32;
  return changeWords(root, range, (marks) => {
    const size = Number.parseFloat(marks?.look?.['font-size'] ?? '') || fallback;
    const next = 'size' in value ? value.size : stepFontSize(size, value.step);
    return { ...marks, look: { ...marks?.look, 'font-size': `${next}px` } };
  }, backward);
}

/** The words of a selection, each run with the weight of the paragraph it is in. */
function selectedRuns(root: HTMLElement, range: Range): Array<{ run: Run; weight: number }> {
  return paragraphsIn(root, range).flatMap((paragraph) => {
    const { start, end } = placeIn(paragraph, range);
    const weight = weightOf(paragraph);
    return sliceRuns(readRuns(paragraph, true), start, end).filter((run) => run.text.trim()).map((run) => ({ run, weight }));
  });
}

const drawnBold = (words: ReturnType<typeof selectedRuns>): boolean => words.every(({ run, weight }) => markedWeight(run.marks, weight) >= 600);

/** Whether all the selected words are drawn bold; null when no words are selected. */
export function wordsAreBold(root: HTMLElement, range: Range | null): boolean | null {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return null;
  const words = selectedRuns(root, range);
  return words.length ? drawnBold(words) : null;
}

/**
 * Turns bold on or off for the selected words, each back to the weight of the text around it where that will do.
 * False where the browser's own Bold does the same: words with no weight of their own in text that is not bold.
 */
export function toggleWordsBold(root: HTMLElement, range: Range | null): boolean {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return false;
  const words = selectedRuns(root, range);
  if (words.every(({ run, weight }) => weight < 600 && !run.marks?.regular && !run.marks?.look?.['font-weight'])) return false;
  const on = !drawnBold(words);
  return changeWords(root, range, (marks, weight) => withBold(marks, weight, on) ?? {});
}

/** Whether all the selected words stand on a highlight; null when no words are selected. */
export function wordsAreHighlighted(root: HTMLElement, range: Range | null): boolean | null {
  if (!range || range.collapsed || !root.contains(range.commonAncestorContainer)) return null;
  const words = selectedRuns(root, range);
  return words.length ? words.every(({ run }) => run.marks?.look?.background) : null;
}

/** Highlights the selected words for the color their text has, or takes the highlight off when they all have one. `ground` is what the text stands on, when that is one color. */
export function toggleWordsHighlight(root: HTMLElement, range: Range | null, ground: Rgba | null, backward?: boolean): boolean {
  const on = !wordsAreHighlighted(root, range);
  return changeWords(root, range, (marks, _weight, paragraph) => {
    const ink = inkOf(paragraph);
    return (on ? withHighlight(marks, ink) : withoutHighlight(marks, ink, ground)) ?? {};
  }, backward);
}

/** Whether a selection holds every word of the text; space at either end does not count. */
export function holdsWholeText(root: HTMLElement, range: Range | null): boolean {
  const words = range && root.contains(range.commonAncestorContainer) ? range.toString().trim() : '';
  return words !== '' && words === (root.textContent ?? '').trim();
}

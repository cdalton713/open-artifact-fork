/**
 * Which characters of a drawn formula come from a stretch of its source. The renderer keeps no places: the formula is
 * drawn once more with the stretches in groups of their own, and as long as that draws the same characters, the groups
 * say which.
 */
import type { Span } from './diagram-source.ts';
import { MARK_CLASS, renderNow } from './live.ts';

export interface MarkedStretch extends Span {
  id: string;
}

const DRAWN = '.katex-html';

/** `span`, with a command cut in two taken whole. */
export function wholeCommands(source: string, { from, to }: Span): Span {
  const command = /\\[a-zA-Z]*$/.exec(source.slice(0, from));
  return { from: command?.index ?? from, to: to + /^[a-zA-Z]*/.exec(source.slice(to))![0].length };
}

/** The words of a stretch one by one, without signs between them and line breaks. */
export function wordsApart(source: string, stretch: MarkedStretch): MarkedStretch[] {
  return [...source.slice(stretch.from, stretch.to).matchAll(/\S+/g)]
    .filter(([word]) => !/[+\-*/=<>&]|\\\\/.test(word))
    .map(({ 0: word, index }) => ({ id: stretch.id, from: stretch.from + index, to: stretch.from + index + word.length }));
}

/** The source with each stretch in a group, from the last to the first; one that overlaps a later one is left out. */
export function withGroups(source: string, stretches: readonly MarkedStretch[]): string {
  let marked = source;
  let start = source.length;
  stretches
    .map((stretch, index) => ({ ...stretch, index }))
    .sort((a, b) => b.from - a.from)
    .forEach(({ from, to, index }) => {
      if (to > start || from >= to) return;
      marked = `${marked.slice(0, from)}\\htmlClass{${MARK_CLASS}-${index}}{${marked.slice(from, to)}}${marked.slice(to)}`;
      start = from;
    });
  return marked;
}

const textsIn = (element: Element): Text[] => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  while (walker.nextNode()) found.push(walker.currentNode as Text);
  return found;
};

/** The elements of the drawn formula whose characters come from the stretches, with whose they are. */
function drawnFrom(pane: Element, source: string, stretches: readonly MarkedStretch[], inLine = false): Map<Element, Set<string>> | null {
  const drawn = pane.querySelector(DRAWN);
  if (!drawn || !stretches.length) return null;
  const again = renderNow('latex', withGroups(source, stretches), inLine);
  if (!again.ok) return null;
  const holder = document.createElement('div');
  holder.innerHTML = again.html;
  const marked = holder.querySelector(DRAWN);
  if (marked?.textContent !== drawn.textContent) return null;
  const spans: Array<Span & { id: string }> = [];
  let at = 0;
  for (const text of textsIn(marked!)) {
    const to = at + text.data.length;
    for (let group = text.parentElement?.closest(`[class*="${MARK_CLASS}-"]`); group; group = group.parentElement?.closest(`[class*="${MARK_CLASS}-"]`)) {
      const index = new RegExp(String.raw`${MARK_CLASS}-(\d+)`).exec(group.className)?.[1];
      if (index !== undefined) spans.push({ from: at, to, id: stretches[Number(index)]!.id });
    }
    at = to;
  }
  const found = new Map<Element, Set<string>>();
  at = 0;
  for (const text of textsIn(drawn)) {
    const to = at + text.data.length;
    const element = text.parentElement!;
    for (const span of spans) if (element !== drawn && span.from < to && span.to > at) found.set(element, (found.get(element) ?? new Set()).add(span.id));
    at = to;
  }
  return found;
}

/** What is selected of a formula, on its drawing. */
export function selectedInFormula(pane: Element, source: string, selected: Span): Element[] {
  const stretch = { id: '', ...wholeCommands(source, selected) };
  const found = drawnFrom(pane, source, [stretch]) ?? drawnFrom(pane, source, wordsApart(source, stretch));
  return [...(found?.keys() ?? [])];
}

/** The comments on a formula, on its drawing (`inLine`: in a line of text): together, or those that can be told apart one by one. */
export function commentsInFormula(pane: Element, source: string, stretches: readonly MarkedStretch[], inLine = false): Map<Element, Set<string>> {
  const together = drawnFrom(pane, source, stretches, inLine);
  if (together?.size || stretches.length < 2) return together ?? new Map();
  const found = new Map<Element, Set<string>>();
  for (const stretch of stretches) for (const [element, ids] of drawnFrom(pane, source, [stretch], inLine) ?? []) found.set(element, new Set([...(found.get(element) ?? []), ...ids]));
  return found;
}

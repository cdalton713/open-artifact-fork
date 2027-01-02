import { attributeValue, textContent, type HtmlElement, type HtmlNode } from './html.ts';
import type { TemplateModel } from './template.ts';

export const inlineTags = new Set('a abbr b bdi bdo br cite code del dfn em i ins kbd mark q s samp small span strike strong sub sup u var wbr'.split(' '));

const hangul = /\p{sc=Hangul}/u;
const joined = [
  'Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Tibetan',
].map(script => new RegExp('\\p{Script_Extensions=' + script + '}', 'u'));

const gapless = (text: string): boolean => {
  const korean = hangul.test(text);
  for (const c of text) {
    if (/\p{Script_Extensions=Latin}/u.test(c) || (korean && /\p{Script_Extensions=Hangul}/u.test(c))) continue;
    if (joined.some(test => test.test(c))) return true;
  }
  return false;
};

/** Decide if a bare line break separates two words rather than laying out tags. */
export function separateWords(before: string, after: string, link: boolean): boolean {
  const tail = before.trimEnd().slice(-40);
  const head = after.trimStart().slice(0, 2);
  if (!/^\p{Letter}/u.test(head) || gapless(tail + head)) return false;
  if (link && hangul.test(tail.at(-1) ?? '')) return true;
  const letters = [...tail.matchAll(/\p{Letter}/gu)];
  if (letters.length < 2) return false;
  const last = letters.at(-1)!;
  const punctuation = tail.slice(last.index + last[0].length);
  return !/[\p{Number}\p{Currency_Symbol}\p{Dash_Punctuation}}]/u.test(punctuation) && !/^\p{Mark}*\u00b7$/u.test(punctuation);
}

const cssSpacing = (value: string) => {
  if (value.trimStart().startsWith('{{')) return true;
  const normalized = value.toLowerCase().replaceAll('-', '');
  return /whitespace(?:collapse)?\s*:\s*(?:break|pre|var|\{\{)/.test(normalized);
};
const layouts = new WeakMap<TemplateModel, boolean>();

function styled(model: TemplateModel): boolean {
  if (!layouts.has(model)) {
    const css = model.elements.filter(el => el.tag === 'style').map(textContent).join(';');
    layouts.set(model, css.includes('inline-') || cssSpacing(css));
  }
  return layouts.get(model)!;
}

const style = (el: HtmlElement) => attributeValue(el, 'style') ?? '';
const includesControl = (el: HtmlElement): boolean => el.children.some(child =>
  child.type === 'element' && (child.tag === 'button' || style(child).includes('display') || includesControl(child)),
);

function edgeText(el: HtmlElement): string {
  if (['sub', 'sup'].includes(el.tag) || style(el).includes('display') || style(el).startsWith('{{') || includesControl(el)) return '';
  return textContent(el);
}

export function lineSeparatesWords(model: TemplateModel, siblings: readonly HtmlNode[], index: number, parent: HtmlElement | null): boolean {
  const node = siblings[index];
  if (node?.type !== 'text') return false;
  const gap = node.value;
  const explicit = gap.includes('\u00a0');
  const typed = gap === '\t\n';
  if (!explicit && !gap.includes('\n')) return false;
  const edge = explicit || typed ? parent : null;
  const left = siblings[index - 1] ?? edge;
  const right = siblings[index + 1] ?? edge;
  if (left?.type !== 'element' || right?.type !== 'element' || !inlineTags.has(left.tag) || !inlineTags.has(right.tag)) return false;
  let box = parent;
  while (box && (box.tag === 'sc-for' || box.tag === 'sc-if')) box = box.parent;
  if (box && ['x-import', 'dc-import'].includes(box.tag)) return false;
  if (typed) return true;
  for (let at = box; at; at = at.parent) {
    if (at.tag === 'code' || at.tag === 'pre' || cssSpacing(style(at))) return false;
  }
  if (styled(model)) return false;
  if (!explicit) return separateWords(edgeText(left), edgeText(right), left.tag === 'a');
  if (edge && (edge === left || edge === right) && attributeValue(edge, 'children') != null) return false;
  return ![left, right].some(el => style(el).includes('display') && style(el).includes('width'));
}

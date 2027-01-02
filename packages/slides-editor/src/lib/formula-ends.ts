/** Leaving a formula, a superscript or a subscript while typing: the browser goes on in the look of the letter before the caret. */

import { onWebKit } from './typed-steps.ts';

const FORMULA = '[data-words="math"]';
const BLOCKS = 'p,h1,h2,h3,li,td,th,div';

const elementOf = (node: Node | null | undefined): Element | null => (node instanceof Element ? node : (node?.parentElement ?? null));

/** The words of `around` after the caret, on the caret's line. */
function wordsAfter(around: Element, node: Node, offset: number): string {
  const rest = document.createRange();
  rest.selectNodeContents(around);
  rest.setStart(node, offset);
  const words = rest.cloneContents();
  const lineEnd = words.querySelector('br,ul,ol');
  if (!lineEnd) return words.textContent ?? '';
  const line = document.createRange();
  line.setStart(words, 0);
  line.setEndBefore(lineEnd);
  return line.toString();
}

/** What a text typed after a formula at the end of a line does to it. `inside` says the words typed last went into it. */
export function formulaEnd(formula: string, typed: string | null, inside: boolean): 'plain' | 'leave' | 'replace-space' | null {
  if (formula === '') return 'plain';
  if (typed !== ' ') return null;
  if (formula.trimEnd() !== formula) return 'replace-space';
  return inside ? null : 'leave';
}

/** With the caret after a superscript or subscript, the function to call once its line is broken: the next line is ordinary text. */
function endScript(): (() => void) | null {
  const selection = document.getSelection();
  const node = selection?.focusNode;
  const script = elementOf(node)?.closest('sup,sub');
  if (!script || !node || !selection.isCollapsed || wordsAfter(script, node, selection.focusOffset)) return null;
  const command = script.tagName === 'SUP' ? 'superscript' : 'subscript';
  return () => {
    if (onWebKit()) moveOutOfScript(selection);
    else if (document.queryCommandState(command)) document.execCommand(command);
  };
}

/** WebKit knows no script on an empty line, yet types in it. There the undo steps are kept apart from the browser's, so the page may be changed directly. */
function moveOutOfScript(selection: Selection): void {
  const script = elementOf(selection.focusNode)?.closest('sup,sub');
  if (!script) return;
  const breaks = [...script.querySelectorAll('br')];
  const last = breaks.at(-1);
  if (!last) return;
  if (script.textContent) script.after(...breaks);
  else script.replaceWith(last);
  const caret = document.createRange();
  caret.setStartBefore(last);
  selection.collapse(caret.startContainer, caret.startOffset);
}

export function breakLine(): void {
  const end = endScript();
  document.execCommand('insertLineBreak');
  end?.();
}

/** A space leaves the formula that ends the line, the second one when the formula is just being typed. */
export function watchFormulaEnds(el: HTMLElement, signal: AbortSignal): void {
  let inside = false;
  let end: (() => void) | null = null;
  const capture = { capture: true, signal };
  el.addEventListener('pointerdown', () => { inside = false; }, capture);
  el.addEventListener('keydown', ({ key }) => {
    if (key.startsWith('Arrow') || key.startsWith('Page') || ['Home', 'End', 'Enter'].includes(key)) inside = false;
  }, capture);
  el.addEventListener('beforeinput', (event) => {
    end = event.inputType === 'insertParagraph' ? endScript() : null;
    const selection = document.getSelection();
    const node = selection?.focusNode;
    const formula = elementOf(node)?.closest(FORMULA);
    const typing = event.inputType === 'insertText' || event.inputType === 'insertCompositionText';
    if (formula && node && typing && selection.isCollapsed && !wordsAfter(formula.closest(BLOCKS) ?? el, node, selection.focusOffset)) {
      const does = formulaEnd(formula.textContent ?? '', event.data, inside);
      if (does === 'plain') {
        formula.removeAttribute('data-words');
        formula.removeAttribute('style');
      } else if (does && event.inputType === 'insertText') {
        event.preventDefault();
        if (does === 'replace-space') document.execCommand('delete');
        document.execCommand('insertHTML', false, '<span style="white-space:pre-wrap"> </span>');
        return;
      }
    }
    inside = Boolean(formula);
  }, capture);
  el.addEventListener('input', () => {
    const leave = end;
    end = null;
    leave?.();
  }, capture);
}

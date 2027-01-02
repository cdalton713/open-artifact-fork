/**
 * Words with a look of their own sit in a `<span data-words>`, colored ones
 * in a `<span style>`. When the browser joins, splits or restores lines it may
 * drop such a span or write it anew without its mark; these functions give
 * the words their spans back.
 */

const LOOK = '[data-words]';
const COLOR = 'span[style]:not([data-words])';

/**
 * How far a stretch of `after` moved from its place in `before`, when none of
 * it was typed or removed: the texts are lined up from both ends.
 */
export function shiftOf(before: string, after: string, start: number, end: number): number | null {
  const shorter = Math.min(before.length, after.length);
  const grown = after.length - before.length;
  let tail = 0;
  while (tail < shorter && after[after.length - 1 - tail] === before[before.length - 1 - tail]) tail++;
  if (start >= after.length - tail) return -grown;
  let head = 0;
  while (head < shorter && after[head] === before[head]) head++;
  return end <= head ? 0 : null;
}

function textsIn(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  return texts;
}

const wordsOf = (root: HTMLElement): string => (root.textContent ?? '').replaceAll('\u00a0', ' ');
const spanOf = (text: Text, kind: string): HTMLElement | null => text.parentElement?.closest<HTMLElement>(kind) ?? null;

/** Writes a look on a span, next to what else the span says (its color). */
function copyLook(from: HTMLElement, to: HTMLElement): void {
  to.setAttribute('data-words', from.getAttribute('data-words')!);
  for (const property of from.style) to.style.setProperty(property, from.style.getPropertyValue(property));
}

/** Puts a text node into a span like the one it was in, the one before it if that is alike. */
function wrap(text: Text, span: HTMLElement): void {
  const bare = span.cloneNode() as HTMLElement;
  const before = text.previousSibling;
  if (before?.cloneNode().isEqualNode(bare)) before.appendChild(text);
  else {
    text.before(bare);
    bare.append(text);
  }
}

/** Gives a text node its look back, through the span it has if that says nothing else. Returns whether the node moved. */
function giveLook(text: Text, span: HTMLElement, direct: boolean): boolean {
  const parent = text.parentElement!;
  const own = spanOf(text, LOOK);
  if (own === span) return false;
  if (own) {
    if (own.getAttribute('data-words') === span.getAttribute('data-words')) copyLook(span, own);
    return false;
  }
  if (direct && parent.tagName === 'SPAN' && !parent.style.fontWeight && parent.childNodes.length === 1) {
    copyLook(span, parent);
    return false;
  }
  for (let around = parent; ['B', 'I', 'U', 'S', 'STRIKE'].includes(around.tagName); around = around.parentElement!) {
    around.style.fontSize = around.style.verticalAlign = '';
    if (!around.getAttribute('style')) around.removeAttribute('style');
  }
  wrap(text, span);
  return true;
}

interface Owner {
  look: HTMLElement | null;
  color: HTMLElement | null;
  /** The text sat in the look's span itself, with no bold or link between. */
  direct: boolean;
}

/** Remembers which look each character has; the function returned gives the characters still there theirs back. */
export function rememberLooks(root: HTMLElement): () => void {
  const words = wordsOf(root);
  const owners: Owner[] = [];
  for (const text of textsIn(root)) {
    const look = spanOf(text, LOOK);
    const owner = { look, color: spanOf(text, COLOR), direct: look === text.parentElement };
    for (let i = 0; i < text.length; i++) owners.push(owner);
  }
  return () => {
    const now = wordsOf(root);
    const lost: Array<{ text: Text; from: Owner }> = [];
    let end = 0;
    for (const node of textsIn(root)) {
      const start = end;
      end += node.length;
      const shift = node.length ? shiftOf(words, now, start, end) : null;
      if (shift === null) continue;
      const from = owners.slice(start + shift, end + shift);
      const lookLost = from.some((owner) => owner.look && spanOf(node, LOOK) !== owner.look);
      const colorLost = !spanOf(node, COLOR) && !spanOf(node, LOOK)?.style.color && from.some((owner) => owner.color);
      if (!lookLost && !colorLost) continue;
      // The browser may have joined words of two looks in one node.
      for (let text = node, at = 0; at < from.length; ) {
        const owner = from[at]!;
        const next = from.findIndex((other, i) => i > at && other !== owner);
        const rest = next < 0 ? null : text.splitText(next - at);
        lost.push({ text, from: owner });
        if (!rest) break;
        text = rest;
        at = next;
      }
    }
    const selection = document.getSelection();
    const kept = selection && { anchor: selection.anchorNode, from: selection.anchorOffset, focus: selection.focusNode, to: selection.focusOffset };
    let moved = false;
    for (const { text, from } of lost) {
      if (from.look) moved = giveLook(text, from.look, from.direct) || moved;
      if (from.color && !spanOf(text, COLOR) && !spanOf(text, LOOK)?.style.color) {
        wrap(text, from.color);
        moved = true;
      }
    }
    if (moved && kept?.anchor instanceof Text && kept.focus instanceof Text) selection!.setBaseAndExtent(kept.anchor, kept.from, kept.focus, kept.to);
  };
}

/** Whether an edit may make the browser write spans anew. */
export function mayDropLooks(edit: { inputType: string; selecting: boolean; inItem: boolean; atEdge: boolean }): boolean {
  const { inputType, selecting, inItem, atEdge } = edit;
  if (inputType === 'historyRedo' || inputType === 'deleteByCut') return true;
  if (inputType === 'insertParagraph') return selecting;
  if (!inItem) return false;
  return inputType.startsWith('delete') ? selecting || atEdge : inputType.startsWith('insertText') && selecting;
}

export function keepLooks(el: HTMLElement, signal: AbortSignal): void {
  let restore: (() => void) | null = null;
  const settle = (): void => {
    restore?.();
    restore = null;
  };
  el.addEventListener('beforeinput', (event) => {
    restore = null;
    const selection = document.getSelection();
    const node = selection?.anchorNode;
    if (!selection || !node) return;
    const inItem = Boolean((node instanceof Element ? node : node.parentElement)?.closest('li'));
    const atEdge = selection.anchorOffset === 0 || selection.anchorOffset === (node.textContent?.length ?? 0);
    if (el.querySelector(`${LOOK},${COLOR}`) && mayDropLooks({ inputType: event.inputType, selecting: !selection.isCollapsed, inItem, atEdge })) restore = rememberLooks(el);
  }, { capture: true, signal });
  el.addEventListener('input', settle, { capture: true, signal });
}

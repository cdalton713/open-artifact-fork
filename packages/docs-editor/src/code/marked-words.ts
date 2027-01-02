/** Words marked in a rendered preview, as they are put on the clipboard: with the structure they stand in. */

const INLINE = 'strong, em, s, code, a, br';
const BLOCKS = 'input, p, h1, h2, h3, h4, h5, h6, hr, blockquote, ul, ol, li, table, thead, tbody, tr, th, td';
const KEPT = `${INLINE}, ${BLOCKS}`;
const KEPT_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = { A: ['href'], INPUT: ['type', 'checked', 'disabled'], LI: ['value'], OL: ['start'] };
const KEPT_STYLES: Readonly<Record<string, RegExp>> = {
  LI: /^list-style-type:\s*['"]\d+[.)] ['"];?$/,
  TD: /^text-align:\s*(?:left|center|right);?$/,
  TH: /^text-align:\s*(?:left|center|right);?$/,
};

/** The range from the first marked character to the last: ends that lie before or after an element come into its text. */
function tightened(range: Range, pane: Element): Range | null {
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  let first: Text | null = null;
  let last: Text | null = null;
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!range.intersectsNode(text)) continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    if (to <= from) continue;
    first ??= text;
    last = text;
  }
  if (!first || !last) return null;
  const tight = document.createRange();
  tight.setStart(first, first === range.startContainer ? range.startOffset : 0);
  tight.setEnd(last, last === range.endContainer ? range.endOffset : last.length);
  return tight;
}

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/** The marked words as HTML; empty when there is something in them that a preview has no words for. */
export function markedHtml(pane: Element, marked: Range): string {
  const range = tightened(marked, pane);
  if (!range) return '';
  const holder = document.createElement('div');
  holder.append(range.cloneContents());
  let around = elementOf(range.commonAncestorContainer);
  for (let at = around; at && at !== pane; at = at.parentElement) if (!at.matches(KEPT)) return '';
  if (holder.querySelector(`:not(${KEPT})`)) return '';
  const wrap = (like: Element) => {
    const made = like.cloneNode(false) as Element;
    made.append(...holder.childNodes);
    holder.append(made);
  };
  if (!holder.querySelector(`:not(${INLINE})`)) {
    for (; around && around !== pane && around.matches(INLINE); around = around.parentElement) wrap(around);
    wrap(document.createElement(around && /^H[1-6]$/.test(around.tagName) ? around.tagName : 'p'));
  } else {
    for (; around && around !== pane; around = around.parentElement) {
      wrap(around);
      if (around.matches('ul, ol, table')) break;
    }
  }
  keepNumbers(holder, range.startContainer, around, pane);
  for (const element of holder.querySelectorAll('*')) {
    for (const { name } of [...element.attributes]) {
      const kept = name === 'style' ? KEPT_STYLES[element.tagName]?.test(element.getAttribute('style')!.trim()) : KEPT_ATTRIBUTES[element.tagName]?.includes(name);
      if (!kept) element.removeAttribute(name);
    }
  }
  return holder.innerHTML;
}

/** A numbered list marked from its middle goes on with its numbers. */
function keepNumbers(holder: Element, start: Node, outermost: Element | null, pane: Element): void {
  const around: Element[] = [];
  for (let at = start.parentElement; at && at !== pane; at = at === outermost ? null : at.parentElement) around.unshift(at);
  let copy = holder.firstElementChild;
  for (const element of around) {
    if (copy?.tagName !== element.tagName) return;
    const list = element.parentElement;
    if (list?.hasAttribute('start')) copy.parentElement?.setAttribute('start', String(Number(list.getAttribute('start')) + [...list.children].indexOf(element)));
    copy = copy.firstElementChild;
  }
}

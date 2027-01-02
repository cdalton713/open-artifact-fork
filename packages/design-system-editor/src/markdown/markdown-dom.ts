/** Adjacent pieces of one style are frequently separate DOM nodes after editing.
 * Write one pair of delimiters with any outer whitespace outside the pair. */
function mark(node: Node): string {
  if (!(node instanceof HTMLElement)) return '';
  switch (node.tagName) {
    case 'B': case 'STRONG': return '**';
    case 'I': case 'EM': return '*';
    case 'S': case 'DEL': case 'STRIKE': return '~~';
    case 'SPAN':
      if (/^(bold(er)?|[6-9]00)$/.test(node.style.fontWeight)) return '**';
      if (node.style.fontStyle === 'italic') return '*';
      if (node.style.textDecorationLine.includes('line-through')) return '~~';
  }
  return '';
}

function childrenOf(parent: Node): string {
  let output = '';
  let child = parent.firstChild;
  while (child) {
    const delimiter = mark(child);
    if (!delimiter) {
      output += markdownOf(child);
      child = child.nextSibling;
      continue;
    }
    let run = '';
    do {
      run += childrenOf(child);
      child = child.nextSibling;
    } while (child && mark(child) === delimiter);
    output += run.replace(/\S[\s\S]*\S|\S/, (body) => delimiter + body + delimiter);
  }
  return output;
}

/** An item whose `value` is the one before it: the browser copied it onto an item that Enter split off. */
function copiedNumber(item: Element): boolean {
  const value = item.getAttribute('value');
  return value !== null && item.previousElementSibling?.getAttribute('value') === value;
}

/** Drops the numbers Enter copied onto new list items, so they count on from the item before them. */
export function dropCopiedNumbers(root: Element): void {
  for (const item of root.querySelectorAll('ol > li[value]')) if (copiedNumber(item)) item.removeAttribute('value');
}

/** A list's `start` or an item's `value`, when it is a whole number of up to four digits. */
export function wholeNumber(text: string | null): number | undefined {
  return text !== null && /^\d{1,4}$/.test(text) ? Number(text) : undefined;
}

/**
 * The number each item of an ordered list shows: its own `value`, else one on from the item before it (one back in a
 * reversed list). Without a `start`, a list counts from 1, and a reversed one from its number of items.
 */
export function itemNumbers(values: readonly (number | undefined)[], start: number | undefined, reversed: boolean): number[] {
  let next = start ?? (reversed ? values.length : 1);
  return values.map((value) => {
    const shown = value ?? next;
    next = shown + (reversed ? -1 : 1);
    return Math.max(0, shown);
  });
}

function tickFence(text: string, shortest: number): string {
  let width = shortest;
  for (const run of text.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1);
  return '`'.repeat(width);
}

/** Serialize edited browser markup back to the Markdown a brand book stores. */
export function markdownOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue || '').replace(/\u00a0/g, ' ');
  if (!(node instanceof HTMLElement)) return '';
  const contents = () => childrenOf(node);
  switch (node.tagName) {
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
      return '#'.repeat(Number(node.dataset.level || node.tagName.slice(1))) + ' ' + contents() + '\n\n';
    case 'P': case 'DIV': return contents().trimEnd() + '\n\n';
    case 'BR': return '  \n';
    case 'CODE': {
      const value = node.textContent ?? '';
      const fence = tickFence(value, 1);
      const pad = /^`|`$|^ .* $/.test(value) && value.trim() ? ' ' : '';
      return fence + pad + value + pad + fence;
    }
    case 'PRE': {
      const clone = node.cloneNode(true) as HTMLElement;
      for (const br of clone.querySelectorAll('br')) br.replaceWith('\n');
      const code = clone.textContent ?? '';
      const fence = tickFence(code, 3);
      return fence + (node.dataset.lang || '') + '\n' + code + '\n' + fence + '\n\n';
    }
    case 'BLOCKQUOTE': return contents().trimEnd().split('\n').map((line) => '> ' + line).join('\n') + '\n\n';
    case 'HR': return '---\n\n';
    case 'A': return '[' + contents() + '](' + (node.dataset.target ?? node.getAttribute('href') ?? '') + ')';
    case 'IMG': return '![' + (node.getAttribute('alt') || '') + '](' + (node.dataset.target ?? node.getAttribute('src') ?? '') + ')';
    case 'INPUT': return node instanceof HTMLInputElement && node.type === 'checkbox' ? (node.checked ? '[x] ' : '[ ] ') : '';
    case 'UL': case 'OL': {
      // Each item is written with the number it shows; what it holds is indented under its marker.
      const items = Array.from(node.children);
      const numbers = itemNumbers(items.map((item) => (copiedNumber(item) ? undefined : wholeNumber(item.getAttribute('value')))),
        wholeNumber(node.getAttribute('start')), node.hasAttribute('reversed'));
      return (node.parentElement?.tagName === 'LI' ? '\n' : '') + items.map((item, i) => {
        const marker = node.tagName === 'UL' ? '- ' : `${Math.min(numbers[i]!, 9999)}. `;
        const nested = childrenOf(item).trimEnd().split('\n');
        return marker + nested.join('\n' + ' '.repeat(marker.length));
      }).join('\n') + '\n\n';
    }
    case 'TABLE': {
      const rows = Array.from((node as HTMLTableElement).rows);
      if (!rows[0]) return '';
      const cells = (values: string[]) => '| ' + values.join(' | ') + ' |';
      const row = (tr: HTMLTableRowElement) => cells(Array.from(tr.cells, (cell) => childrenOf(cell).trim().replace(/\|/g, '\\|')));
      const alignment = Array.from(rows[0].cells, (cell) => ({ center: ':---:', left: ':---', right: '---:' })[cell.style.textAlign] ?? '---');
      return [row(rows[0]), cells(alignment), ...rows.slice(1).map(row)].join('\n') + '\n\n';
    }
    default: return contents();
  }
}

/** The parts of a `Node` that finding a caret again reads. */
export interface TextTree {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<TextTree>;
  parentNode: TextTree | null;
}

/** A caret inside a block, told by its words so that it can be found in the block drawn again. */
export interface CaretSpot {
  /** Which paragraph, item, heading or cell of the block, in document order; -1 for the block itself. */
  line: number;
  /** Characters and line breaks before the caret in it. */
  count: number;
  /** A text edge and the adjoining mark can have the same character count. */
  boundary?: { index: number; name: string; offset: number };
}

const CARET_LINES = /^(?:P|LI|H[1-6]|TD|TH|PRE)$/;

function caretLines(block: TextTree): TextTree[] {
  return Array.from(block.childNodes).flatMap((child) => [...(CARET_LINES.test(child.nodeName) ? [child] : []), ...caretLines(child)]);
}

function textLength(node: TextTree): number {
  if (node.nodeType === 3) return node.nodeValue?.length ?? 0;
  if (node.nodeName === 'BR') return 1;
  return Array.from(node.childNodes).reduce((sum, child) => sum + textLength(child), 0);
}

function lineNodes(line: TextTree): TextTree[] {
  return [line, ...Array.from(line.childNodes).flatMap(lineNodes)];
}

function characterCount(line: TextTree, node: TextTree, offset: number): number {
  let count = node.nodeType === 3 ? offset : Array.from(node.childNodes).slice(0, offset).reduce((sum, child) => sum + textLength(child), 0);
  for (let at = node; at !== line && at.parentNode; at = at.parentNode) {
    for (const sibling of Array.from(at.parentNode.childNodes)) {
      if (sibling === at) break;
      count += textLength(sibling);
    }
  }
  return count;
}

export function caretSpot(block: TextTree, node: TextTree, offset: number): CaretSpot {
  let line = node;
  while (line !== block && line.parentNode && !CARET_LINES.test(line.nodeName)) line = line.parentNode;
  const spot: CaretSpot = { line: caretLines(block).indexOf(line), count: characterCount(line, node, offset) };
  if (node.nodeType !== 3 || offset === 0) {
    spot.boundary = { index: lineNodes(line).indexOf(node), name: node.nodeName, offset };
  }
  return spot;
}

/** The node and offset a spot stands for; its line's end when the line is now shorter. */
export function caretPoint<T extends TextTree>(block: T, spot: CaretSpot): [T, number] {
  // Every node under a `T` is a `T`.
  const line = (caretLines(block)[spot.line] ?? block) as T;
  if (spot.boundary) {
    const { index, name, offset } = spot.boundary;
    const target = lineNodes(line)[index];
    if (target?.nodeName === name && offset <= (target.nodeValue ?? target.childNodes).length &&
      characterCount(line, target, offset) === spot.count) return [target as T, offset];
  }
  let left = spot.count;
  const find = (node: T): [T, number] | null => {
    for (const [index, each] of Array.from(node.childNodes).entries()) {
      const child = each as T;
      if (child.nodeType === 3) {
        if (left <= textLength(child)) return [child, left];
        left -= textLength(child);
      } else if (child.nodeName === 'BR') {
        if (left === 0) return [node, index];
        left -= 1;
      } else {
        const found = find(child);
        if (found) return found;
      }
    }
    return null;
  };
  return find(line) ?? [line, line.childNodes.length];
}

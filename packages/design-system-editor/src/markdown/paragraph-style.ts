/** The title and code blocks are readable in the style control, but not convertible. */
export const paragraphStyles = ['Body', 'Heading 1', 'Heading 2', 'Quote'] as const;
export type ParagraphStyle = (typeof paragraphStyles)[number];
export type CurrentStyle = ParagraphStyle | 'Title' | 'Code' | 'Text style';

export function styleAt(element: Element | null): CurrentStyle {
  if (!element) return 'Text style';
  if (element.closest('pre,code')) return 'Code';
  if (element.closest('li,td,th')) return 'Text style';
  if (element.closest('blockquote')) return 'Quote';
  const heading = element.closest<HTMLElement>('h1,h2,h3,h4,h5,h6');
  if (!heading) return 'Body';
  const depth = Number(heading.dataset.level ?? heading.tagName[1]);
  return depth === 1 ? 'Title' : depth === 2 ? 'Heading 1' : depth === 3 ? 'Heading 2' : 'Text style';
}

export function styleSelection(box: HTMLElement, selection: Range, style: ParagraphStyle): void {
  if (!box.contains(selection.commonAncestorContainer)) return;
  box.focus({ preventScroll: true });
  const current = document.getSelection();
  current?.removeAllRanges();
  current?.addRange(selection);
  const tag = { Body: 'p', 'Heading 1': 'h2', 'Heading 2': 'h3', Quote: 'blockquote' }[style];
  document.execCommand('formatBlock', false, tag);
}

type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** Leave the words visible while keeping the menu attached to its button. */
export function styleMenuOffset(panel: Edges, button: Edges, words: Edges, viewportWidth: number): number {
  const overlap = (start: number, end: number, from: number, to: number) => Math.max(0, Math.min(end, to) - Math.max(start, from));
  const covered = overlap(panel.left, panel.right, words.left, words.right) * overlap(panel.top, panel.bottom, words.top, words.bottom);
  if (2 * covered <= (words.right - words.left) * (words.bottom - words.top)) return 0;

  const width = panel.right - panel.left;
  const beside = [words.right + 8, words.left - 8 - width];
  const fits = beside.filter((left) => left >= 8 && left + width <= viewportWidth - 8 && overlap(left, left + width, button.left, button.right) >= 12);
  const offsets = fits.map((left) => left - panel.left);
  return offsets.sort((a, b) => Math.abs(a) - Math.abs(b))[0] ?? 0;
}

const prefixes = new Map([
  ['# ', 'h1'], ['## ', 'h2'], ['### ', 'h3'], ['> ', 'blockquote'],
  ['- ', 'insertUnorderedList'], ['* ', 'insertUnorderedList'], ['1. ', 'insertOrderedList'],
]);

export function blockShortcut(lead: string): string | null {
  return prefixes.get(lead.replaceAll('\u00a0', ' ')) ?? null;
}

/** A touch iPad or iPhone deletes a selection forwards: its keyboard takes `delete` for a typed Backspace. */
export function deleteCommand(device: { platform: string; maxTouchPoints: number }): 'delete' | 'forwardDelete' {
  const appleTouch = device.maxTouchPoints > 1 && ['iPad', 'iPhone', 'Mac'].some((family) => device.platform.includes(family));
  return appleTouch ? 'forwardDelete' : 'delete';
}

/** WebKit cannot restyle a line from inside the input event of the space that ends its marker. */
export function formatsAfterInput(device: { vendor: string }): boolean {
  return device.vendor.startsWith('Apple');
}

/** One step put off until the current event is over, or until `flush`. */
export class LaterStep {
  private waiting: { step: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  get pending(): boolean {
    return this.waiting !== null;
  }

  set(step: () => void): void {
    this.cancel();
    this.waiting = { step, timer: setTimeout(() => this.flush()) };
  }

  flush(): void {
    const step = this.waiting?.step;
    this.cancel();
    step?.();
  }

  cancel(): void {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
  }
}

/** The browser stores removing the marker and formatting the paragraph as two edits.
 * Remember their boundary on the affected block, so keyboard history skips only that state. */
export class BlockShortcuts {
  busy = false;
  private edits: { block: Element; marker: string; plain: string; formatted: string }[] = [];

  readonly later = new LaterStep();

  /** `publish` is called only when the line is restyled after this call has returned. */
  format(box: HTMLElement, input: InputEvent, publish: () => void): void {
    this.later.cancel();
    if (input.inputType !== 'insertText' || !/^[ \u00a0]$/.test(input.data ?? '')) return;
    if (!formatsAfterInput(navigator)) this.restyle(box);
    else this.later.set(() => { if (this.restyle(box)) publish(); });
  }

  private restyle(box: HTMLElement): boolean {
    const selection = box.ownerDocument.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const caret = selection.getRangeAt(0);
    const element = caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement;
    if (!element || !box.contains(element) || element.closest('li,ol,ul,pre,code,a,table,blockquote,h1,h2,h3,h4,h5,h6')) return false;
    const line = element.closest('p,div');
    if (!line || !box.contains(line)) return false;
    const lead = caret.cloneRange();
    lead.setStart(line, 0);
    const command = blockShortcut(lead.toString());
    if (!command || lead.cloneContents().querySelector('br,img,input,[contenteditable=false]')) return false;
    // The whole box is compared: making a list or a heading can replace the element the line was in.
    const marker = box.innerHTML;
    this.busy = true;
    try {
      selection.removeAllRanges();
      selection.addRange(lead);
      if (!document.execCommand(deleteCommand(navigator))) return false;
      const plain = box.innerHTML;
      const ok = command.startsWith('insert') ? document.execCommand(command) : document.execCommand('formatBlock', false, command);
      if (!ok) {
        document.execCommand('undo');
        return false;
      }
      this.edits = this.edits.filter((edit) => edit.block.isConnected).slice(-15);
      this.edits.push({ block: box, marker, plain, formatted: box.innerHTML });
      return true;
    } finally {
      this.busy = false;
    }
  }

  /** True if we suppressed input events and the caller needs to publish the final state. */
  step(redo: boolean): boolean {
    const command = redo ? 'redo' : 'undo';
    const edit = this.edits.findLast(({ block, marker, formatted }) => block.isConnected && block.innerHTML === (redo ? marker : formatted));
    if (!edit) {
      document.execCommand(command);
      return false;
    }
    this.busy = true;
    try {
      if (!document.execCommand(command)) return false;
      if (edit.block.isConnected && edit.block.innerHTML === edit.plain) document.execCommand(command);
      return true;
    } finally {
      this.busy = false;
    }
  }
}

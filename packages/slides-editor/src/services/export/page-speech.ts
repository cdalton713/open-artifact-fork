/** A part of what a step shows, as it is read out. */
export interface SpokenPart {
  text?: string;
  /** Said in place of what is in it. */
  name?: string;
  /** The cells of a table row. */
  cells?: SpokenPart[];
  parts?: SpokenPart[];
  /** Runs on in its line; anything else is a word of its own. */
  inline?: boolean;
}

/** The words of a part: a row is read cell by cell, an empty cell as `empty`. */
export function spokenWords(part: SpokenPart, empty: string): string {
  if (part.name) return ` ${part.name} `;
  if (part.cells) return ` ${part.cells.map(cell => spokenWords(cell, empty).trim() || empty).join(', ')}. `;
  const inside = (part.text ?? '') + (part.parts ?? []).map(inner => spokenWords(inner, empty)).join('');
  return part.inline || part.text !== undefined ? inside : ` ${inside} `;
}

/**
 * Tells a screen reader the page reached and what each step shows, once the
 * steps come to rest. This function travels inside a saved web page. All
 * dependencies are arguments.
 */
export function createPageSpeech(words: typeof spokenWords, empty: string) {
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.className = 'open-artifacts-announcement';
  document.body.append(status);
  let page: string | null = null;
  let shown = '';
  let timer = 0;

  function partOf(node: Node, coming: readonly Element[]): SpokenPart {
    if (!(node instanceof Element)) return { text: node.nodeType === Node.TEXT_NODE ? node.nodeValue ?? '' : '' };
    const waits = node.hasAttribute('data-step-hidden') && !coming.includes(node);
    if (waits || node.matches('style,script,video,button,svg:not([aria-label]),[aria-hidden=true],[inert]')) return { text: '' };
    const name = node.getAttribute('alt') || node.getAttribute('aria-label') || '';
    if (name && !node.querySelector('td,th')) return { name };
    if (node instanceof HTMLTableRowElement) return { cells: Array.from(node.cells, cell => partOf(cell, coming)) };
    const parts = Array.from(node.childNodes, inner => partOf(inner, coming));
    return { parts: name ? [{ name }, ...parts] : parts, inline: getComputedStyle(node).display === 'inline' };
  }

  function speak(fallback: string, more: boolean) {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const text = page ?? (shown.replace(/\s+/g, ' ').trim() || fallback);
      page = null;
      shown = '';
      // The same words twice in a row are a change only when the region was empty in between.
      status.textContent = '';
      setTimeout(() => { status.textContent = text; }, 50);
    }, more ? 700 : 500);
  }

  return {
    /** What a step is about to bring in, in words. Read before it plays: a number counting up has its final value then. */
    read(coming: readonly Element[]) {
      return coming
        .filter(element => !coming.some(other => other !== element && other.contains(element)) && !element.parentElement?.closest('[data-step-hidden]'))
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
        .map(element => words(partOf(element, coming), empty)).join(' ');
    },
    /** A page is reached, or is back at its start. `more`: a step follows by itself. */
    page(name: string, more: boolean) {
      page = name;
      shown = '';
      speak('', more);
    },
    /** A step played; `text` is null for one taken back. */
    step(text: string | null, fallback: string, more: boolean) {
      shown = text === null ? '' : `${shown} ${text}`;
      speak(fallback, more);
    },
    /** The focus moved to the page, which reads its name already. */
    quiet() {
      clearTimeout(timer);
      page = null;
      shown = '';
    },
  };
}

/**
 * Plain code on the clipboard: text a page or an editor copied as one box of code, with no colours that say which
 * language it is. Markdown is copied like that too, out of a box in a chat or an editor with a file open.
 */

const FIXED_WIDTH = /\b(?:mono(?:space)?|courier|consolas|menlo|monaco)\b/i;
const KEEPS_SPACES = /white-space\s*:\s*pre(?:[^\w-]|$)/i;
/** Classes of a highlighter, an editor or a snippet, which know the text for code. */
const KNOWN_CODE = /hljs|shiki|prism|highlight|lang(?:uage)?-|token|snippet|codemirror|monaco|cm-|ace_|mtk\d|c-mrkdwn|p-rich_text/i;

const letters = (text: string): string => text.replace(/[\s\p{Cf}]+/gu, '');

/** The only box `around` holds, words beside it aside. */
function onlyBox(around: Element): Element | null {
  const held = [...around.childNodes].filter(node => node.nodeType === Node.ELEMENT_NODE || (node.nodeType === Node.TEXT_NODE && node.textContent!.trim()));
  const [box] = held;
  return held.length === 1 && box instanceof Element && /^(?:div|pre)$/i.test(box.tagName) ? box : null;
}

/** Every line in a box of its own, or broken off, and nothing else said of any of them. */
function isPlainLines(box: Element, text: string): boolean {
  if ([...box.querySelectorAll('*')].some(part => !/^(?:div|span|br)$/i.test(part.tagName) || part.hasAttribute('class'))) return false;
  if ([...box.children].filter(part => /^(?:div|br)$/i.test(part.tagName)).length > 1) return true;
  return !!letters(text) && letters(box.textContent) === letters(text);
}

function textOf(box: Element): string {
  for (const lineBreak of box.querySelectorAll('br')) lineBreak.replaceWith('\n');
  if (![...box.children].some(part => part.tagName === 'DIV')) return box.textContent;
  return [...box.childNodes].map(node => (node.nodeType === Node.TEXT_NODE || node.nodeName === 'DIV' ? node.textContent!.replace(/\n$/, '') : '')).join('\n');
}

/** The text of `html` when it is a box of plain code and nothing else, else null; `text` is what was copied with it. */
export function plainCodeOf(html: string, text: string): string | null {
  if (html.includes('data-pm-slice') || !(/<pre\b/i.test(html) || (FIXED_WIDTH.test(html) && KEEPS_SPACES.test(html)))) return null;
  let box: Element = new DOMParser().parseFromString(html, 'text/html').body;
  let style = '';
  let classes = '';
  for (let next = onlyBox(box); next && box.tagName !== 'PRE'; next = onlyBox(box)) {
    box = next;
    style += `;${box.getAttribute('style') ?? ''}`;
    classes += ` ${box.className}`;
  }
  if (box.tagName === 'BODY' || KNOWN_CODE.test(classes)) return null;
  const plain =
    box.tagName === 'PRE'
      ? !box.querySelector(':not(br)') && !box.matches('[lang], [data-lang]')
      : !classes.trim() && FIXED_WIDTH.test(style) && KEEPS_SPACES.test(style) && isPlainLines(box, text);
  if (!plain) return null;
  return text.trim() ? text : textOf(box);
}

const LOOKS =
  'h1, h2, h3, h4, h5, h6, ul, ol, li, dl, table, blockquote, hr, img, picture, svg, video, iframe, a[href], b, strong, i, em, u, s, strike, del, mark, sub, sup, code, pre, input, button';

/** Whether `html` says nothing its words don't: no headings, lists, links or other looks. */
export function saysWordsOnly(html: string): boolean {
  return !html.includes('data-pm-slice') && !new DOMParser().parseFromString(html, 'text/html').querySelector(`:is(${LOOKS})`);
}

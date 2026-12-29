import { boardFingerprint } from './board-fingerprint.ts';
import { isHtmlAtCharLimit, type BoardElement, type HtmlElement } from './schema.ts';

function signature(html: string): string {
  return boardFingerprint(Array.from(html).filter(c => c >= '!' && c <= '~').join(''));
}

function matches(marker: string, html: string): boolean {
  if (signature(html) === marker) return true;
  const composed = html.normalize('NFC');
  return composed !== html && signature(composed) === marker;
}

export function stillPasted(item: HtmlElement): boolean {
  return item.pasted !== undefined && (isHtmlAtCharLimit(item) || matches(item.pasted, item.html));
}

export function markPastedPage(item: HtmlElement, board: readonly BoardElement[]): HtmlElement {
  const { pasted, ...body } = item;
  const known = board.some(candidate => candidate.type === 'html' && candidate.html === body.html && candidate.state === body.state && !stillPasted(candidate));
  if (known) return body;
  const html = body.html.normalize('NFC');
  return { ...body, html, pasted: signature(html) };
}

export function recoverPageMarker(item: BoardElement, history: readonly (BoardElement | undefined)[]): BoardElement {
  if (item.type !== 'html' || stillPasted(item)) return item;
  for (const prior of history) {
    if (prior?.type !== 'html' || prior.pasted === undefined) continue;
    // A truncated document can only be identified by its exact saved prefix.
    if (matches(prior.pasted, item.html) || (prior.html === item.html && isHtmlAtCharLimit(prior))) {
      return { ...item, pasted: prior.pasted };
    }
  }
  return item;
}

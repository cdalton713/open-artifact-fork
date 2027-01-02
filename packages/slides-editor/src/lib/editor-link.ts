/**
 * Finding the link a selection in edited text sits in, so that linking it
 * again changes that link instead of nesting a new one inside.
 */

/** The parts of a DOM node these functions walk. */
export interface LinkNode {
  readonly nodeName: string;
  readonly parentNode: LinkNode | null;
}

/** The outermost `<a>` holding `node` below `root`, or null (also when `node` is not inside `root`). */
export function outermostLink<T extends LinkNode>(node: T, root: T): T | null {
  let found: LinkNode | null = null;
  for (let at: LinkNode | null = node; at; at = at.parentNode) {
    if (at === root) return found as T | null;
    if (at.nodeName === 'A') found = at;
  }
  return null;
}

/** The link holding both ends of a selection below `root`, or null when they are not in the same one. */
export function linkAround<T extends LinkNode>(start: T, end: T, root: T): T | null {
  const link = outermostLink(start, root);
  return link && link === outermostLink(end, root) ? link : null;
}

/**
 * True when linking has to be redone (unlink, then link again): the selection
 * read back is not in one link carrying exactly `href`.
 */
export function linkMissed(readBack: string | null, href: string): boolean {
  return readBack !== href;
}

/** All of the link `anchor` is a part of: the browser cuts one in two where a line break or a change of look comes in it. */
export function linkRange(anchor: HTMLAnchorElement, root: HTMLElement): Range {
  const paragraph = 'p,li,h1,h2,h3';
  const oneLink = (left: Element | undefined, right: Element | undefined): boolean => {
    if (!left || !right || left.getAttribute('href') !== right.getAttribute('href')) return false;
    const between = root.ownerDocument.createRange();
    between.setStartAfter(left);
    between.setEndBefore(right);
    const line = right.closest(paragraph);
    return !between.toString() && (left.closest(paragraph) === line || line?.hasAttribute('data-open-artifacts-line-joined') === true);
  };
  const links = [...root.querySelectorAll('a')];
  let first = links.indexOf(anchor);
  let last = first;
  while (oneLink(links[first - 1], links[first])) first--;
  while (oneLink(links[last], links[last + 1])) last++;
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(links[first]!);
  range.setEnd(links[last]!, links[last]!.childNodes.length);
  return range;
}

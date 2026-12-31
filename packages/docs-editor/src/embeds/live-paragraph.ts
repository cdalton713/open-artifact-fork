/**
 * The paragraphs that hold one link to an artifact and nothing else: where the artifact can show in the page. Whether it
 * does, and how big, is in the link's address, so these edits change only that. Pure.
 */
import { type ArtifactLink, artifactLink, type LiveSize, sameButForSize, withLive } from '@openartifactsai/docs-core';
import { closeHistory } from 'prosemirror-history';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';
import { isSuggestionMark } from '../editor/schema.ts';

export interface LinkParagraph {
  pos: number;
  node: PMNode;
  /** Where the link ends; it starts with the paragraph. */
  to: number;
  mark: Mark;
  href: string;
  link: ArtifactLink;
  /** For one shown in the page: its address and which of the same address it is, whatever its size. */
  key: string | null;
}

const linkOn = (node: PMNode): Mark | undefined => (node.isText ? node.marks.find(mark => mark.type.name === 'link') : undefined);
const isStruck = (mark: Mark): boolean => mark.type.name === 'suggestDel';
const isSuggested = (node: PMNode): boolean => node.marks.some(mark => isSuggestionMark(mark) && !isStruck(mark));

export function linkParagraphs(doc: PMNode, origin: string | undefined): LinkParagraph[] {
  const found: LinkParagraph[] = [];
  const turns = new Map<string, number>();
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph' || node.attrs.heading || !node.firstChild) return;
    if (node.attrs.suggestId && node.attrs.suggestOp !== 'del') return;
    const mark = linkOn(node.firstChild);
    const link = mark && artifactLink(mark.attrs.href, origin);
    if (!link) return;
    const href = String(mark.attrs.href);
    const held = [...node.children];
    while (!linkOn(held.at(-1)!) && held.at(-1)!.isText && !held.at(-1)!.text!.trim()) held.pop();
    if (!held.every(child => sameButForSize(String(linkOn(child)?.attrs.href ?? ''), href) && !isSuggested(child))) return;
    let key: string | null = null;
    if (link.live) {
      const address = withLive(href, [0, 0]);
      const turn = turns.get(address) ?? 0;
      turns.set(address, turn + 1);
      key = `${turn} ${address}`;
    }
    found.push({ pos, node, to: held.reduce((end, child) => end + child.nodeSize, pos + 1), mark, href, link, key });
  });
  return found;
}

function readdress(state: EditorState, line: LinkParagraph, href: string): Transaction {
  return closeHistory(state.tr).addMark(line.pos + 1, line.to, line.mark.type.create({ ...line.mark.attrs, href }));
}

/** Where two texts differ: how much they share at the start and, after it, at the end. */
function shared(a: string, b: string): [start: number, end: number] {
  const least = Math.min(a.length, b.length);
  let start = 0;
  while (start < least && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < least - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return [start, end];
}

function toggle(state: EditorState, line: LinkParagraph, live: LiveSize | null, addressOnly: boolean): Transaction {
  const href = withLive(line.href, live);
  const first = line.node.firstChild!;
  const written = first.text!;
  const alone = first.nodeSize === line.to - line.pos - 1 && !first.marks.some(isSuggestionMark);
  const tr = readdress(state, line, href);
  if (addressOnly || !alone || !sameButForSize(written, line.href)) return tr;
  const [start, end] = shared(written, href);
  const [from, to] = [line.pos + 1 + start, line.to - end];
  const put = href.slice(start, href.length - end);
  const words = put && state.schema.text(put, tr.doc.nodeAt(line.pos + 1)!.marks);
  return words ? tr.replaceWith(from, to, words) : tr.delete(from, to);
}

/** Shows the artifact in the page. An address written out as its own words changes with it, unless `addressOnly`. */
export const showInPage = (state: EditorState, line: LinkParagraph, { addressOnly = false } = {}): Transaction => toggle(state, line, [0, 0], addressOnly);
export const showAsLink = (state: EditorState, line: LinkParagraph, { addressOnly = false } = {}): Transaction => toggle(state, line, null, addressOnly);

/** Gives the artifact another size in the page, undone by itself; null when it has that size. */
export function sizeInPage(state: EditorState, line: LinkParagraph, [width, height]: LiveSize): Transaction | null {
  const [was, tall] = line.link.live ?? [];
  return was === width && tall === height ? null : readdress(state, line, withLive(line.href, [width, height]));
}

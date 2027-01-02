/**
 * The PDF's invisible text layer and links on one page, from words and link
 * boxes measured on the rendered document (document-measure.ts) and grouped
 * into lines (text-layer.ts). Pure: placing lines and links on a page is
 * tested without a browser.
 *
 * Coordinates come in document px (from the document's top left) and leave
 * in PDF points from the page's top left.
 */

import type { PageSlice } from './pagination.ts';
import type { ListNumbering } from './list-marker.ts';
import { isWebLink, type LinkArea, type TextLine, type TextTags } from './text-layer.ts';

/** A text run as the PDF writer takes it (points). */
export interface PdfRun extends TextTags {
  text: string;
  x: number;
  baseline: number;
  size: number;
  width: number;
}

/** A link as the PDF writer takes it (points). */
export interface PdfLinkBox {
  id?: number;
  title?: string;
  uri: string;
  /** The page it goes to (0 is the first), in place of `uri`. */
  page?: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfBlockRole = 'P' | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'L' | 'Figure' | 'Artifact';

/** A piece of a tagged document: what a paragraph, heading, list or picture is. */
export interface TaggedBlock {
  id: number;
  role: PdfBlockRole;
  /** The block (and list item) a picture or a nested list sits in. */
  parent?: { block: number; item?: number };
  /** How a list marks its items. */
  numbering?: ListNumbering;
  link?: number;
  /** A picture's alternate text. */
  alt?: string;
  /** A picture's box, document px. */
  box?: { x: number; y: number; w: number; h: number };
  /** A picture among the text of a table cell. */
  inline?: true;
}

/** A block as the PDF writer takes it (a picture's box in points). */
export interface PdfPageBlock extends Omit<TaggedBlock, 'box'> {
  box?: { x: number; y: number; width: number; height: number };
}

/**
 * The blocks one page draws: those its runs belong to, the pictures showing on it, and the
 * blocks those sit in, in document order. A picture less than half a point inside the page is
 * left out, or kept where it is when the page is all there is of the document (`whole`).
 */
export function pageBlocks(blocks: readonly TaggedBlock[], runs: readonly PdfRun[], slice: PageSlice, width: number, ptPerPx: number, whole = false): PdfPageBlock[] {
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const used = new Map<number, PdfPageBlock>();
  const use = (id: number | undefined): void => {
    const block = id === undefined ? undefined : byId.get(id);
    if (!block || used.has(block.id) || block.box) return;
    const { box: _box, ...rest } = block;
    used.set(block.id, rest);
    use(block.parent?.block);
  };
  for (const run of runs) use(run.block);
  for (const block of blocks) {
    if (!block.box) continue;
    const { x, y, w, h } = block.box;
    let left = Math.max(0, x);
    let top = Math.max(y, slice.top);
    let right = Math.min(width, x + w);
    let bottom = Math.min(y + h, slice.bottom);
    if ((right - left) * ptPerPx < 0.5 || (bottom - top) * ptPerPx < 0.5) {
      if (!whole) continue;
      [left, top, right, bottom] = [x, y, x + w, y + h];
    }
    use(block.parent?.block);
    used.set(block.id, { ...block, box: { x: left * ptPerPx, y: (top - slice.top + slice.offset) * ptPerPx, width: (right - left) * ptPerPx, height: (bottom - top) * ptPerPx } });
  }
  return [...used.values()].sort((a, b) => a.id - b.id);
}

/** Lines whose middle lies on the page, moved to the page and converted to points. Lines past `width` are left out. */
export function pageRuns(lines: readonly TextLine[], slice: PageSlice, width: number, ptPerPx: number): PdfRun[] {
  const out: PdfRun[] = [];
  for (const line of lines) {
    const middle = (line.top + line.bottom) / 2;
    if (middle < slice.top || middle >= slice.bottom) continue;
    if (line.x + (line.turn ? 0 : line.width) < 0 || line.x > width || !line.text.replace(/[^\S\u00a0]+/g, '')) continue;
    out.push({
      text: line.text,
      x: line.x * ptPerPx,
      baseline: (line.baseline - slice.top + slice.offset) * ptPerPx,
      size: line.size * ptPerPx,
      width: Math.max(0, line.width) * ptPerPx,
      ...(line.block === undefined ? {} : { block: line.block }),
      ...(line.item === undefined ? {} : { item: line.item }),
      ...(line.link === undefined ? {} : { link: line.link }),
      ...(line.turn === undefined ? {} : { turn: line.turn }),
      ...(line.after === undefined ? {} : { after: line.after }),
      ...(line.label ? { label: line.label } : {}),
      ...(line.describes ? { describes: line.describes } : {}),
    });
  }
  return out;
}

/** Web links (http, https, mailto) and links to a page of the PDF, clipped to the page and converted to points. */
export function pageLinks(areas: readonly LinkArea[], slice: PageSlice, width: number, ptPerPx: number): PdfLinkBox[] {
  const out: PdfLinkBox[] = [];
  for (const area of areas) {
    if (area.page === undefined && !isWebLink(area.href)) continue;
    const top = Math.max(area.y, slice.top);
    const bottom = Math.min(area.y + area.h, slice.bottom);
    const left = Math.max(0, area.x);
    const right = Math.min(width, area.x + area.w);
    if (bottom - top < 1 || right - left < 1) continue;
    out.push({ ...(area.id === undefined ? {} : { id: area.id }), ...(area.title ? { title: area.title } : {}), uri: area.href, ...(area.page === undefined ? {} : { page: area.page }), x: left * ptPerPx, y: (top - slice.top + slice.offset) * ptPerPx, width: (right - left) * ptPerPx, height: (bottom - top) * ptPerPx });
  }
  return out;
}

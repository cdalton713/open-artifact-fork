/** The pages of a PDF: their size, the words over a thumbnail of a slide, and links from slide to slide. */

import type { PdfLink, PdfPage, PdfTextRun } from '@openartifactsai/wasm-export';

export interface PageSize {
  width: number;
  height: number;
}

/** Paper a deck may be the size of: its sides on the canvas, px, and in print, pt. */
const PAPERS = [
  { canvas: [1080, 1527], print: [595.28, 841.89] },
  { canvas: [1080, 1398], print: [612, 792] },
] as const;
const PAPER_SLACK = 2;
const PT_PER_PX = 0.5;

/** The page of a slide, pt: the sheet of paper it is the size of, or two pixels to a point. */
export function pageSize(width: number, height: number): PageSize {
  const paper = PAPERS.find(({ canvas: [short, long] }) => Math.min(width, height) === short && Math.abs(Math.max(width, height) - long) <= PAPER_SLACK);
  if (!paper) return { width: width * PT_PER_PX, height: height * PT_PER_PX };
  const [short, long] = paper.print;
  return width < height ? { width: short, height: long } : { width: long, height: short };
}

/** Where a slide's page is drawn on another page, pt. */
export interface Thumbnail {
  x: number;
  y: number;
  scale: number;
  /** The block its words go into: the page before has read them out already. */
  block: number;
}

/** The words and links of a slide's page where its thumbnail shows them. */
export function onThumbnail({ width, text = [], links = [] }: Pick<PdfPage, 'width' | 'text' | 'links'>, { x, y, scale, block }: Thumbnail): { text: PdfTextRun[]; links: PdfLink[] } {
  return {
    text: text.map((run) => {
      const left = run.turn ? run.x : Math.max(0, run.x);
      const length = run.turn ? run.width : Math.min(width, run.x + run.width) - left;
      const { item: _item, after: _after, label: _label, ...said } = run;
      return { ...said, block, x: x + left * scale, baseline: y + run.baseline * scale, size: run.size * scale, width: Math.max(0, length) * scale };
    }),
    links: links.map((link) => ({ ...link, x: x + link.x * scale, y: y + link.y * scale, width: link.width * scale, height: link.height * scale })),
  };
}

/** The slide a link of an object goes to, among those in the file. */
export function linkedPage(link: string, from: number, ids: readonly string[]): number | undefined {
  const last = ids.length - 1;
  const steps: Record<string, number> = { next: from + 1, previous: from - 1, first: 0, last };
  const to = Object.hasOwn(steps, link) ? steps[link]! : ids.indexOf(link.replace(/^#/, ''));
  return to >= 0 && to <= last ? to : undefined;
}

const JUMP_TITLE = 200;

/** What a link to another slide says about itself. */
export function jumpTitle(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, JUMP_TITLE).replace(/[\ud800-\udbff]$/, '').trimEnd();
}

/** Turns the slides that links go to into the pages those start on; a link to a slide the file has no page for goes. */
export function settleLinks(pages: readonly PdfPage[], firstPages: readonly number[]): PdfPage[] {
  return pages.map((page) => {
    if (!page.links) return page;
    const links = page.links.flatMap((link) => {
      if (link.page === undefined) return [link];
      const first = firstPages[link.page];
      return first === undefined ? [] : [{ ...link, page: first }];
    });
    return { ...page, links };
  });
}

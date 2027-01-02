/** Where a slide lands when the print dialog is set to a real sheet of paper instead of a page of the slide's own size. */

interface Paper {
  width: number;
  height: number;
  /** The part of the sheet that takes ink. */
  ink: { width: number; height: number };
}

const WIDE: Paper = { width: 2024, height: 1564, ink: { width: 1920, height: 1460 } };
const STANDARD: Paper = { width: 1518, height: 1173, ink: { width: 1440, height: 1080 } };
const PORTRAIT: Paper = { width: 867, height: 1122, ink: { width: 816, height: 1056 } };

/** Sheets differ by a few pixels between browsers. */
const SLACK = 10;

/** The sheet a deck of this shape prints on, in CSS pixels. */
export function paperFor(width: number, height: number): Paper {
  if (width <= height) return PORTRAIT;
  return width <= 1440 ? STANDARD : WIDE;
}

/** Styles that center a slide on that sheet, as large as its ink area lets it be. `page`: selects a slide's own page. */
export function paperStyles(width: number, height: number, page: string): string {
  const paper = paperFor(width, height);
  const scale = Math.min(paper.ink.width / width, paper.ink.height / height);
  const sheet = `(min-width:${paper.width - SLACK}px) and (max-width:${paper.width + SLACK}px) and (min-height:${paper.height - SLACK}px)`;
  return `@media print and ${sheet}{`
    + `${page}{display:flex!important;align-items:center;justify-content:center;width:${paper.width}px!important;height:${paper.height}px!important;background:#fff}`
    + `${page}>*{flex:none;scale:${scale}}}`;
}

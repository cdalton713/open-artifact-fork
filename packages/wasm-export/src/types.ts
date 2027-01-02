/**
 * What the export packer takes and the messages between the page and its
 * Worker.
 */

/** Bytes as the editors have them: in memory, as text (written as UTF-8), or a Blob (read in the Worker). */
export type ExportBytes = Uint8Array | string | Blob;

/** One file in a zip. */
export interface ZipEntry {
  name: string;
  data: ExportBytes;
  /** Store the entry as it is (already compressed data). By default entries are deflated unless their name says they are compressed (PNG, JPEG, fonts…). */
  store?: boolean;
}

/** Options of a zip. */
export interface ZipOptions {
  /** Modification time of every entry (default: now). */
  date?: Date;
  /** Deflate level, 1–10 (default 6). */
  level?: number;
  /** Re-compress `.png` entries losslessly before storing them (default: no). */
  optimizePng?: boolean;
}

/** A run of invisible text: one line of words as rendered. */
export interface PdfTextRun {
  text: string;
  /** Left edge (of turned text, where its baseline starts), pt from the page's left. */
  x: number;
  /** Baseline, pt from the page's top. */
  baseline: number;
  /** Font size in pt. */
  size: number;
  /** Rendered length along the reading direction, pt (the run is stretched to it). */
  width: number;
  /** Text that reads up or down the page. */
  turn?: 'up' | 'down';
  /** On a tagged page: the block, list item and link the run belongs to. */
  block?: number;
  item?: number;
  link?: number;
  /** The figure or nested list the run follows inside its block. */
  after?: number;
  /** The run is the marker of its list item ("1. "). */
  label?: true;
}

/**
 * A clickable area that opens a web address (http, https or mailto; others
 * are left out), or goes to a page of the document.
 */
export interface PdfLink {
  uri: string;
  /** The page to go to (0 is the first), in place of `uri`; the link is left out when there is none. */
  page?: number;
  /** On a tagged page: which link of the document this is an area of, and what it says. */
  id?: number;
  title?: string;
  /** Top-left corner and size, in pt from the page's top left. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How a list marks its items, as PDF names it. */
export type ListNumbering = 'None' | 'Disc' | 'Circle' | 'Square' | 'Decimal' | 'UpperRoman' | 'LowerRoman' | 'UpperAlpha' | 'LowerAlpha';

/** A heading, paragraph, list or figure of a tagged document, as one page shows it. */
export interface PdfBlock {
  /** Numbered through the document, in reading order. */
  id: number;
  role: 'P' | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'L' | 'Figure' | 'Artifact';
  /** The block and list item a figure or a nested list sits in. */
  parent?: { block: number; item?: number };
  numbering?: ListNumbering;
  link?: number;
  /** A figure's alternate text. */
  alt?: string;
  /** A figure's box, pt from the page's top left. */
  box?: { x: number; y: number; width: number; height: number };
  /** A figure among the text of a table cell. */
  inline?: true;
}

/** One page: a JPEG filling the page, the page size in points, and what lies over it. */
export interface PdfPage {
  jpeg: Uint8Array | Blob;
  /** Pixel size of the JPEG. */
  pixelWidth: number;
  pixelHeight: number;
  /** Page size in points (1/72 inch). */
  width: number;
  height: number;
  /** Invisible, selectable text. */
  text?: readonly PdfTextRun[];
  links?: readonly PdfLink[];
  /** The blocks the page shows: given (even empty), the page is tagged. */
  blocks?: readonly PdfBlock[];
  /** Title of the page's entry in the document outline. */
  bookmark?: string;
}

/** Options of a PDF. */
export interface PdfOptions {
  title?: string;
  /** Creation time (default: now). */
  date?: Date;
  /** The language of the text, a BCP 47 tag. */
  lang?: string;
}

/** Options of a PNG re-compression. */
export interface PngOptions {
  /** Deflate level, 1–10 (default 9). */
  level?: number;
}

/** Reports how much of a job is done (entries or pages). */
export type Progress = (done: number, total: number) => void;

/** A job as it travels to the Worker. */
export type Job =
  | { kind: 'zip'; entries: readonly ZipEntry[]; time: number; date: number; level: number; optimizePng: boolean }
  | { kind: 'pdf'; pages: readonly PdfPage[]; title: string | undefined; date: number; lang?: string }
  | { kind: 'png'; data: Uint8Array | Blob; level: number };

/** Page → Worker. */
export interface JobMessage {
  id: number;
  job: Job;
}

/** Worker → page. */
export type WorkerMessage =
  | { id: number; type: 'progress'; done: number; total: number }
  | { id: number; type: 'done'; bytes: Uint8Array }
  | { id: number; type: 'failed'; message: string; fatal: boolean };

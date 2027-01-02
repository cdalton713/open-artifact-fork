/**
 * PDF export: one page per slide, drawn as a JPEG with an invisible text
 * layer (so the words can be found, selected and copied), the document it
 * makes for a screen reader (headings, lists, described pictures), the
 * slide's links as link annotations and one outline bookmark per slide.
 * Speaker notes, when asked for, follow each slide on pages of their own.
 */

import { uiText } from '../../i18n/locale.ts';
import { SLIDE_HEIGHT, SLIDE_WIDTH, displayedNotes, slideTitle } from '@openartifactsai/slides-core';
import { buildPdf, type PdfBlock, type PdfPage, type PdfTextRun } from '@openartifactsai/wasm-export';
import { mountSlide, slidePicture } from '../capture.ts';
import { canvasBlob, pageBlocks, pageLinks, pageRuns } from '@openartifactsai/export-kit';
import { localSlide } from '../location.ts';
import { BROWSER_LIMIT } from './files.ts';
import { OverLimit, projectedBytes, type QualityStep } from './budget.ts';
import { breathe, noteStills, type ExportJob, type ExportSlide } from './job.ts';
import type { PdfQuality } from '../exports.ts';
import { deckLanguage } from './deck-language.ts';
import { wrapLines } from './notes.ts';
import { layOutNotes } from './notes-pages.ts';
import { onThumbnail, pageSize, settleLinks } from './pdf-page.ts';
import { readSlide, type SlideReading } from './slide-reading.ts';

/** Pixels per slide px and JPEG quality of each setting. */
export const PDF_QUALITY: Record<PdfQuality, { scale: number; jpeg: number }> = {
  good: { scale: 1, jpeg: 0.8 },
  better: { scale: 1.5, jpeg: 0.85 },
  best: { scale: 2, jpeg: 0.9 },
};

/** The qualities, sharpest first: the steps a PDF too large for a download steps down. */
export const PDF_STEPS: readonly PdfQuality[] = ['best', 'better', 'good'];
/** {@link PDF_STEPS} as a ladder of scales. */
export const PDF_LADDER: readonly QualityStep[] = PDF_STEPS.map((quality) => PDF_QUALITY[quality]);

/** Most pages in one file. */
const MAX_PAGES = 2000;
/** Most picture bytes in one file (leaves room under the download limit). */
const MAX_BYTES = Math.floor(BROWSER_LIMIT * 0.9);

/* Notes page layout, in slide px. */
const MARGIN = 96;
const THUMB_W = 640;
const GUTTER = 64;
const NOTE_SIZE = 30;
const NOTE_LINE = 48;
const HEAD_SIZE = 36;
const NOTES_FONT = '"Helvetica Neue", Helvetica, Arial, "Noto Sans", sans-serif';
/** Most notes pages per slide. */
const MAX_NOTE_PAGES = 25;
const pageBottom = (): number => SLIDE_HEIGHT - MARGIN;

/** Options of a PDF export. */
export interface PdfOptions {
  quality: PdfQuality;
  notes: boolean;
  /** A lower quality is left to try: reaching the byte limit stops with {@link OverLimit} instead of leaving slides out. */
  canStepDown?: boolean;
  /** The quality is lower than the one asked for, to fit the limit: said in the notes. */
  steppedDown?: boolean;
}

/** A canvas as a JPEG. */
async function jpegOf(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  const blob = await canvasBlob(canvas, 'image/jpeg', quality);
  if (!blob) throw new Error(uiText('The browser would not draw the notes page.'));
  return blob;
}

/** The size of a page's picture, bytes. */
const pictureBytes = (page: PdfPage): number => (page.jpeg instanceof Blob ? page.jpeg.size : page.jpeg.length);

/** A slide on its page of the PDF: what the notes that follow it show again. */
interface DrawnSlide {
  entry: ExportSlide;
  picture: Blob;
  page: PdfPage;
}

/** Draws the notes pages of a slide; their blocks are numbered from `firstBlock`. */
async function notesPages({ entry, picture: thumb, page: slidePage }: DrawnSlide, firstBlock: number, scale: number, jpeg: number, job: ExportJob): Promise<PdfPage[]> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(SLIDE_WIDTH * scale);
  canvas.height = Math.round(SLIDE_HEIGHT * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  const font = (size: number, weight = 400): string => `${weight} ${size}px ${NOTES_FONT}`;
  ctx.font = font(NOTE_SIZE);
  const width = SLIDE_WIDTH - 2 * MARGIN;
  const thumbHeight = THUMB_W * SLIDE_HEIGHT / SLIDE_WIDTH;
  const firstTop = MARGIN + thumbHeight + 56;
  const firstLines = Math.max(1, Math.floor((pageBottom() - firstTop) / NOTE_LINE));
  const perPage = Math.max(1, Math.floor((pageBottom() - MARGIN) / NOTE_LINE));
  const room = { width, firstLines, perPage, maxPages: MAX_NOTE_PAGES };
  const { pages, cut } = layOutNotes(displayedNotes(entry.slide.notes.trim()).text, room, (text) => ctx.measureText(text).width);
  if (cut) job.notes.add('notesCut', entry.number);
  let picture: ImageBitmap | null = null;
  try {
    picture = await createImageBitmap(thumb);
  } catch {
    picture = null;
  }
  const ptPerPx = slidePage.width / SLIDE_WIDTH;
  const out: PdfPage[] = [];
  let block = firstBlock;
  for (const [index, { lines, scale: shrunk }] of pages.entries()) {
    const text: PdfTextRun[] = [];
    const blocks = new Map<number, PdfBlock>();
    const write = (value: string, x: number, baseline: number, size: number, weight = 400): void => {
      ctx.font = font(size, weight);
      ctx.fillText(value, x, baseline);
      if (!value.trim()) return;
      blocks.set(block, { id: block, role: 'P' });
      text.push({ text: value, x: x * ptPerPx, baseline: baseline * ptPerPx, size: size * ptPerPx, width: ctx.measureText(value).width * ptPerPx, block });
    };
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, SLIDE_WIDTH, SLIDE_HEIGHT);
    ctx.textBaseline = 'alphabetic';
    let top = MARGIN;
    let links: PdfPage['links'];
    if (index === 0) {
      const again = onThumbnail(slidePage, { x: MARGIN * ptPerPx, y: MARGIN * ptPerPx, scale: THUMB_W / SLIDE_WIDTH, block });
      text.push(...again.text);
      links = again.links;
      blocks.set(block, { id: block, role: 'Artifact' });
      block += 1;
      if (picture) ctx.drawImage(picture, MARGIN, MARGIN, THUMB_W, thumbHeight);
      ctx.strokeStyle = '#d4d4d4';
      ctx.lineWidth = 2;
      ctx.strokeRect(MARGIN - 1, MARGIN - 1, THUMB_W + 2, thumbHeight + 2);
      const column = MARGIN + THUMB_W + GUTTER;
      ctx.fillStyle = '#111111';
      write(`Slide ${entry.number}`, column, MARGIN + HEAD_SIZE, HEAD_SIZE, 600);
      block += 1;
      const title = slideTitle(entry.slide, 160);
      if (title) {
        ctx.font = font(NOTE_SIZE);
        ctx.fillStyle = '#666666';
        const titleLines = wrapLines(title, SLIDE_WIDTH - MARGIN - column, (t) => ctx.measureText(t).width).slice(0, 5);
        titleLines.forEach((line, i) => write(line, column, MARGIN + HEAD_SIZE + 24 + (i + 1) * NOTE_LINE, NOTE_SIZE));
        block += 1;
      }
      top = firstTop;
    }
    ctx.fillStyle = '#222222';
    lines.forEach((line, i) => {
      if (line.trim()) write(line, MARGIN, top + (i * NOTE_LINE + NOTE_SIZE * 1.2) * shrunk, NOTE_SIZE * shrunk);
      else block += 1;
    });
    out.push({
      jpeg: await jpegOf(canvas, jpeg),
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
      width: slidePage.width,
      height: slidePage.height,
      text,
      links,
      blocks: [...blocks.values()],
    });
  }
  if (picture && 'close' in picture) picture.close();
  return out;
}

/** Everything over the picture of a slide's page. */
function slideOverlay(reading: SlideReading, width: number): Pick<PdfPage, 'text' | 'links' | 'blocks'> {
  const whole = { top: 0, bottom: SLIDE_HEIGHT, offset: 0 };
  const ptPerPx = width / SLIDE_WIDTH;
  const text = pageRuns(reading.lines, whole, SLIDE_WIDTH, ptPerPx);
  return { text, links: pageLinks(reading.links, whole, SLIDE_WIDTH, ptPerPx), blocks: pageBlocks(reading.blocks, text, whole, SLIDE_WIDTH, ptPerPx, true) };
}

/** Writes the deck as a PDF. */
export async function exportPdf(job: ExportJob, options: PdfOptions): Promise<Blob> {
  const { scale, jpeg } = PDF_QUALITY[options.quality];
  const { width, height } = pageSize(SLIDE_WIDTH, SLIDE_HEIGHT);
  const pages: PdfPage[] = [];
  /** The page each slide is on, by its place in the file. */
  const slidePages: number[] = [];
  const said = [job.title];
  let next = { block: 0, link: 0 };
  let bytes = 0;
  for (const [index, entry] of job.slides.entries()) {
    if (bytes >= MAX_BYTES && options.canStepDown) throw new OverLimit(projectedBytes(bytes, index, job.slides.length), MAX_BYTES);
    if (pages.length >= MAX_PAGES || bytes >= MAX_BYTES) {
      for (const rest of job.slides.slice(index)) job.notes.add('pageLimit', rest.number);
      break;
    }
    job.begin(entry.number);
    noteStills(job, entry);
    const mounted = await mountSlide(entry.slide, job.capture);
    try {
      const picture = await slidePicture(mounted, job.capture, { scale, type: 'image/jpeg', quality: jpeg, background: '#ffffff' });
      bytes += picture.blob.size;
      const reading = readSlide(mounted.root, { slides: job.slides, index, localSlide }, next);
      next = { block: reading.nextBlock, link: reading.nextLink };
      said.push(...reading.lines.filter((line) => !line.label && !line.describes).map((line) => line.text));
      const page: PdfPage = {
        jpeg: picture.blob,
        pixelWidth: picture.width,
        pixelHeight: picture.height,
        width,
        height,
        ...slideOverlay(reading, width),
        bookmark: `${entry.number}. ${slideTitle(entry.slide) ?? `Slide ${entry.number}`}`,
      };
      slidePages.push(pages.length);
      pages.push(page);
      if (options.notes && entry.slide.notes.trim()) {
        for (const notesPage of await notesPages({ entry, picture: picture.blob, page }, next.block, scale, jpeg, job)) {
          bytes += pictureBytes(notesPage);
          pages.push(notesPage);
          next.block = Math.max(next.block, ...notesPage.blocks!.map(({ id }) => id + 1));
        }
      }
    } finally {
      mounted.dispose();
    }
    job.progress(index + 1);
    await breathe();
  }
  if (pages.length === 0) throw new Error(uiText('There are no slides to export.'));
  if (options.steppedDown) job.notes.add('picturesReduced');
  // Assembled in the export Worker: the pictures travel there as Blobs.
  const lang = deckLanguage(job.slides.map((entry) => entry.slide), said.join('\n'), navigator.language);
  const pdf = await buildPdf(settleLinks(pages, slidePages), { title: job.title, lang });
  return new Blob([pdf as BlobPart], { type: 'application/pdf' });
}

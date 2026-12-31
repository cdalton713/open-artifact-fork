/** The top bar's words that need no page: the doc's name as typed, the default paper, and an export's notes. Pure. */
import type { DocExportFormat, DocPaper } from '@openartifactsai/runtime/doc-api';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

/** The name as typed, ready to save: trimmed, one line. Empty when there is nothing to save. */
export function cleanDocName(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

export const FORMAT_NAMES: Record<DocExportFormat, string> = { docx: 'Word', pdf: 'PDF', markdown: 'Markdown', html: 'HTML', text: uiText('plain text') };

/** Letter where it is the usual paper (the US, Canada and a few others), else A4. */
export function defaultPaper(languages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]): DocPaper {
  const region = languages[0]?.split(/[-_]/)[1]?.toUpperCase();
  return region && ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'PR'].includes(region) ? 'letter' : 'a4';
}

/** A note the file came with, in either of the shapes a host may send. */
export interface ExportNoteLike {
  code: string;
  message?: string;
  what?: string;
  count?: number;
}

/** The server's names for what a file could not carry over, as shown; a name not listed is shown as it came. */
const NOTE_WORDS: Record<string, () => string> = {
  'video (its picture and link)': () => uiText('video (its picture and link)'),
  'video (its link)': () => uiText('video (its link)'),
  'video (description only)': () => uiText('video (description only)'),
  'diagram (its source)': () => uiText('diagram (its source)'),
  'formula (its source)': () => uiText('formula (its source)'),
  'pending section': () => uiText('pending section'),
};

/** What the file could not carry over, in a sentence: "In the file: 2 × image (not available here) kept as text." */
export function notesText(notes: readonly ExportNoteLike[]): string | undefined {
  const words = notes
    .map(note => {
      const named = note.message ?? note.what;
      if (!named) return null;
      const what = !note.message && Object.hasOwn(NOTE_WORDS, named) ? NOTE_WORDS[named]!() : named;
      const count = note.count && note.count > 1 ? note.count : 0;
      const fate = note.message ? '' : note.code;
      if (fate === 'kept_as_text') return count ? uiFormat`${count} × ${what} kept as text` : uiFormat`${what} kept as text`;
      if (fate === 'dropped') return count ? uiFormat`${count} × ${what} left out` : uiFormat`${what} left out`;
      return count ? `${count} × ${what}` : what;
    })
    .filter((line): line is string => !!line);
  return words.length ? uiFormat`In the file: ${words.reduce((list, word) => uiFormat`${list}; ${word}`)}.` : undefined;
}

/** How a title names the file: "a PDF", "Word". */
const TITLE_NAMES: Record<DocExportFormat, string> = { docx: 'Word', pdf: uiText('a PDF'), markdown: 'Markdown', html: 'HTML', text: uiText('plain text') };

/** The pictures and charts a file came without, read from its notes. */
function without(notes: readonly ExportNoteLike[]): { images: number; charts: number } {
  let images = 0;
  let charts = 0;
  for (const note of notes) {
    const what = note.what ?? note.message ?? '';
    const count = note.count ?? 1;
    if (/^image\b/.test(what)) images += count;
    else if (/^embed\b/.test(what)) charts += count;
  }
  return { images, charts };
}

/** The toast's title once the file is made: "Exported as a PDF", "Exported as Word without 2 images". */
export function exportedTitle(format: DocExportFormat, notes: readonly ExportNoteLike[] = []): string {
  const { images, charts } = without(notes);
  const name = TITLE_NAMES[format];
  const pictures = !images ? '' : images === 1 ? uiText('1 image') : uiFormat`${images} images`;
  const drawings = !charts ? '' : charts === 1 ? uiText('1 chart or diagram') : uiFormat`${charts} charts or diagrams`;
  if (pictures && drawings) return uiFormat`Exported as ${name} without ${pictures} and ${drawings}`;
  const missing = pictures || drawings;
  return missing ? uiFormat`Exported as ${name} without ${missing}` : uiFormat`Exported as ${name}`;
}

const countOf = (notes: readonly ExportNoteLike[], pattern: RegExp) => notes.reduce((sum, note) => sum + (pattern.test(note.what ?? note.message ?? '') ? (note.count ?? 1) : 0), 0);

/** Pictures a file came without because their file type couldn't be carried over (a WebP in Word, say). */
const UNCONVERTED = /^image \(could not be converted\)/;

/**
 * Why some of the pictures are missing, when it was their file type: "Its file type couldn't be exported…" when that is
 * every missing picture, else how many of them it was.
 */
export function fileTypeText(notes: readonly ExportNoteLike[] = []): string | undefined {
  const unconverted = countOf(notes, UNCONVERTED);
  if (!unconverted) return undefined;
  const { images, charts } = without(notes);
  if (unconverted === images + charts) {
    return unconverted === 1
      ? uiText('Its file type couldn\'t be exported. You can use a PNG or JPEG image instead.')
      : uiText('Their file types couldn\'t be exported. You can use PNG or JPEG images instead.');
  }
  return unconverted === 1
    ? uiText('The file type of 1 image couldn\'t be exported. You can use a PNG or JPEG image instead.')
    : uiFormat`The file types of ${unconverted} images couldn't be exported. You can use PNG or JPEG images instead.`;
}

/** Pictures and charts a file came without because it could not be made with them, or the person wanted one file. */
const LEFT_OUT = /^(image|embed snapshot) \(left out so the file could be made\)/;

/** That pictures were left out for the file's sake: of all the missing ones, or of how many of them. */
export function leftOutText(notes: readonly ExportNoteLike[] = []): string | undefined {
  const left = countOf(notes, LEFT_OUT);
  if (!left) return undefined;
  const { images, charts } = without(notes);
  if (left === images + charts) return left === 1 ? uiText('It was left out so the export could finish.') : uiText('They were left out so the export could finish.');
  return left === 1 ? uiText('1 image was left out so the export could finish.') : uiFormat`${left} images were left out so the export could finish.`;
}

/** Moving pictures in a file whose pages don't move. */
export function stillGifText(notes: readonly ExportNoteLike[] = []): string | undefined {
  const stills = countOf(notes, /^gif\b/);
  if (!stills) return undefined;
  return stills === 1 ? uiText('1 GIF was exported as a still image.') : uiFormat`${stills} GIFs were exported as still images.`;
}

/** Why Markdown came as a zip of `files` files. */
export const zippedText = (files: number): string => uiFormat`Saved as ${files} files in a ZIP file because a single file would leave out some images or charts.`;
export const SAVE_SINGLE_FILE = uiText('Save a single file');

/** The notes that have no words of their own above. */
export function otherNotes(notes: readonly ExportNoteLike[] = []): ExportNoteLike[] {
  return notes.filter(note => !/^(image|embed|gif)\b/.test(note.what ?? note.message ?? ''));
}

export const couldntTitle = (format: DocExportFormat) => uiFormat`Couldn’t export as ${TITLE_NAMES[format]}`;

/**
 * The toast while the browser's print dialog makes the PDF (no Chrome on this computer, or a cloud host, which never
 * prints on its side): which destination to pick. The dialog is the browser's own, so a Chinese browser is always told
 * in Chinese, with the names it shows there.
 */
export function printToPdfWords(languages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]): { title: string; description: string } {
  if (/^zh\b/i.test(languages[0] ?? '')) return { title: '用浏览器打印成 PDF', description: '在打印对话框里，把“目标打印机”选为“另存为 PDF”，再点“保存”。' };
  return { title: uiText('Print to PDF in your browser'), description: uiText('In the print dialog, choose “Save as PDF” as the destination, then Save.') };
}

/** Why an export failed, in a sentence, from the server's code (and, for a refusal, the host's own words). */
export function exportFailure(format: DocExportFormat, scope: 'tab' | 'doc', code: string | undefined, message?: string): string {
  const name = TITLE_NAMES[format];
  switch (code) {
    case 'no_chrome':
      return uiText('A PDF is printed by Chrome, and there is none on this computer. Export as HTML and print it from your browser.');
    case 'no_print':
      return uiText('Your browser couldn’t open its print dialog. Export as HTML, open the file and print it from your browser.');
    case 'renderer_unavailable':
      return uiText('PDF export is busy. Try again in a moment.');
    case 'no_node':
    case 'no_tab':
    case 'not_found':
      return scope === 'tab' ? uiText('This tab can’t be exported.') : uiText('This document can’t be exported.');
    case 'not_a_doc':
      return uiText('This document can’t be exported.');
    case 'unavailable':
      return scope === 'tab'
        ? uiText('Couldn’t reach the server to export this tab. Check it’s running, then try again.')
        : uiText('Couldn’t reach the server to export this document. Check it’s running, then try again.');
    case 'not_writer':
    case 'not_granted':
      // The host's refusal says why (a viewer, while the owner does not let viewers export).
      return message || uiText('You can’t export this document.');
    default:
      return scope === 'tab'
        ? uiFormat`Couldn’t export this tab as ${name}. Try again in a moment.`
        : uiFormat`Couldn’t export this document as ${name}. Try again in a moment.`;
  }
}

export const PRINT = uiText('Print');
/** The busy state while the print page is made, as `exporting` holds it. */
export const PRINTING = 'print';
export const COULDNT_PRINT = uiText('Couldn’t print');
export const PRINT_LOADING = uiText('This is still loading. You can print when it’s done.');
export const PRINT_CANT = uiText('This can’t be printed as it is. You may be able to export a PDF instead.');

export const EXPORT_THIS_TAB = uiText('Export this tab');
export const EXPORT_ALL_TABS = uiText('Export all tabs');
/** The dialog that asks a doc of several tabs which to export. */
export const SCOPE_TITLE = uiText('Export');
export const SCOPE_QUESTION = uiText('What would you like to include in the export?');

/**
 * Why a file of every tab of a doc with several failed, when one tab could still make it: then the failure says so
 * and offers {@link EXPORT_THIS_TAB}. Null where exporting one tab would fail the same way (no Chrome, no server, not
 * allowed), so the reason of {@link exportFailure} stands.
 */
export function allTabsFailure(format: DocExportFormat, code: string | undefined): string | null {
  const name = TITLE_NAMES[format];
  switch (code) {
    case 'too_slow':
      return uiFormat`All tabs together take too long to export as ${name}. Export one tab at a time.`;
    case 'no_node':
    case 'no_tab':
    case 'not_found':
      return uiFormat`At least one tab can’t be exported as ${name}. Export one tab at a time.`;
    case 'no_chrome':
    case 'no_print':
    case 'renderer_unavailable':
    case 'unsupported':
    case 'not_a_doc':
    case 'unavailable':
    case 'not_writer':
    case 'not_granted':
      return null;
    default:
      return uiFormat`Couldn’t export all tabs as ${name}. You can try again in a moment or export one tab at a time.`;
  }
}

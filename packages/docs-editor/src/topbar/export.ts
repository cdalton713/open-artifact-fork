/**
 * Making a file of the doc or of its open tab, and saving it where the host keeps downloads (else the browser). A PDF
 * is printed by Chrome on the host's computer, or, where there is none (or on a cloud host), by this browser's print
 * dialog on the same print page.
 */
import { ExportNotes, isSourceNote, noteLeft } from '@openartifactsai/docs-core';
import { assertMayExport, mayExportHere, saveFile } from '@openartifactsai/editor-kit';
import type { DocExportedFile } from '@openartifactsai/runtime';
import type { DocExportFormat, DocPaper } from '@openartifactsai/runtime/doc-api';
import { toast } from '@openartifactsai/ui';
import { docClient } from '../app/doc-client.ts';
import { session } from '../app/session.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { drawnHere } from './drawn-export.ts';
import { type ExportScope, askExportScope, hasSeveralTabs } from './export-scope.ts';
import { saveMarkdown } from './markdown-export.ts';
import { getTopBar, setTopBar } from './store.ts';
import { allTabsFailure, COULDNT_PRINT, couldntTitle, defaultPaper, EXPORT_THIS_TAB, type ExportNoteLike, exportedTitle, exportFailure, fileTypeText, leftOutText, notesText, otherNotes, PRINT_CANT, PRINT_LOADING, PRINTING, printToPdfWords, SAVE_SINGLE_FILE, stillGifText, zippedText } from './words.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

export interface ExportChoice {
  format: DocExportFormat;
  scope: ExportScope;
  /** The tab of scope `tab`, when it may no longer be the open one. */
  tab?: string;
  paper?: DocPaper;
  /** Markdown takes its pictures along in a zip; false: the text as one file. */
  pictures?: boolean;
}

/** How long a notice with something to press stays, ms. */
const TIME_TO_PRESS = 8000;

/** Which menu item an export is: its format and paper. */
export const exportKey = (choice: Pick<ExportChoice, 'format' | 'paper'>) => `${choice.format}:${choice.paper ?? ''}`;

const codeOf = (error: unknown): string | undefined =>
  error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;

const messageOf = (error: unknown): string | undefined => (error instanceof Error && error.message ? error.message : undefined);

/**
 * A host whose downloads save in the browser (a cloud host) never prints a PDF on its side: the browser's print dialog
 * makes it from the print page, which the host does hand over (`html`).
 */
const printsInBrowser = (): boolean => session().downloads?.browser === true;

/** A desktop app's own window, which has no print dialog. */
const inDesktopApp = (): boolean => navigator.userAgent.includes(' Electron/');

/** A frame's turn to draw, so the toast shows before the print dialog takes the page. */
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

/**
 * No Chrome for a PDF (none on this computer, or a cloud host, which runs no browser): this browser prints the same
 * page instead, and its print dialog can save a PDF; a toast says to choose "Save as PDF". False where there is no
 * such dialog (an Electron host) or the page would not load.
 */
async function printInBrowser(choice: ExportChoice, tab: string | undefined, saysPdf = true): Promise<boolean> {
  if (inDesktopApp()) return false;
  const { doc } = session();
  const file = await doc.exportFile({ format: 'html', ...(tab ? { tab } : {}), ...(choice.paper ? { paper: choice.paper } : {}) });
  const url = URL.createObjectURL(new Blob([await drawnHere(new TextDecoder().decode(new Uint8Array(file.bytes)))], { type: 'text/html' }));
  const frame = document.createElement('iframe');
  // Off screen, not display:none: some browsers print nothing from a frame that isn't laid out.
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  const done = () => {
    frame.remove();
    URL.revokeObjectURL(url);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      frame.onload = () => resolve();
      frame.onerror = () => reject(new Error('the print page did not load'));
      frame.src = url;
      document.body.appendChild(frame);
    });
    const printing = frame.contentWindow;
    if (!printing) throw new Error('no print window');
    printing.addEventListener('afterprint', done, { once: true });
    await nextFrame();
    await assertMayExport(session().downloads);
    if (saysPdf) toast.add(printToPdfWords());
    printing.focus();
    printing.print();
    return true;
  } catch (error) {
    done();
    if (codeOf(error) === 'not_writer' || codeOf(error) === 'not_granted') throw error;
    return false;
  }
}

/** Give an in-flight edit time to land. A disconnected or stopped tab cannot be exported faithfully. */
export function readyToExport(tab: string | undefined): Promise<boolean> {
  const client = docClient();
  const check = () => {
    const { saving, project } = getDocs();
    const pending = project?.files.filter(f => (!tab || f.id === tab) && client.openTabOf(f.id)?.sync.hasLocalChanges) ?? [];
    if (!pending.length) return true;
    if (pending.some(f => ['stopped', 'unsaved', 'reconnecting'].includes(saving[f.id] ?? ''))) return false;
    return null;
  };
  const now = check();
  if (now !== null) return Promise.resolve(now);
  return new Promise(resolve => {
    const finish = (ok: boolean) => { clearTimeout(timer); stop(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 10000);
    const stop = useDocs.subscribe(() => {
      const ready = check();
      if (ready !== null) finish(ready);
    });
  });
}

/** Whether the person may start an export here: the owner, or anyone on a host that decides (`mayExportHere`). */
export const mayExportDoc = (): boolean => mayExportHere(session().viewer.role, session().downloads);

type MadeFile = Omit<DocExportedFile, 'notes'> & { notes: readonly ExportNoteLike[] };

/** The print page with the code and formulas its host left undrawn, drawn here; what still isn't is in its notes. */
async function drawnPage(file: MadeFile): Promise<MadeFile> {
  const { notes } = file;
  if (!notes.some(note => isSourceNote(note.what))) return file;
  const html = await drawnHere(new TextDecoder().decode(new Uint8Array(file.bytes)));
  const left = new ExportNotes();
  noteLeft(html, left);
  return { ...file, bytes: new TextEncoder().encode(html), notes: [...notes.filter(note => !isSourceNote(note.what)), ...left.list()] };
}

export async function exportDoc(choice: ExportChoice): Promise<boolean> {
  if (getTopBar().exporting || !mayExportDoc()) return false;
  const tab = choice.scope === 'tab' ? (choice.tab ?? getDocs().activeTab ?? undefined) : undefined;
  if (choice.scope === 'tab' && !tab) return false;
  setTopBar({ exporting: exportKey(choice) });
  try {
    const { doc, downloads } = session();
    if (!await readyToExport(tab)) {
      toast.add({ title: couldntTitle(choice.format), description: uiText('Save your pending changes before exporting.') });
      return false;
    }
    await assertMayExport(downloads);
    if (choice.format === 'pdf' && printsInBrowser()) {
      // A print is no download, but the PDF button follows the owner's export switch like the others. Only the
      // product's own button: the browser's print and a screenshot stay open to anyone who sees the doc.
      if (await printInBrowser(choice, tab)) return true;
      toast.add({ title: couldntTitle(choice.format), description: exportFailure(choice.format, choice.scope, 'no_print') });
      return false;
    }
    const make = async (pictures?: boolean): Promise<MadeFile> => {
      const file = await doc.exportFile({ format: choice.format, ...(tab ? { tab } : {}), ...(choice.paper ? { paper: choice.paper } : {}), ...(pictures === undefined ? {} : { pictures }) });
      return choice.format === 'html' ? drawnPage(file) : file;
    };
    const save = (file: MadeFile) => saveFile(downloads, file.name, new Blob([new Uint8Array(file.bytes)], { type: file.mime }));
    const saveOnly = async (file: MadeFile) => ({ file, saved: await save(file), zipped: 0 });
    const { file, saved, zipped } = choice.format === 'markdown' ? await saveMarkdown(make, save, choice.pictures) : await saveOnly(await make());
    const { notes } = file;
    const where = saved.to === 'host' && saved.savedTo ? uiFormat`Saved to ${saved.savedTo}.` : undefined;
    const said = [leftOutText(notes), fileTypeText(notes), stillGifText(notes), notesText(otherNotes(notes)), zipped ? zippedText(zipped) : undefined, where].filter(Boolean);
    toast.add({
      title: exportedTitle(choice.format, notes),
      description: said.length ? said.reduce((all, sentence) => uiFormat`${all} ${sentence}`) : undefined,
      ...(zipped ? { timeout: TIME_TO_PRESS, actionProps: { children: SAVE_SINGLE_FILE, onClick: () => void exportDoc({ ...choice, ...(tab ? { tab } : {}), pictures: false }) } } : {}),
    });
    return true;
  } catch (error) {
    const code = codeOf(error);
    // `unsupported`: a host that prints no PDF on its side (a cloud host whose Shell is older than this page).
    if ((code === 'no_chrome' || code === 'unsupported') && choice.format === 'pdf' && (await printInBrowser(choice, tab).catch(() => false))) return true;
    const several = choice.scope === 'doc' && (getDocs().project?.files.length ?? 0) > 1;
    const allTabs = several ? allTabsFailure(choice.format, code) : null;
    toast.add({
      title: couldntTitle(choice.format),
      description: allTabs ?? exportFailure(choice.format, choice.scope, code, messageOf(error)),
      ...(allTabs && getDocs().activeTab ? { actionProps: { children: EXPORT_THIS_TAB, onClick: () => void exportDoc({ ...choice, scope: 'tab' }) } } : {}),
    });
    return false;
  } finally {
    setTopBar({ exporting: null });
  }
}

/** Exports `format`, asking first in a doc of several tabs; resolves `null` when the person closed the dialog. */
export async function exportAsking(format: DocExportFormat, paper?: DocPaper): Promise<boolean | null> {
  const withPaper = paper ? { paper } : {};
  if (!hasSeveralTabs()) return exportDoc({ format, scope: 'doc', ...withPaper });
  const scope = await askExportScope(format, paper);
  if (scope === null) return null;
  return exportDoc({ format, scope, ...withPaper });
}

/**
 * Why the Print menu item is disabled: the doc is still loading, or this app has no print dialog (a
 * desktop app's own window). Null when it can.
 */
export function printBlocked(ready: boolean): string | null {
  if (!ready) return PRINT_LOADING;
  if (inDesktopApp()) return PRINT_CANT;
  return null;
}

/** Prints the open tab, as the PDF export lays it out, from this browser's print dialog. */
export async function printDoc(): Promise<boolean> {
  if (getTopBar().exporting || !mayExportDoc()) return false;
  const tab = getDocs().activeTab ?? undefined;
  const choice: ExportChoice = { format: 'pdf', scope: tab ? 'tab' : 'doc', paper: defaultPaper() };
  setTopBar({ exporting: PRINTING });
  try {
    if (!await readyToExport(tab)) {
      toast.add({ title: COULDNT_PRINT, description: uiText('Save your pending changes before printing.') });
      return false;
    }
    // The owner's export switch holds for the print page too, as for the PDF export it is.
    await assertMayExport(session().downloads);
    if (await printInBrowser(choice, tab, false)) return true;
    toast.add({ title: COULDNT_PRINT, description: PRINT_CANT });
    return false;
  } catch (error) {
    toast.add({ title: COULDNT_PRINT, description: messageOf(error) ?? PRINT_CANT });
    return false;
  } finally {
    setTopBar({ exporting: null });
  }
}

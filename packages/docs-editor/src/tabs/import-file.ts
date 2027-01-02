/** A Markdown, text, Word or PDF file as a new tab: the file picker (or a drop), the upload, and the toast that follows it. */
import type { DocImportNote } from '@openartifactsai/runtime/doc-api';
import { toast } from '@openartifactsai/ui';
import { uiFormat } from '@openartifactsai/ui/language';
import { session } from '../app/session.ts';
import { showTab } from '../app/start.ts';

const ACCEPT = '.md,.markdown,.txt,.docx,.pdf';
const IMPORTABLE = /\.(md|markdown|txt|docx|pdf)$/i;

/** Whether a file is one a doc imports as a tab (by its name, as the server reads it). */
export const isImportable = (file: File): boolean => IMPORTABLE.test(file.name);

/** What stayed behind, in a line the person can act on. */
const notesLine = (notes: readonly DocImportNote[]) => {
  const said = notes.map(note => (note.count > 1 ? uiFormat`${note.count} × ${note.what}` : note.what));
  return said.length ? said.reduce((line, each) => uiFormat`${line}; ${each}`) : '';
};

async function importOne(file: File): Promise<string | null> {
  const id = toast.add({ title: uiFormat`Importing ${file.name}…`, type: 'loading', timeout: 0 });
  try {
    const answer = await session().doc.importFile(file.name, new Uint8Array(await file.arrayBuffer()));
    const first = answer.tabs[0];
    if (!first) {
      toast.update(id, { title: uiFormat`Couldn't import ${file.name}.`, type: 'error', timeout: 4000 });
      return null;
    }
    const notes = notesLine(answer.notes ?? []);
    toast.update(id, {
      title: answer.tabs.length > 1 ? uiFormat`Imported ${answer.tabs.length} tabs` : uiFormat`Imported ${first.name}`,
      ...(notes ? { description: notes } : {}),
      type: 'success',
      timeout: 4000,
    });
    return first.id;
  } catch (error) {
    const why = error instanceof Error && error.message ? error.message : uiFormat`Couldn't import ${file.name}.`;
    toast.update(id, { title: why, type: 'error', timeout: 4000 });
    return null;
  }
}

/** One at a time, in the order given, then to the first new tab. */
export async function importFiles(files: readonly File[]): Promise<void> {
  let first: string | null = null;
  for (const file of files.filter(isImportable)) {
    const tab = await importOne(file);
    first ??= tab;
  }
  if (first) showTab(first);
}

/** Opens the file picker. It hangs off the body, so a menu that closes when it opens does not take it along. */
export function pickFilesToImport(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = ACCEPT;
  input.multiple = true;
  input.hidden = true;
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.remove();
    if (files.length) void importFiles(files);
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.appendChild(input);
  input.click();
}

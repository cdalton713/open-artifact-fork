/**
 * A template's start form, the logic apart from its dialog (`components/StartDialog.tsx`): the shared one
 * (`start-form.ts` of the protocol) over a browser's files.
 */
import { initialStartForm as initial, startFormFiles, TEMPLATE_LIMITS, type StartFormState as SharedState, type StartFormView } from '@openartifactsai/protocol';

export {
  baseLeftToAgent,
  carryStartForm,
  fileSizeText,
  languageFieldOf,
  needsStartForm,
  sameStartForm,
  selectStartPrompt,
  startFilePaths,
  startFormLayout,
  startFormProblems,
  startFormView,
  startRequestOf,
  startTakes,
  type StartField,
  type StartFormLayout,
  type StartFormView,
  type StartProblem,
} from '@openartifactsai/protocol';

/** What the person has filled in so far. */
export type StartFormState = SharedState<File>;

/** The form as it opens. */
export const initialStartForm = (view: StartFormView): StartFormState => initial<File>(view);

/** What is on the clipboard, as a paste event has it. */
export interface PastedIn {
  files: readonly File[];
  /** Its plain text ('' for none). */
  text: string;
}

/**
 * What a paste into a `source` box adds as files, or `null` when it is ordinary text for the box:
 *
 * - `files`: files copied in a file manager, or a picture. An app that puts a picture of the copied words beside them
 *   (Word, a spreadsheet) means the words; a file manager's text is only the files' names.
 * - `text`: the words, when the box would hold more than a value may have ({@link TEMPLATE_LIMITS.value}). The browser
 *   would cut them there without a word, so they go as a file, whole. `kept`: how many characters stay in the box
 *   beside them.
 */
export function pastedAsFiles({ files, text }: PastedIn, kept: number): { files: readonly File[] } | { text: string } | null {
  if (files.length) {
    const names = new Set(files.map((file) => file.name));
    const words = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (words.every((line) => names.has(line.split(/[\\/]/).pop()!))) return { files };
  }
  return kept + text.length > TEMPLATE_LIMITS.value ? { text } : null;
}

/** The files of the whole form, in the order of its fields, as they are sent. */
export const startFilesOf = (view: StartFormView, state: StartFormState): File[] => startFormFiles(view, state);

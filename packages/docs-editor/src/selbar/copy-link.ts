/** Copying an address, by this page or by the Open Artifacts page around it, and what is said when it isn't copied. */
import { writeClipboardText } from '@openartifactsai/editor-kit';
import { ShellNoAnswerError } from '@openartifactsai/runtime';
import { uiText } from '@openartifactsai/ui/language';
import { maybeSession } from '../app/session.ts';

/** Call it on the person's press, before anything is awaited. */
export const writeText = (text: string): Promise<void> => writeClipboardText(text, maybeSession()?.shell);

/** A page with nothing to copy with, itself or around it, may have it once opened again; a refusal passes by itself. */
export function linkNotCopied(error: unknown): string {
  return error instanceof ShellNoAnswerError || error instanceof TypeError
    ? uiText('Couldn’t copy the link. Refresh the page, then try again.')
    : uiText('Couldn’t copy the link. Try again in a moment.');
}

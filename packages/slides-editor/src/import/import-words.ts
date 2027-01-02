/** What the editor says when a file can't be imported. */

import { isArtifactError } from '@openartifactsai/runtime';
import { uiText } from '../i18n/locale.ts';
import { problemSummary, saveProblem } from '../services/save-state.ts';
import { DeckImportError } from './import-model.ts';

export interface ImportFailure {
  title: string;
  /** How long the message stays, ms (left out: as long as any other). */
  durationMs?: number;
}

/** A reason of more than a few words needs longer to read. */
const LONG_READ_MS = 12_000;

function fileProblem(why: Exclude<DeckImportError['why'], 'reload'>): string {
  switch (why) {
    case 'other-file':
      return uiText('That isn\u2019t the file these slides came from. Choose the same file.');
    case 'locked':
      return uiText('That file has a password. Remove it and try again.');
    case 'old':
      return uiText('That file is in an older format. Save it as .pptx and try again.');
    case 'empty':
      return uiText('That file has no slides. Try another file.');
    case 'big':
      return uiText('That file is too large or complex to import. Split it and try again.');
    case 'damaged':
      return uiText('Couldn\u2019t read that file. It may be damaged. Try another file.');
  }
}

/** `online` is false when the browser has no network. */
export function importFailure(error: unknown, online: boolean): ImportFailure {
  if (error instanceof DeckImportError && error.why !== 'reload') return { title: fileProblem(error.why) };
  const because = (reason: string): string => `${uiText('Couldn\u2019t import that file.')} ${reason}`;
  if (error instanceof DeckImportError) {
    return {
      title: because(uiText('Wait about 30 seconds for your changes to save, then reload the page and try again.')),
      durationMs: LONG_READ_MS,
    };
  }
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return { title: because(uiText('No more uploads can be added here right now (storage may be full).')), durationMs: LONG_READ_MS };
  }
  if (isArtifactError(error) && saveProblem(error) === 'denied') {
    return { title: because(problemSummary('denied')), durationMs: LONG_READ_MS };
  }
  if (isArtifactError(error, 'unavailable') && !online) {
    return { title: because(uiText('Check your connection and try again.')) };
  }
  return { title: because(uiText('Try again.')) };
}

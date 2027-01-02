/** Saving a finished file, and what the person hears when the host does not take it. */

import { DOWNLOADS_WITHHELD_MESSAGE, downloadFailedWords, handOverExport, saveExport, saveRefusal, type HostSaveAnswer, type SaveRefusal } from '@openartifactsai/editor-kit';
import type { DownloadsCapability } from '@openartifactsai/runtime';
import { uiFormat } from '../../i18n/locale.ts';
import { BROWSER_LIMIT, formatBytes, savesThroughHost } from './files.ts';

/** Saves a file through the host when it takes one this large, else as a browser download. */
export async function deliver(name: string, data: Blob, downloads: DownloadsCapability | null): Promise<HostSaveAnswer> {
  if (data.size > BROWSER_LIMIT) {
    throw new Error(uiFormat`The file is ${formatBytes(data.size)}, more than the ${formatBytes(BROWSER_LIMIT)} a download can hold. Try a lower quality or fewer slides.`);
  }
  // Someone who may not download gets no browser download of a large file either.
  const host = downloads?.allowed === false || savesThroughHost(data.size, downloads);
  return saveExport(host ? downloads : null, name, data);
}

/** The notice for an export stopped because this person may not download here; undefined for any other failure. */
export function withheldNotice(error: unknown): string | undefined {
  return saveRefusal(error) === 'withheld' ? DOWNLOADS_WITHHELD_MESSAGE : undefined;
}

/** How a file the host did not save ended. */
export type Undelivered =
  | { outcome: 'cancelled' }
  /** This person may not download here: said, and nothing is offered. */
  | { outcome: 'withheld'; message: string }
  /** The browser downloads it. */
  | { outcome: 'browser' }
  /** It waits in the "Export ready" dialog. */
  | { outcome: 'waiting'; reason: string };

/** Keeps a file the host did not save with the person, unless they gave it up or may not have it. */
export function keepUndelivered(name: string, data: Blob, refusal: SaveRefusal | 'cancelled'): Undelivered {
  if (refusal === 'cancelled') return { outcome: 'cancelled' };
  if (refusal === 'withheld') return { outcome: 'withheld', message: DOWNLOADS_WITHHELD_MESSAGE };
  handOverExport({ name, data, refusal, removeOnSave: true });
  return refusal === 'no_host_save' ? { outcome: 'browser' } : { outcome: 'waiting', reason: downloadFailedWords(refusal, name) };
}

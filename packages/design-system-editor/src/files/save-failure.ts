import { DOWNLOADS_WITHHELD_MESSAGE, downloadCancelled, downloadFailedWords, saveRefusal } from '@openartifactsai/editor-kit';
import { uiText } from '../i18n/locale.ts';

export interface FailureNotice {
  title: string;
  description?: string;
  type?: 'error';
}

function downloadName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{13441}\u{13442}\u{1d159}]/gu, '')
    .replace(/(?<=^|[.\s])\p{M}+/gu, '').replace(/[.\s]+$/, '');
}

/** What to tell the viewer about a download that failed; `null` when they called it off themselves. */
export function saveFailureNotice(error: unknown, name = ''): FailureNotice | null {
  if (downloadCancelled(error)) return null;
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const reason = saveRefusal(error);
  if (reason === 'withheld' || code === 'withheld' || code === 'capability_disabled' || code === 'capability_removed') {
    return { title: uiText(DOWNLOADS_WITHHELD_MESSAGE) };
  }
  if (reason !== 'not_saved' && reason !== 'no_host_save') {
    return { title: uiText(downloadFailedWords(reason, downloadName(name))), type: 'error' };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/too large/i.test(message)) return { title: uiText(downloadFailedWords('too_large', name)), type: 'error' };
  return { title: uiText(downloadFailedWords('not_saved', name)), description: message, type: 'error' };
}

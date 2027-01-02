/** Keep the bytes produced by this export, even if the page changes before Download is tried again. */
import { uiFormat } from '../i18n/locale.ts';
import { DOWNLOADS_WITHHELD_MESSAGE, handOverExport, saveExport, type SavedFile } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { maybeSession } from '../services/session.ts';

export async function deliverFile(name: string, data: Blob): Promise<SavedFile | null> {
  const answer = await saveExport(maybeSession()?.downloads, name, data);
  if ('saved' in answer) return answer.saved;
  const { refusal } = answer;
  if (refusal === 'withheld') toast.add({ title: DOWNLOADS_WITHHELD_MESSAGE });
  else if (refusal !== 'cancelled') handOverExport({ name, data, refusal, removeOnSave: true });
  return null;
}

export function announceDownload(name: string, saved: SavedFile): void {
  const title = saved.to === 'browser' ? uiFormat`Downloaded ${name}` : uiFormat`Saved ${name}`;
  toast.add(saved.to === 'host' && saved.savedTo ? { title, description: saved.savedTo } : { title });
}

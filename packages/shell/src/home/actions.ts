/** What the home page's controls do: Library API calls, with results in the store and failures as toasts. */

import { ARCHIVE_CONTENT_TYPE } from '@openartifactsai/protocol';
import { toast } from '@openartifactsai/ui';
import { api, ApiError, errorText, subscribeLibraryEvents } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { homeBoot } from './host.ts';
import { latestLoads } from './model.ts';
import { useHome } from './store.ts';
import { purgeOutcome } from './trash.ts';
import { failureOfAnswer, importedId, pickZip, tooLargeToSend, uploadBusy, uploadFailure } from './upload.ts';

const notify = (title: string): void => {
  toast.add({ title });
};

/** The Shell's address of an artifact. */
export const shellHref = (id: string): string => `/a/${encodeURIComponent(id)}`;

const artifactLoads = latestLoads();

/** Loads the artifact list (locally, each says where it is published to the web). */
export async function loadArtifacts(): Promise<void> {
  // Each artifact says where it is published (`remote`): no `GET remotes` just for the cards' web marks.
  await artifactLoads.run(
    () => api.artifacts(),
    (artifacts) => {
      useHome.getState().setArtifacts(artifacts);
      useHome.getState().setError(null);
    },
    (error) => useHome.getState().setError(t('couldNotLoad', { error: errorText(error) })),
  );
}

/** The trash's loads. Once it has been asked for (its tab opened, even with no answer yet), a delete reads it again. */
const trashLoads = latestLoads();

// ---- the cloud home page: the trash ------------------------------------------------------------------------------

/** Loads the trash (a cloud host). */
export async function loadTrash(): Promise<void> {
  await trashLoads.run(
    () => api.trashed(),
    (trash) => useHome.getState().setTrash(trash),
    (error) => useHome.getState().setError(t('couldNotLoad', { error: errorText(error) })),
  );
}

/** Takes an artifact out of the trash; it is back in the list. */
export async function restoreTrashed(item: { id: string; title: string }): Promise<void> {
  const store = useHome.getState();
  const before = store.trash;
  if (before) store.setTrash(before.filter((a) => a.id !== item.id));
  try {
    await api.restore(item.id);
    notify(t('restoredTitle', { title: item.title }));
    await Promise.all([loadArtifacts(), loadTrash()]);
  } catch (error) {
    if (before) useHome.getState().setTrash(before);
    notify(t('couldNotRestore', { error: errorText(error) }));
  }
}

/**
 * Deletes a trashed artifact for good (its owner, after the confirmation). A host that cannot (501) is not asked again:
 * "Delete forever" goes away and nothing claims it was deleted.
 */
export async function purgeTrashed(item: { id: string; title: string }): Promise<void> {
  try {
    await api.purge(item.id);
    const trash = useHome.getState().trash;
    if (trash) useHome.getState().setTrash(trash.filter((a) => a.id !== item.id));
    notify(t('purged', { title: item.title }));
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const outcome = purgeOutcome(status, errorText(error));
    if (outcome.unsupported) useHome.getState().setPurgeUnsupported();
    else notify(t(outcome.said.key, outcome.said.vars));
    void loadTrash();
  }
}

// ---- the cloud home page: uploading a zip ------------------------------------------------------------------------

/** Where an uploaded zip goes (same-origin, `application/zip`). */
export const IMPORT_URL = '/api/open-artifacts.artifacts.import';

/**
 * Sends a zip to the host with upload progress (XHR: a fetch cannot report how far a request body is), then opens the
 * new artifact. A file that is not a zip is refused here; the host's refusals are said in plain words.
 */
export function uploadFiles(files: readonly File[]): void {
  const store = useHome.getState();
  if (uploadBusy(store.upload)) return;
  const picked = pickZip(files);
  if (!picked) return;
  if ('said' in picked) {
    const name = files[0]?.name ?? '';
    store.uploadEvent({ type: 'start', name, size: 0 });
    store.uploadEvent({ type: 'failed', said: picked.said });
    return;
  }
  const file = picked.file;
  store.uploadEvent({ type: 'start', name: file.name, size: file.size });
  // Over the site's limit: said now, not after sending it all for a 413.
  const tooLarge = tooLargeToSend(file.size, homeBoot.cloud?.limits?.importBytes);
  if (tooLarge) {
    store.uploadEvent({ type: 'failed', said: tooLarge });
    return;
  }
  const xhr = new XMLHttpRequest();
  xhr.open('POST', IMPORT_URL);
  xhr.setRequestHeader('Content-Type', ARCHIVE_CONTENT_TYPE);
  xhr.upload.onprogress = (event) => useHome.getState().uploadEvent({ type: 'progress', loaded: event.loaded, total: event.lengthComputable ? event.total : 0 });
  xhr.upload.onload = () => useHome.getState().uploadEvent({ type: 'sent' });
  xhr.onload = () => {
    const id = xhr.status === 201 || xhr.status === 200 ? importedId(xhr.responseText) : null;
    if (id) {
      useHome.getState().uploadEvent({ type: 'done', id });
      location.href = shellHref(id);
      return;
    }
    useHome.getState().uploadEvent({ type: 'failed', said: uploadFailure(failureOfAnswer(xhr.status, xhr.responseText)) });
  };
  xhr.onerror = () => useHome.getState().uploadEvent({ type: 'failed', said: uploadFailure({ status: 0, code: 'connect_failed', message: '' }) });
  xhr.send(file);
}

/** Reloads on library events (debounced). Returns a function that stops. */
export function startEvents(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = subscribeLibraryEvents(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void loadArtifacts();
      if (homeBoot.cloud && useHome.getState().cloudTab === 'trash') void loadTrash();
    }, 200);
  });
  return () => {
    if (timer) clearTimeout(timer);
    stop();
  };
}

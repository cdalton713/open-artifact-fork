/** A site preference. A suggested folder is picked in the form only, until the person saves it. */
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, usePage } from '@openartifactsai/library-page';
import type { DefaultFolderResponse, FolderView } from '@openartifactsai/protocol';
import { useEffect, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { libraryCall } from '../library/page.ts';

function path(folder: FolderView): string {
  const trail = [...folder.path.map((parent) => parent.name), folder.name].join(' / ');
  return folder.owner ? `${trail} · ${folder.owner.name || folder.owner.id}` : trail;
}

export function DefaultFolder() {
  const folders = usePage((state) => state.folders);
  const [result, setResult] = useState<DefaultFolderResponse>();
  const [selected, setSelected] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  useEffect(() => {
    let current = true;
    libraryCall<DefaultFolderResponse>(fetch, 'folders.default').then((answer) => {
      if (!current) return;
      setResult(answer);
      setSelected(answer.folderId ?? (answer.suggestedFolderIds.length === 1 ? answer.suggestedFolderIds[0]! : ''));
    }, () => { if (current) setState('failed'); });
    return () => { current = false; };
  }, []);

  if (!result) return state === 'failed' ? <SettingsNote tone="danger">{t('defaultFolderFailed')}</SettingsNote> : <SettingsNote>{t('loading')}</SettingsNote>;
  const choices = folders.filter((folder) => folder.can.includes('add_artifact'));
  const picked = choices.find((folder) => folder.id === selected);
  const saved = choices.find((folder) => folder.id === result.folderId);
  const suggested = new Set(result.suggestedFolderIds);
  const pending = state === 'saving';
  const unavailable = result.unavailable || (!!result.folderId && !saved);
  const changed = selected !== (result.folderId ?? '') || unavailable || suggested.size > 0;
  const save = async () => {
    setState('saving');
    try {
      setResult(await libraryCall<DefaultFolderResponse>(fetch, 'folders.default', { body: { folderId: selected || null } }));
      setState('saved');
    } catch {
      setState('failed');
    }
  };

  return (
    <div data-default-folder="" className="oa-set-stack">
      <SettingsNote>{t('defaultFolderScope')}</SettingsNote>
      <SettingsGroup>
        <SettingsRow labelFor="oa-default-folder" label={t('defaultFolderLabel')} hint={t('defaultFolderCurrent', { name: saved ? path(saved) : t('defaultFolderTop') })}>
          <SettingsSelect id="oa-default-folder" value={selected} disabled={pending} onChange={(value) => { setSelected(value); setState('idle'); }}>
            <option value="">{t('defaultFolderTop')}</option>
            {selected && !picked && <option value={selected} disabled>{t('defaultFolderMissing')}</option>}
            {choices.map((folder) => (
              <option key={folder.id} value={folder.id}>{suggested.has(folder.id) ? t('defaultFolderSuggested', { name: path(folder) }) : path(folder)}</option>
            ))}
          </SettingsSelect>
          <SettingsButton data-save-default-folder="" variant="primary" disabled={pending || !changed || (!!selected && !picked)} onClick={() => void save()}>
            {t(pending ? 'saving' : 'save')}
          </SettingsButton>
        </SettingsRow>
      </SettingsGroup>
      {unavailable && <SettingsNote tone="warning">{t('defaultFolderUnavailable')}</SettingsNote>}
      {suggested.size > 0 && <SettingsNote>{t('defaultFolderSuggestion')}</SettingsNote>}
      {picked && <SettingsNote tone={picked.shared || picked.owner ? 'warning' : 'info'}>{t('defaultFolderSharing')}</SettingsNote>}
      {state === 'saved' && <SettingsNote role="status" tone="success">{t('defaultFolderSaved')}</SettingsNote>}
      {state === 'failed' && <SettingsNote tone="danger">{t('defaultFolderFailed')}</SettingsNote>}
    </div>
  );
}

/**
 * The site library's folders (this fork, FORK.md): the filter above the cards (All, each folder, Unfiled) with New
 * folder and the shown folder's Rename and Delete, a card's folder chip and its "Move to folder" menu, and the
 * folder dialogs. Only drawn on a cloud host for a signed-in person.
 */

import type { ArtifactView, LibraryFolder } from '@open-artifact/protocol';
import { MAX_FOLDER_NAME } from '@open-artifact/protocol';
import { Check, Folder, FolderInput, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog, IconButton, MenuItem, MenuSeparator, MenuSubmenu, TextInput } from '@open-artifact/ui';
import { t } from '../../lib/i18n.ts';
import { createFolder, deleteFolder, moveToFolder, renameFolder } from '../folder-actions.ts';
import { UNFILED, type FolderChoice } from '../folders.ts';
import { useHome } from '../store.ts';
import { Chip } from './ArtifactList.tsx';

/** The folder filter: All, each folder with its count, Unfiled; New folder; Rename and Delete for the one shown. */
export function FolderFilter({ choices, shown, total }: { choices: readonly FolderChoice[]; shown: string | null; total: number }) {
  const folders = useHome((state) => state.folders) ?? [];
  const current = shown ? folders.find((f) => f.id === shown) : undefined;
  const pick = (folder: string | null, label: string, count: number) => {
    const on = shown === folder;
    return (
      <button
        key={folder ?? '*'}
        type="button"
        role="radio"
        aria-checked={on}
        data-home-folder-filter={folder ?? '*'}
        onClick={() => useHome.getState().setFolder(folder)}
        className={`inline-flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
          on ? 'border-transparent bg-hover font-medium text-fg' : 'border-line bg-transparent text-fg-muted hover:border-line-strong hover:text-fg'
        }`}
      >
        {folder ? <Folder className="size-3 shrink-0" /> : null}
        <span className="truncate">{label}</span>
        <span className="tabular-nums opacity-70">{count}</span>
      </button>
    );
  };
  return (
    <div data-testid="folder-filter" className="mb-3 flex flex-wrap items-center gap-1.5">
      <div role="radiogroup" aria-label={t('folderFilter')} className="contents">
        {pick(null, t('folderAll'), total)}
        {choices.map((c) => pick(c.folder, c.folder === UNFILED ? t('folderNone') : c.label, c.count))}
      </div>
      <Button size="sm" variant="ghost" data-home-folder-new="" icon={<FolderPlus className="size-3.5" />} onClick={() => useHome.getState().setFolderDialog({})}>
        {t('newFolder')}
      </Button>
      {current ? (
        <>
          <IconButton size="sm" label={t('renameFolder')} icon={<Pencil className="size-3.5" />} onClick={() => useHome.getState().setFolderDialog({ folder: current })} />
          <IconButton size="sm" label={t('deleteFolder')} icon={<Trash2 className="size-3.5" />} onClick={() => useHome.getState().setDeletingFolder(current)} />
        </>
      ) : null}
    </div>
  );
}

/** A card's folder, when it is in one. */
export function FolderChip({ artifact }: { artifact: ArtifactView }) {
  if (!artifact.folder) return null;
  return (
    <span title={t('inFolder', { folder: artifact.folder.name })} data-home-folder={artifact.folder.id} className="inline-flex min-w-0 max-w-full">
      <Chip>
        <Folder className="size-3 shrink-0" />
        <span className="truncate">{artifact.folder.name}</span>
      </Chip>
    </span>
  );
}

/** "Move to folder" in a card's menu: each folder, none, or a new one. */
export function MoveToFolderMenu({ artifact, folders }: { artifact: ArtifactView; folders: readonly LibraryFolder[] }) {
  const current = artifact.folder?.id ?? null;
  const row = (id: string | null, label: string) => (
    <MenuItem key={id ?? '-'} icon={current === id ? <Check className="size-3.5" /> : undefined} onSelect={() => void moveToFolder(artifact, id)}>
      {label}
    </MenuItem>
  );
  return (
    <MenuSubmenu label={t('moveToFolder')} icon={<FolderInput className="size-3.5" />}>
      {[...folders].sort((a, b) => a.name.localeCompare(b.name)).map((f) => row(f.id, f.name))}
      {row(null, t('folderNoneItem'))}
      <MenuSeparator />
      <MenuItem icon={<FolderPlus className="size-3.5" />} onSelect={() => useHome.getState().setFolderDialog({ artifact })}>
        {t('newFolderEllipsis')}
      </MenuItem>
    </MenuSubmenu>
  );
}

/** New folder (and move an artifact into it), or rename one. */
export function FolderDialog() {
  const dialog = useHome((state) => state.folderDialog);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(dialog?.folder?.name ?? '');
    setError('');
  }, [dialog]);
  const close = (): void => useHome.getState().setFolderDialog(null);
  return (
    <Dialog open={!!dialog} onOpenChange={(open) => !open && close()} title={t(dialog?.folder ? 'renameFolder' : 'newFolder')}>
      <form
        data-home-folder-dialog=""
        onSubmit={(event) => {
          event.preventDefault();
          if (!dialog || busy) return;
          setBusy(true);
          void (dialog.folder ? renameFolder(dialog.folder, name) : createFolder(name, dialog.artifact)).then((failed) => {
            setBusy(false);
            if (failed) setError(failed);
            else close();
          });
        }}
      >
        <label className="mt-3 block">
          <span className="mb-1 block text-xs text-fg-muted">{t('folderName')}</span>
          <TextInput autoFocus value={name} maxLength={MAX_FOLDER_NAME} onChange={(event) => setName(event.target.value)} className="h-8" />
        </label>
        {error ? (
          <p role="alert" className="mb-0 mt-2 text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button size="lg" onClick={close}>
            {t('cancel')}
          </Button>
          <Button size="lg" type="submit" variant="primary" disabled={!name.trim() || busy}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** "Delete folder?": its artifacts stay, in no folder. */
export function DeleteFolderDialog() {
  const folder = useHome((state) => state.deletingFolder);
  const close = (): void => useHome.getState().setDeletingFolder(null);
  return (
    <Dialog
      open={!!folder}
      onOpenChange={(open) => !open && close()}
      title={folder ? t('deleteFolderTitle', { folder: folder.name }) : ''}
      description={t('deleteFolderBody')}
      footer={
        <>
          <Button size="lg" onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            size="lg"
            variant="danger"
            onClick={() => {
              if (folder) void deleteFolder(folder);
              close();
            }}
          >
            {t('deleteFolder')}
          </Button>
        </>
      }
    />
  );
}

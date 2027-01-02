import { uiText } from '../i18n/labels.ts';

type FilePart = { file: File | null; entry: FileSystemEntry | null };
type FolderPolicy = 'reject' | 'keep' | 'expand';
type Folder = { entry: FileSystemDirectoryEntry; action: FolderPolicy | 'read-error' };

/** Decide which directories a reader can expand. The same path on another volume is independent. */
export function sortDrop(items: readonly FilePart[], policy: FolderPolicy) {
  const files: File[] = [];
  const folders: Folder[] = [];
  const paths = new Map<string, Set<string>>();
  for (const { entry, file } of items) {
    if (!entry?.isDirectory) {
      if (file) files.push(file);
      continue;
    }
    let action: Folder['action'] = policy;
    if (policy === 'expand' && entry.filesystem) {
      const volume = entry.filesystem.name;
      const visited = paths.get(volume) ?? new Set<string>();
      if (visited.has(entry.fullPath)) action = 'read-error';
      visited.add(entry.fullPath);
      paths.set(volume, visited);
    }
    folders.push({ entry: entry as FileSystemDirectoryEntry, action });
  }
  return { files, folders };
}

/** The media picker accepts individual files. Read drag handles while the browser still grants access. */
export function droppedMedia(transfer: DataTransfer, warn: (message: string) => void): File[] {
  if (!transfer.items?.length) return Array.from(transfer.files);
  const items: FilePart[] = [];
  const system = navigator.userAgent.indexOf('Windows NT');
  const windows = system >= 0 && navigator.userAgent.includes(' Chrome/', system);
  for (const item of transfer.items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    // Some files on Windows are reported as directories.
    const ordinary = windows && file?.type && file.size % 32 !== 0;
    const entry = ordinary ? null : item.webkitGetAsEntry?.() ?? null;
    items.push({ file, entry });
  }
  const { files, folders } = sortDrop(items, 'reject');
  if (folders.length) warn(uiText('Folders aren\u2019t supported here.'));
  return files;
}

export interface DropEntry extends Pick<FileSystemEntry, 'name' | 'isFile' | 'isDirectory'> {
  file?(success: (file: File) => void, fail: ErrorCallback): void;
  createReader?(): { readEntries(success: (entries: DropEntry[]) => void, fail: ErrorCallback): void };
}

export interface DropHandle extends Pick<FileSystemHandle, 'kind' | 'name'> {
  getFile?(): Promise<File>;
  values?(): AsyncIterable<DropHandle>;
}

interface DroppedItem extends Pick<DataTransferItem, 'kind' | 'getAsFile'> {
  webkitGetAsEntry?(): DropEntry | null;
  getAsFileSystemHandle?(): Promise<DropHandle | null>;
}

export interface BrandDrop {
  files: Iterable<File>;
  items?: Iterable<DroppedItem>;
}

const metadata = new Set(['__macosx', 'thumbs.db', 'desktop.ini']);
const skip = (name: string): boolean => name.startsWith('.') || metadata.has(name.toLowerCase());

export function isBrandFile(file: File): boolean {
  return !skip(file.name) && !file.webkitRelativePath?.split('/').some(skip);
}

function located(file: File, path: string): File {
  Object.defineProperty(file, 'webkitRelativePath', { configurable: true, value: path });
  return file;
}

async function walkEntry(entry: DropEntry, path: string): Promise<File[]> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => entry.file?.(resolve, () => resolve(null)));
    return file ? [located(file, path)] : [];
  }
  const reader = entry.createReader?.();
  if (!reader) return [];
  const files: File[] = [];
  while (true) {
    const children = await new Promise<DropEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
    if (!children.length) return files;
    for (const child of children) {
      if (!skip(child.name)) files.push(...await walkEntry(child, `${path}/${child.name}`));
    }
  }
}

async function walkHandle(handle: DropHandle, path: string): Promise<File[]> {
  if (handle.kind === 'file') {
    const file = await handle.getFile?.().catch(() => null);
    return file ? [located(file, path)] : [];
  }
  const files: File[] = [];
  if (!handle.values) return files;
  for await (const child of handle.values()) {
    if (!skip(child.name)) files.push(...await walkHandle(child, `${path}/${child.name}`));
  }
  return files;
}

/** Capture drag entries during the drop event, then walk every batch of each folder. */
export async function droppedBrandFiles(data: BrandDrop): Promise<File[]> {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === 'file');
  if (!items.length) return [...data.files].filter(isBrandFile);
  // The items empty out when the drop event returns, so everything is asked of them before the first await.
  const dropped = items.map((item) => ({ item, entry: item.webkitGetAsEntry?.() ?? null }));
  const names = new Set(dropped.map(({ entry }) => entry?.name));
  const used = new Set<string>();
  const reading = dropped.map(async ({ item, entry }): Promise<File[]> => {
    if (entry && skip(entry.name)) return [];
    if (!entry?.isDirectory) {
      // Looked up through its entry, a namesake can come back as the first file of that name.
      const file = item.getAsFile();
      if (!entry) return file && isBrandFile(file) ? [file] : [];
      const first = !used.has(entry.name);
      used.add(entry.name);
      if (file) return [located(file, entry.name)];
      return first ? walkEntry(entry, entry.name) : [];
    }
    if (!used.has(entry.name)) {
      used.add(entry.name);
      return walkEntry(entry, entry.name);
    }
    let number = 2;
    while (names.has(`${entry.name} (${number})`) || used.has(`${entry.name} (${number})`)) number++;
    const name = `${entry.name} (${number})`;
    used.add(name);
    if (!item.getAsFileSystemHandle) return walkEntry(entry, name);
    // A failed handle cannot safely fall back to an entry shared with another folder.
    try {
      const folder = await item.getAsFileSystemHandle();
      return folder?.kind === 'directory' ? await walkHandle(folder, name) : [];
    } catch {
      return [];
    }
  });
  return (await Promise.all(reading)).flat();
}

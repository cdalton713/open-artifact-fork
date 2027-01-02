/** The files of a folder dropped on the page, in the order a person counts them in. */

/** A file with the folders it was in: `/Trip/Day 2/1.png`. */
export interface FoundFile {
  path: string;
  file: File;
}

/** What systems keep beside a person's own files: macOS's `._name` of each, and the files of its folders. */
const isSystemFile = (path: string): boolean => /^\/.+\/\._[^/]*$/.test(path) || /\/(\.DS_Store|Thumbs\.db)$/.test(path);

const { compare } = new Intl.Collator('en-US', { numeric: true });

/** Without the system's own files, by the first folder or name two paths differ in, numbers as numbers: p2 before p10. */
export function inPathOrder(files: readonly FoundFile[]): FoundFile[] {
  return files
    .filter(({ path }) => !isSystemFile(path))
    .toSorted((one, other) => {
      const a = one.path.split('/');
      const b = other.path.split('/');
      const at = a.findIndex((part, index) => part !== b[index]);
      if (at < 0) return 0;
      const part = a[at]!;
      const against = b[at] ?? '';
      return compare(part, against) || (part < against ? -1 : 1);
    });
}

const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

async function inEntry(entry: FileSystemEntry): Promise<FoundFile[]> {
  if (isFile(entry)) return [{ path: entry.fullPath, file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)) }];
  if (!isFolder(entry)) return [];
  const reader = entry.createReader();
  const found: FoundFile[] = [];
  // A folder is read a hundred entries at a time, until none are left.
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!some.length) return found;
    for (const each of some) found.push(...(await inEntry(each)));
  }
}

/** Reads what was dropped when a folder is among it: each thing's files in the order the things were dropped. Null without one. */
export function filesInFolders(data: DataTransfer | null): Promise<File[]> | null {
  // The entries are there only while the drop is handled.
  const entries = [...(data?.items ?? [])].flatMap(item => (item.kind === 'file' ? (item.webkitGetAsEntry() ?? []) : []));
  if (!entries.some(isFolder)) return null;
  return Promise.all(entries.map(async entry => inPathOrder(await inEntry(entry)))).then(
    each => each.flat().map(({ file }) => file),
    () => [],
  );
}

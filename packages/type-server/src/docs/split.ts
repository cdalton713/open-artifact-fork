/**
 * Parts the changes a sync sends of a doc into requests a site can take one after another ({@link StoreSplitRequest}).
 * After each of them the site has a whole doc, which its pages show and its own check finds nothing wrong with:
 *
 * 1. the files of tabs that are new there, and of tabs that were deleted: until the manifest names them nobody sees them;
 * 2. the manifest, with the files it no longer needs. It lists tabs that are there by now;
 * 3. the tabs both have, each with its new words.
 *
 * A tab that waits for 3 shows the drawings it had until then. Where the new manifest dropped one of those, a manifest
 * that still has them goes in 2, and the one it is to be goes last.
 *
 * Pure, as `merge.ts` is.
 */
import { docFileMemory, docFileMemoryBefore, docFileMemoryRefused, type StoreSplitRequest, type StoreSplitResult } from '@openartifactsai/protocol';
import { bytesOf, jsonOf } from '../store-merge.ts';
import { DELETED_DIR, DOC_DIR, type Manifest, MANIFEST_FILE, TABS_DIR } from './store.ts';

const MANIFEST = `${DOC_DIR}/${MANIFEST_FILE}`;
const TABS = `${DOC_DIR}/${TABS_DIR}/`;
const BIN = `${TABS}${DELETED_DIR}/`;

/** What the site has of the files that change; `null`: a file that is there and was not read. */
export type FilesThere = ReadonlyMap<string, Uint8Array | null>;

const tabOf = (path: string): string | null => (path.startsWith(TABS) && !path.startsWith(BIN) && path.endsWith('.json') ? path.slice(TABS.length, -'.json'.length) : null);
const manifestOf = (bytes: Uint8Array | null | undefined): Partial<Manifest> => (jsonOf(bytes ?? undefined) ?? {}) as Partial<Manifest>;

interface Piece {
  path: string;
  bytes: Uint8Array | null;
  /** Another file than the one the site ends with. */
  between?: true;
}

export function splitDoc(there: FilesThere, files: ReadonlyMap<string, Uint8Array | null>, room: StoreSplitRequest['room']): StoreSplitResult {
  const [was, now] = [manifestOf(there.get(MANIFEST)), manifestOf(files.get(MANIFEST) ?? there.get(MANIFEST))];
  const [first, middle, last]: [Piece[], Piece[], Piece[]] = [[], [], []];
  for (const [path, bytes] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (path === MANIFEST) continue;
    const tab = tabOf(path);
    const isUnseen = tab !== null ? !was.tabs?.[tab] : path.startsWith(BIN);
    (!bytes || (tab === null && !isUnseen) ? middle : isUnseen ? first : last).push({ path, bytes });
  }
  const manifest = files.get(MANIFEST);
  if (manifest) middle.unshift({ path: MANIFEST, bytes: manifest });

  /** `memory`: what it needs there. `refused`: what the site counts, and refuses it by when it is alone. */
  const takes = ({ path, bytes }: Piece): { bytes: number; memory: number; refused: number } => {
    if (!bytes) return { bytes: 0, memory: 0, refused: 0 };
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    const file = { path, text, bytes: bytes.byteLength, isNew: !there.has(path) };
    const refused = (room.before ? docFileMemoryBefore : docFileMemoryRefused)(file);
    return { bytes: bytes.byteLength, memory: Math.max(docFileMemory(file), refused), refused };
  };
  let over: StoreSplitResult['over'];
  const parted = (pieces: readonly Piece[]): Piece[][] => {
    const out: Piece[][] = [[]];
    let [bytes, memory] = [0, 0];
    for (const piece of pieces) {
      const more = takes(piece);
      const fits = (b: number, m: number): boolean => b <= room.bytes && m <= (room.memory ?? Infinity);
      if (!fits(more.bytes, more.refused)) {
        const tab = tabOf(piece.path);
        over ??= { path: piece.path, label: (tab !== null && (now.tabs?.[tab]?.name ?? was.tabs?.[tab]?.name)) || piece.path };
      }
      // A file goes once in a request: a manifest and the one in its place until then are two.
      if (!fits(bytes + more.bytes, memory + more.memory) || out.at(-1)!.some(({ path }) => path === piece.path)) {
        if (out.at(-1)!.length) out.push([]);
        [bytes, memory] = [0, 0];
      }
      out.at(-1)!.push(piece);
      bytes += more.bytes;
      memory += more.memory;
    }
    return out.filter((one) => one.length);
  };

  let requests = parted([...first, ...middle, ...last]);
  const holder = requests.findIndex((one) => one.some(({ path }) => path === MANIFEST));
  const later = requests.slice(holder + 1).flat().filter(({ path, bytes }) => bytes && tabOf(path) !== null && was.tabs?.[tabOf(path)!]);
  const dropped = manifest ? Object.entries(was.visuals ?? {}).filter(([id]) => !now.visuals?.[id]) : [];
  /** Those a tab shows until its new words are there. */
  const shown = later.length ? dropped.filter(([id]) => last.some(({ path }) => {
    const before = there.get(path);
    return before === null || (before !== undefined && Buffer.from(before).includes(id));
  })) : [];
  if (shown.length) {
    const between: Piece = { path: MANIFEST, bytes: bytesOf({ ...now, visuals: { ...Object.fromEntries(shown), ...now.visuals } }), between: true };
    requests = parted([...first, between, ...middle.slice(1), ...last, middle[0]!]);
  }
  return {
    requests: requests.map((one) => one.map(({ path, bytes, between }) => (between ? { path, content: Buffer.from(bytes!).toString('base64') } : { path }))),
    ...(over ? { over } : {}),
  };
}

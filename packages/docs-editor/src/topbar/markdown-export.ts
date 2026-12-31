/**
 * Saving a doc as Markdown: its pictures go beside the text in a zip, and where that file can't be made or saved, the
 * text goes alone. The host makes the whole file; a host that takes no pictures along answers the text as it is.
 */
import { downloadCancelled, type SaveRefusal, saveRefusal } from '@openartifactsai/editor-kit';

/** Refusals of the doc, the person or the moment, not of the pictures. */
const REFUSED = new Set(['not_writer', 'not_granted', 'no_node', 'no_tab', 'not_found', 'not_a_doc', 'rate_limited']);
/** Refusals of the file that a smaller one, or one of another kind, may pass. */
const FILE_REFUSED: ReadonlySet<SaveRefusal> = new Set<SaveRefusal>(['too_large', 'rejected_extension', 'extension_not_enabled', 'not_saved']);

const END = 22;
const LONGEST_COMMENT = 0xffff;

/** How many files a zip holds, from the record it ends with; null for what is no zip. */
export function filesInZip(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = bytes.length - END; at >= Math.max(0, bytes.length - END - LONGEST_COMMENT); at--) {
    if (view.getUint32(at, true) === 0x06054b50) return view.getUint16(at + 10, true);
  }
  return null;
}

const mayMakeWithout = (error: unknown): boolean =>
  !downloadCancelled(error) && !(error && typeof error === 'object' && 'code' in error && REFUSED.has(String(error.code)));

const maySaveWithout = (error: unknown): boolean => !downloadCancelled(error) && FILE_REFUSED.has(saveRefusal(error));

export interface SavedMarkdown<F, S> {
  file: F;
  saved: S;
  /** How many files the zip holds; 0 for the text alone. */
  zipped: number;
}

/** `pictures` false: the person asked for one file. */
export async function saveMarkdown<F extends { mime: string; bytes: Uint8Array }, S>(
  make: (pictures: boolean) => Promise<F>,
  save: (file: F) => Promise<S>,
  pictures = true,
): Promise<SavedMarkdown<F, S>> {
  const alone = async () => {
    const file = await make(false);
    return { file, saved: await save(file), zipped: 0 };
  };
  if (!pictures) return alone();
  let file: F;
  try {
    file = await make(true);
  } catch (error) {
    if (mayMakeWithout(error)) return alone();
    throw error;
  }
  const zipped = file.mime === 'application/zip' ? (filesInZip(file.bytes) ?? 0) : 0;
  try {
    return { file, saved: await save(file), zipped };
  } catch (error) {
    if (zipped && maySaveWithout(error)) return alone();
    throw error;
  }
}

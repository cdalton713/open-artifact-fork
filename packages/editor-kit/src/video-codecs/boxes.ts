/** Reading the boxes an MP4 or QuickTime file is made of. */

const MOST_MOOV_BYTES = 16 * 1024 * 1024;
const MOST_TOP_BOXES = 64;

export interface Box {
  type: string;
  /** Where its content starts and ends in the view. */
  from: number;
  to: number;
}

export const typeAt = (view: DataView, at: number): string => String.fromCharCode(...[0, 1, 2, 3].map((index) => view.getUint8(at + index)));

/** The boxes laid end to end in `[from, to)`, up to the first that does not fit. */
export function boxesIn(view: DataView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    const size = view.getUint32(at);
    if (size < 8 || at + size > to) break;
    boxes.push({ type: typeAt(view, at + 4), from: at + 8, to: at + size });
    at += size;
  }
  return boxes;
}

/** The content of the file's `moov` box, among its first top-level boxes; null when there is none or it is huge. */
export async function readMoov(file: Blob): Promise<DataView | null> {
  let at = 0;
  for (let count = 0; count < MOST_TOP_BOXES && at + 8 <= file.size; count++) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let size = head.getUint32(0);
    let headSize = 8;
    if (size === 1) {
      if (head.byteLength < 16) return null;
      size = Number(head.getBigUint64(8));
      headSize = 16;
    } else if (size === 0) size = file.size - at;
    if (size < headSize) return null;
    if (typeAt(head, 4) === 'moov') {
      if (size > MOST_MOOV_BYTES) return null;
      return new DataView(await file.slice(at + headSize, at + size).arrayBuffer());
    }
    at += size;
  }
  return null;
}

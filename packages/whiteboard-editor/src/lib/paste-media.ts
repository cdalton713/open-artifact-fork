import { isUploadedBlobSource, ridesHost, type BoardElement, type ImageElement } from '@openartifactsai/whiteboard-core';

type Read = (url: string, options: RequestInit) => Promise<Response>;
type Availability = 'keep' | 'retry' | 'absent';

async function checkUpload(path: string, read: Read): Promise<Availability> {
  const relative = path.startsWith('/') ? path.slice(1) : path;
  for (const address of ['/' + relative, relative]) {
    try {
      const reply = await read(address, { credentials: 'same-origin' });
      void reply.body?.cancel().catch(() => {});
      if (reply.ok) return 'keep';
      if (address === relative && reply.status === 404) return 'absent';
    } catch {
      // Even a network failure on the first path leaves the other one to try.
    }
  }
  return 'retry';
}

interface UploadBatch {
  kept: BoardElement[];
  retry: ImageElement[];
  left: ImageElement[];
}

export async function inspectUploads(items: readonly BoardElement[], read: Read = fetch): Promise<UploadBatch> {
  const jobs = new Map<string, Promise<Availability>>();
  const inspect = (src?: string) => {
    if (!src || !isUploadedBlobSource(src)) return;
    const key = src.replace(/^\//, '');
    if (!jobs.has(key)) jobs.set(key, checkUpload(key, read));
    return jobs.get(key);
  };
  const states: Array<Array<Availability | undefined>> = await Promise.all(items.map(item => item.type === 'image' ? Promise.all([inspect(item.src), inspect(item.video)]) : []));
  const batch: UploadBatch = { kept: [], retry: [], left: [] };
  items.forEach((item, i) => {
    if (item.type === 'image' && states[i].includes('absent')) batch.left.push(item);
    else {
      batch.kept.push(item);
      if (item.type === 'image' && states[i].includes('retry')) batch.retry.push(item);
    }
  });
  return batch;
}

/** The file on the clipboard may stand in for the picture, but never for a whole scene. */
export function recoverableImage({ kept, left, retry }: UploadBatch, board: readonly BoardElement[]): ImageElement | undefined {
  if (left.length + retry.length !== 1) return;
  const image = left[0] ?? retry[0];
  if (image.video || kept.some(item => item !== image && !ridesHost(item))) return;
  if (retry.length && board.some(item => item.type === 'image' && item.src === image.src)) return;
  return image;
}

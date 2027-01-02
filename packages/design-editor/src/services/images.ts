import { afterParagraph, type TextDestination } from './insert-place.ts';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { unopenableFormat, unopenableNotice } from '../lib/host-paste.ts';
import { escapeAttribute } from '@openartifactsai/dc';
import { toast } from '@openartifactsai/ui';
import { roomForNotes } from '../lib/canvas-room.ts';
import { canAddNotes } from './canvas-room.ts';
import { imageFile } from './image-file.ts';
import { useView } from '../state/view.ts';
import { edit } from './commands.ts';
import { useDocument } from '../state/document.ts';
import { session } from './session.ts';
import { isLockedObject } from '@openartifactsai/design-core';
import { refuseLocked } from './locks.ts';
import { sizeInBoard, stackedSpot } from '../lib/drop-layout.ts';
import { inMediaQueue } from './media-queue.ts';
import { useVideoUploads } from './videos.ts';

/** How many of the images show their picture while they upload; the rest hold an empty box. */
const PREVIEWS = 6;
const STEP = 24;

function pictureFileName(type: string): string {
  const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/svg+xml' ? 'svg' : type.split('/')[1]?.toLowerCase().replace(/[^a-z0-9]/g, '');
  const name = crypto.randomUUID?.().split('-').join('').substring(0, 16)
    ?? Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
  return `${name}.${ext || 'png'}`;
}

const couldNotAdd = (error: unknown): void => {
  toast.add({ title: uiText('Couldn\u2019t add the image.'), description: error instanceof Error ? error.message : String(error) });
};

const descriptions = new WeakMap<File, string>();

/** Hold the clipboard description on the original file, even if encoding creates a new file. */
export function describeImage(file: File, description: string | undefined): File {
  if (description) descriptions.set(file, description);
  else descriptions.delete(file);
  return file;
}

/** Uploads dropped or pasted images and places them on the canvas or inside the target artboard. */
export async function placeImages(files: readonly File[], at: { x: number; y: number }, board?: string, paragraph?: TextDestination): Promise<void> {
  const { assets } = session();
  if (!assets) {
    toast.add({ title: uiText('Images cannot be added here'), description: uiText('This host does not accept uploads.') });
    return;
  }
  // Nothing is dropped into a locked artboard.
  if (board && isLockedObject(useDocument.getState().canvas.boards[board])) {
    refuseLocked();
    return;
  }
  // HEIC and TIFF pictures can't be drawn by the browser: they are named, not placed.
  const format = files.map(unopenableFormat).find((found) => found !== undefined);
  if (format) toast.add({ title: unopenableNotice(format) });
  const images = files.filter((file) => file.type.startsWith('image/') && !unopenableFormat(file));
  const canvas = useDocument.getState().canvas;
  const count = images.length;
  // An artboard whose file can't be read takes nothing, so nothing is uploaded for it.
  if (count && board && !useDocument.getState().boards[board]) {
    toast.add({ title: count > 1 ? uiText('Couldn\u2019t add these images.') : uiText('Couldn\u2019t add the image.') });
    return;
  }
  const allowed = board ? count : Math.min(count, roomForNotes(canvas));
  if (count && !allowed) {
    canAddNotes(canvas, count);
    return;
  }
  if (allowed < count) toast.add({ title: uiFormat`Placing ${allowed} of ${count} images. Delete some objects to make room for the rest.` });

  const read = await Promise.all(
    images.slice(0, allowed).map((file) =>
      inMediaQueue(() => imageFile(file)).then(
        (image) => ({ alt: descriptions.get(file), ...image }),
        (error: unknown) => {
          couldNotAdd(error);
          return null;
        },
      ),
    ),
  );
  const entry = board ? useDocument.getState().canvas.boards[board] : undefined;
  const stamp = Date.now();
  const view = useView.getState();
  const page = canvas.pages.length > 1 && view.page !== canvas.pages[0]?.id ? view.page : null;
  const pending = read.flatMap((image, index) => {
    if (!image) return [];
    let w: number, h: number, x: number, y: number;
    if (entry) {
      ({ w, h } = sizeInBoard(image.size, entry.w));
      ({ x, y } = stackedSpot({ x: at.x - entry.x, y: at.y - entry.y }, { w, h }, entry, index, read.length));
    } else {
      const scale = Math.min(1, 480 / Math.max(image.size.w, image.size.h));
      w = Math.max(1, Math.round(image.size.w * scale));
      h = Math.max(1, Math.round(image.size.h * scale));
      x = at.x + index * STEP;
      y = at.y + index * STEP;
    }
    const id = board ? `upload-${stamp}-${index}` : useDocument.getState().reserveUpload(uiText('New image'));
    const box = { id, x: x + (entry?.x ?? 0), y: y + (entry?.y ?? 0), w, h, ...(index < PREVIEWS ? { preview: URL.createObjectURL(image.file) } : {}) };
    return [{ ...image, box, place: { x, y } }];
  });
  useVideoUploads.setState({ boxes: [...useVideoUploads.getState().boxes, ...pending.map((image) => image.box)] });
  const active = new Set(pending.map(image => image.box.id));
  const finished = (box: { id: string; preview?: string }): void => {
    if (!active.delete(box.id)) return;
    if (!board) useDocument.getState().finishUpload(box.id, null);
    useVideoUploads.setState({ boxes: useVideoUploads.getState().boxes.filter((other) => other.id !== box.id) });
    if (box.preview) URL.revokeObjectURL(box.preview);
  };

  const siblings: string[] = [];
  try {
    for (const { alt, file, box, place } of pending) {
      try {
        const record = await assets.upload(file, { name: pictureFileName(file.type) });
        const doc = useDocument.getState();
        if (doc.readOnly) return;
        const target = board && doc.canvas.boards[board];
        if (board && (!target || isLockedObject(target))) {
          toast.add({ title: uiText('The artboard changed while the image uploaded. Add the image again.') });
          return;
        }
        if (board) {
          const position = paragraph ? '' : `position:absolute;left:${place.x}px;top:${place.y}px;`;
          const label = alt ? ` alt="${escapeAttribute(alt)}"` : '';
          const html = `<img src="${escapeAttribute(record.url)}"${label} style="${position}width:${box.w}px;height:${box.h}px;object-fit:contain">`;
          if (paragraph) siblings.push(html);
          else edit(board, { kind: 'insert', target: null, position: 'last-child', html }, { selectCreated: true });
        } else {
          const result = doc.finishUpload(box.id, {
            kind: 'image', x: Math.round(place.x), y: Math.round(place.y), text: '',
            src: record.url, ...(alt ? { alt } : {}), w: box.w, h: box.h, ...(page ? { page } : {}),
          });
          if (result === 'placed' && useView.getState().page === view.page) {
            view.select({ kind: 'objects', boards: [], notes: [box.id] });
          }
        }
      } catch (error) {
        couldNotAdd(error);
      } finally {
        finished(box);
      }
    }
    if (paragraph && siblings.length) {
      const html = siblings.join('\n');
      const where = afterParagraph(paragraph, html);
      if (where) edit(paragraph.board, { kind: 'insert', ...where, html }, { selectCreated: true });
      else toast.add({ title: uiText('The artboard changed while the image uploaded. Add the image again.') });
    }
  } finally {
    for (const { box } of pending) finished(box);
  }
}

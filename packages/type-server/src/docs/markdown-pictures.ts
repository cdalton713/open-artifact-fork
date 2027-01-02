/**
 * The pictures of a doc written as Markdown, in files beside it. A `blob/<id>` means nothing outside the doc's folder,
 * so each picture is a file under `images/`, named by what is in it: the same one twice in the doc is one file.
 * What can't be such a file (WebP, SVG, a cropped picture, a video) keeps its words in the text and is noted.
 */
import { type Atom, type Block, embedOf, type ExportContext, type ExportNote, ExportNotes, type ExportSource, hostedVideoOf, imageOf, isAtom, isVideoMime, noteEmbed, type RenderedVisual, walk } from '@openartifactsai/docs-core';
import { writeZip } from '../archive.ts';
import { blobIdOf } from './blobs.ts';
import { wordPreviews } from './visual-png.ts';

/** The kinds of picture every Markdown reader shows. */
const EXTENSION: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' };
const LEFT_OUT = 'left out so the file could be made';

export interface MarkdownPictures {
  /** Path → bytes, in the order the doc shows them. */
  files: Map<string, Uint8Array>;
  /** Where the text says each one is. */
  places: Required<Pick<ExportContext, 'picture' | 'drawing'>>;
  /** What is not among them, one for each place it stood. */
  notes: ExportNote[];
}

const uploaded = ({ atom, attrs = {} }: Atom) => atom === 'media' && typeof attrs.blob === 'string' && !hostedVideoOf(attrs);
const keyOf = ({ attrs = {} }: Atom) => JSON.stringify([attrs.blob, attrs.crop ?? null, attrs.dims ?? null, attrs.mime ?? null]);

/** `wanted` false: none of them, for a text to save on its own. A chart is drawn only where a browser may be started. */
export async function markdownPictures(source: ExportSource, wanted: boolean, allowBrowser: boolean): Promise<MarkdownPictures> {
  const files = new Map<string, Uint8Array>();
  const notes = new ExportNotes();
  const blocks = source.tabs.flatMap(tab => [...walk(tab.blocks)].map(({ block }) => block));

  const drawings = new Set<RenderedVisual>();
  for (const block of blocks) {
    const drawing = block.type === 'embed' ? embedOf(block, source).drawing : null;
    if (drawing) drawings.add(drawing);
  }
  const drawn = wanted && allowBrowser ? await wordPreviews(drawings, source.fonts.text) : new Map<RenderedVisual, Buffer>();

  const add = (kind: 'image' | 'chart', bytes: Uint8Array, extension: string) => {
    const path = `images/${kind}-${blobIdOf(bytes).slice(0, 16)}.${extension}`;
    files.set(path, bytes);
    return path;
  };
  /** A picture's file, or what to note when it has none. */
  const pictureFile = (item: Atom): { path: string } | { note: string } => {
    if (isVideoMime(item.attrs?.mime)) return { note: 'video (description only)' };
    if (!wanted) return { note: `image (${LEFT_OUT})` };
    if (!source.blob?.(String(item.attrs?.blob))) return { note: 'image (not available here)' };
    const image = imageOf(item, source);
    const extension = image && !image.crop ? EXTENSION[image.mime] : undefined;
    return image && extension ? { path: add('image', image.bytes, extension) } : { note: 'image (could not be converted)' };
  };

  const pictures = new Map<string, ReturnType<typeof pictureFile>>();
  const charts = new Map<RenderedVisual, string>();
  for (const block of blocks) {
    for (const item of block.inline ?? []) {
      if (!isAtom(item) || !uploaded(item)) continue;
      const key = keyOf(item);
      const file = pictures.get(key) ?? pictureFile(item);
      pictures.set(key, file);
      if ('note' in file) notes.add('kept_as_text', file.note);
    }
    if (block.type !== 'embed') continue;
    const { drawing } = embedOf(block, source);
    const png = drawing && drawn.get(drawing);
    if (png) charts.set(drawing, add('chart', png, 'png'));
    else if (drawing && !wanted) notes.add('kept_as_text', `embed snapshot (${LEFT_OUT})`);
    else noteEmbed(notes);
  }

  return {
    files,
    notes: notes.list(),
    places: {
      picture: item => {
        const file = pictures.get(keyOf(item));
        return file && 'path' in file ? file.path : null;
      },
      drawing: (block: Block) => {
        const { drawing } = embedOf(block, source);
        return (drawing && charts.get(drawing)) ?? null;
      },
    },
  };
}

/** The text and its pictures as one zip, the text first. */
export async function zipWithPictures(name: string, text: Buffer, files: ReadonlyMap<string, Uint8Array>): Promise<Buffer> {
  // A fixed time: the same doc makes the same file.
  const mtime = new Date(2000, 0, 1);
  const chunks: Buffer[] = [];
  await writeZip(
    [[name, text] as const, ...files].map(([path, data]) => ({ name: path, file: '', data, size: data.byteLength, mode: 0o644, mtime })),
    async chunk => {
      chunks.push(chunk);
    },
  );
  return Buffer.concat(chunks);
}

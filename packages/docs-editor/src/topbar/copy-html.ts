/**
 * Copy HTML: the open tab on the clipboard, for another site's editor. Offered on a site that lets the person export,
 * and on a shared snapshot whose owner allows copies; a page served on this computer never shows it, as nothing
 * elsewhere could load its pictures.
 *
 * Charts, diagrams, formulas, SVGs and crops need a bitmap at an address of its own. Someone who may add to the doc has
 * this browser draw them and adds them to its uploads (the same picture makes the same file, so copying again adds
 * nothing); a snapshot carries them already. Otherwise they are left out, or there as source when they are code, and the
 * person is told.
 */
import { assertMayExport, writeClipboard } from '@openartifactsai/editor-kit';
import { useExportAllowed } from '@openartifactsai/editor-kit/react';
import { type ArticlePicture, committed, drawnScale, type ExportSource, isAtom, isVideoMime, languageOf, linkAnchors, MADE_PICTURE_MAX, type RenderedVisual, renderVisual, walk } from '@openartifactsai/docs-core';
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { create } from 'zustand';
import { docClient } from '../app/doc-client.ts';
import { usePeopleNames } from '../app/people.ts';
import { maybeSession, session } from '../app/session.ts';
import { displayOf, getDocs } from '../app/store.ts';
import { mediaSrc } from '../editor/node-views.ts';
import { partOf } from '../images/actions.ts';
import { canAddImages, upload } from '../images/upload.ts';
import { visualId } from '../visuals/model.ts';
import { readVisual } from '../visuals/review.ts';
import { codeDrawnHere } from './drawn-export.ts';
import { readyToExport } from './export.ts';
import { type Copier, copyOf, type CopyPlace, copyNotes, COULDNT_COPY_HTML, HTML_COPIED, HTML_READY, type HtmlCopy, mayBeSnapshot, offersCopy, SHARE_MANIFEST, sharedPictureAddress, sharedPictures } from './html-copy.ts';
import { getTopBar, setTopBar } from './store.ts';

/** The busy state while the copy is made, as `exporting` holds it. */
export const COPYING = 'copy-html';

/** The bitmaps the snapshot this page shows carries, by key; null on any other page, or when it may not be copied. */
export const useSnapshot = create<{ pictures: ReadonlySet<string> | null }>(() => ({ pictures: null }));

const place = (): CopyPlace => ({ viewer: session().viewer, downloads: session().downloads, address: location });

/** Reads what the snapshot this page shows may give, where it may be one; any other page asks for nothing. */
export async function lookForSnapshot(): Promise<void> {
  if (!mayBeSnapshot(place())) return;
  try {
    const response = await fetch(SHARE_MANIFEST);
    if (response.ok) useSnapshot.setState({ pictures: sharedPictures(await response.json()) });
  } catch {
    // Not a snapshot, or not reachable: nothing to offer.
  }
}

/** Whether the person may copy the tab as HTML here. */
export const mayCopyHtml = (): boolean => !!maybeSession() && offersCopy(place(), useSnapshot.getState().pictures);

export function useMayCopyHtml(): boolean {
  useExportAllowed(maybeSession()?.downloads);
  useSnapshot();
  return mayCopyHtml();
}

const bytesAt = async (url: string): Promise<Uint8Array | null> => {
  const response = url ? await fetch(url).catch(() => null) : null;
  return response?.ok ? new Uint8Array(await response.arrayBuffer()) : null;
};

/** `items`, each looked up once, with what `read` answers for it (null when it fails). */
async function lookUp<T>(items: Iterable<string>, read: (item: string) => Promise<T | null>): Promise<Map<string, T | null>> {
  return new Map(await Promise.all([...new Set(items)].map(async item => [item, await read(item).catch(() => null)] as const)));
}

/** The tab as it reads now, with its pictures and published charts: what the server reads for an export. */
async function sourceOf(tabId: string): Promise<ExportSource> {
  const { project, me } = getDocs();
  const { sync } = await docClient().tab(tabId);
  const name = project?.files.find(file => file.id === tabId)?.name ?? '';
  const { tabs, anchors } = linkAnchors([{ id: tabId, name, blocks: committed(sync.shadow).blocks }]);
  const uploads: string[] = [];
  const charts: string[] = [];
  for (const { block } of walk(tabs[0]!.blocks)) {
    if (block.type === 'embed' && visualId(block.attrs?.ref)) charts.push(String(block.attrs?.ref));
    for (const item of block.inline ?? []) if (isAtom(item) && item.atom === 'media' && typeof item.attrs?.blob === 'string' && !isVideoMime(item.attrs.mime)) uploads.push(item.attrs.blob);
  }
  const [blobs, visuals] = await Promise.all([
    lookUp(uploads, ref => bytesAt(mediaSrc({ blob: ref }))),
    lookUp(charts, async (ref): Promise<RenderedVisual | null> => {
      const { pub, visual } = await readVisual(visualId(ref)!);
      return pub >= 1 && visual ? renderVisual(visual) : null;
    }),
  ]);
  const { headingFont, textFont, theme } = displayOf(project?.display);
  return {
    title: project?.name ?? '',
    rev: sync.shadow.rev,
    paper: 'a4',
    tabs,
    anchors,
    enums: Object.fromEntries((project?.enums ?? []).map(({ id, options }) => [id, options.map(option => option.name)])),
    names: { ...usePeopleNames.getState().names, ...(me ? { [me.id]: me.name } : {}) },
    blob: ref => blobs.get(ref) ?? null,
    visual: ref => visuals.get(ref) ?? null,
    refs: Object.fromEntries((project?.files ?? []).map(file => [`file/${file.id}`, file.name])),
    fonts: { headings: headingFont, text: textFont },
    theme,
    language: languageOf(tabs),
  };
}

type ExportKit = typeof import('@openartifactsai/export-kit');
let kit: Promise<ExportKit> | null = null;

async function pngOf({ source, crop, w, h }: ArticlePicture): Promise<Blob> {
  if (source.kind === 'blob') return partOf(mediaSrc({ blob: source.ref }), crop ?? null, 'image/png', MADE_PICTURE_MAX);
  if (source.kind !== 'svg') throw new Error('Not a drawing.');
  if (crop) return partOf(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.svg)}`, crop, 'image/png', Infinity, drawnScale(w, h));
  const { rasterize } = await (kit ??= import('@openartifactsai/export-kit'));
  return rasterize(source.svg, w, h, { background: '#ffffff', scale: drawnScale(w, h) });
}

/** Makes the pictures one after another and adds them to the doc's uploads: each one's address, by key. */
async function uploadPictures(pictures: readonly ArticlePicture[], png: (picture: ArticlePicture) => Promise<Blob>): Promise<Map<string, string>> {
  const added = new Map<string, string>();
  const sending: Promise<void>[] = [];
  for (const picture of pictures) {
    const made = await png(picture).catch(() => null);
    if (!made) continue;
    const file = new File([made], `${picture.key}.png`, { type: 'image/png' });
    sending.push(upload(file).then(({ url }) => void added.set(picture.key, new URL(url, location.href).href), () => undefined));
  }
  await Promise.all(sending);
  return added;
}

const copier = (): Copier => (useSnapshot.getState().pictures ? 'snapshot' : canAddImages() ? 'editor' : 'reader');

async function makeCopy(tabId: string): Promise<HtmlCopy> {
  const { pictures: shared } = useSnapshot.getState();
  if (!shared) await assertMayExport(session().downloads);
  if (!(await readyToExport(tabId))) throw new Error(uiText('Save your pending changes before copying.'));
  const uploads = !shared && canAddImages();
  let drawn: Awaited<ReturnType<typeof codeDrawnHere>> = new Map();
  const pngBy = async (picture: ArticlePicture): Promise<Blob> => {
    const drawing = drawn.get(picture.key);
    return typeof drawing === 'object' && drawing.png ? drawing.png : pngOf(picture);
  };
  return copyOf(await sourceOf(tabId), location.href, {
    // A snapshot has the bitmaps, not how large they are shown; and a source that can't be drawn is no loss to tell of.
    draw: async (page, keys) => (drawn = await codeDrawnHere(page, keys, uploads)),
    make: async pictures => {
      if (shared) return new Map(pictures.flatMap(({ key }) => (shared.has(key) ? [[key, sharedPictureAddress(key, location.href)]] : [])));
      return uploads ? uploadPictures(pictures, pngBy) : new Map();
    },
  });
}

const blobOf = (type: string, text: string): Blob => new Blob([text], { type });

const sayCopied = (copy: HtmlCopy): void => void toast.add({ title: HTML_COPIED, description: copyNotes(copy, copier()) });

const sayFailed = (error: unknown): void => void toast.add({ title: COULDNT_COPY_HTML, description: error instanceof Error && error.message ? error.message : uiText('Try again in a moment.'), type: 'error' });

/** The copy is made but the press it came from no longer counts: one more press writes it, with nothing left to wait for. */
function offerCopy(copy: HtmlCopy): void {
  toast.add({
    ...HTML_READY,
    timeout: 0,
    actionProps: {
      children: uiText('Copy'),
      onClick: () => void writeClipboard({ 'text/html': blobOf('text/html', copy.html), 'text/plain': blobOf('text/plain', copy.text) }, session().shell).then(() => sayCopied(copy), sayFailed),
    },
  });
}

/** Copies the open tab as HTML and as plain text; resolves `null` when the person has to press once more. */
export async function copyHtml(): Promise<boolean | null> {
  const { activeTab } = getDocs();
  if (!activeTab || getTopBar().exporting || !mayCopyHtml()) return false;
  setTopBar({ exporting: COPYING });
  const making = makeCopy(activeTab);
  const items = { 'text/html': making.then(copy => blobOf('text/html', copy.html)), 'text/plain': making.then(copy => blobOf('text/plain', copy.text)) };
  // A browser that refuses the press stops reading them; why the copy itself failed is said below.
  for (const item of Object.values(items)) item.catch(() => undefined);
  try {
    // Handed over during the press, while they are still being made: that is what the browser allows.
    const written = await writeClipboard(items, session().shell).then(() => true, () => false);
    const copy = await making;
    if (written) sayCopied(copy);
    else offerCopy(copy);
    return written ? true : null;
  } catch (error) {
    sayFailed(error);
    return false;
  } finally {
    setTopBar({ exporting: null });
  }
}

/** A widget (a chart, a diagram) as a PNG: copied to the clipboard or offered as a file. */
import { announce, assertMayExport, saveFile } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { session } from '../app/session.ts';
import { offerImageDownload } from '../images/actions.ts';
import { type PictureNoun, type WidgetNoun, widgetPictureName } from './noun.ts';
import type { DrawnPicture } from './view.ts';

/** Whether this page may put a picture on the clipboard. */
export function canCopyImages(): boolean {
  if (typeof ClipboardItem !== 'function' || typeof navigator.clipboard?.write !== 'function') return false;
  const policy = (document as Document & { featurePolicy?: { allowsFeature(feature: string): boolean } }).featurePolicy;
  return policy?.allowsFeature('clipboard-write') !== false;
}

type ExportKit = typeof import('@openartifactsai/export-kit');
let kit: Promise<ExportKit> | null = null;

/** The drawing's pixels, on white as the page shows it. */
async function pngOf(picture: DrawnPicture): Promise<Blob> {
  const { rasterize } = await (kit ??= import('@openartifactsai/export-kit'));
  return rasterize(picture.svg, picture.width, picture.height, { background: '#ffffff' });
}

const cantBeImage = (noun: WidgetNoun) => (noun === 'chart' ? uiText('This chart can’t be turned into an image.') : uiText('This widget can’t be turned into an image.'));

export function copyWidgetPicture(picture: DrawnPicture | null, noun: WidgetNoun): void {
  if (!picture) {
    toast.add({ title: cantBeImage(noun), type: 'error' });
    return;
  }
  void copyPng(pngOf(picture));
}

/** Hand over the promise during the click, while the browser still allows a write. */
export async function copyPng(png: Promise<Blob>): Promise<void> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    announce(uiText('Image copied'));
  } catch {
    toast.add({ title: uiText('Couldn’t copy the image. Try again.'), type: 'error' });
  }
}

async function saveImage(name: string, data: Blob): Promise<void> {
  const { downloads } = session();
  await assertMayExport(downloads);
  await saveFile(downloads, name, data);
}

export function downloadWidgetPicture(picture: DrawnPicture | null, noun: WidgetNoun, tabName: string | undefined): void {
  if (!picture) {
    toast.add({ title: cantBeImage(noun), type: 'error' });
    return;
  }
  savePicture(() => pngOf(picture), noun, tabName);
}

/** Offers what `make` draws as a file named after the tab and what the picture is of. */
export function savePicture(make: () => Promise<Blob>, noun: PictureNoun, tabName: string | undefined): void {
  void offerImageDownload(async () => ({ name: widgetPictureName(tabName, noun), blob: await make() }), saveImage);
}

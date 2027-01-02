/**
 * Reading the files a deck shows (uploads, design-system files, fonts) for
 * an export, once each: as blobs, as `data:` URLs, or as pictures an office
 * app accepts (PNG, JPEG, GIF).
 */

import { DrawingPictures } from '@openartifactsai/editor-kit';
import { blobToDataUrl, canvasBlob, decodePicture } from '@openartifactsai/export-kit';
import { artifactFile, notePictureType, svgPicture } from '../../lib/svg-files.ts';
import { drawingPicture } from './drawing-picture.ts';
import { fetchRetrying } from './retrying-fetch.ts';

/** The size in bytes a `data:` URL decodes to (about). */
export function dataUrlBytes(url: string): number {
  const comma = url.indexOf(',');
  const body = comma < 0 ? url : url.slice(comma + 1);
  return /;base64,/.test(url.slice(0, comma + 1)) ? Math.floor((body.length * 3) / 4) : body.length;
}

/** A picture ready for a PPTX package. */
export interface OfficePicture {
  data: Uint8Array;
  type: 'png' | 'jpeg' | 'gif';
  width: number;
  height: number;
  /** The drawing the picture was made from, when PowerPoint can draw it too: an SVG file. */
  vector?: Uint8Array;
}

export interface PictureSize {
  width: number;
  height: number;
}

/** Fetches and converts the files an export needs, caching each by address. */
export class AssetCache {
  private readonly files = new Map<string, Promise<Blob | null>>();
  private readonly blobs = new Map<string, Promise<Blob | null>>();
  private readonly urls = new Map<string, Promise<string | null>>();
  private readonly sizes = new Map<string, Promise<PictureSize | null>>();
  private readonly pictures = new Map<string, Promise<OfficePicture | null>>();
  private readonly paints = new Map<string, Promise<'ok' | 'missing' | 'format'>>();

  private readonly drawings = new DrawingPictures({
    address: (name, drawing) => artifactFile(name, drawing, document.baseURI),
    read: async (address) => {
      const picture = await this.file(address);
      return picture?.type.startsWith('image/') ? blobToDataUrl(picture) : null;
    },
  });

  private readonly resolveSrc: (src: string) => string;

  constructor(resolveSrc: (src: string) => string = (src) => src) {
    this.resolveSrc = resolveSrc;
  }

  /** The absolute address of a reference (`/_blob/…`, `project/ds/…`, a URL). */
  url(src: string): string {
    const resolved = src.startsWith('data:') || src.startsWith('blob:') ? src : this.resolveSrc(src);
    try {
      return new URL(resolved, document.baseURI).href;
    } catch {
      return resolved;
    }
  }

  /** The file at an address as it is stored. */
  private file(url: string): Promise<Blob | null> {
    let pending = this.files.get(url);
    if (!pending) {
      pending = fetchRetrying(url, { credentials: 'same-origin' })
        .then((response) => (response.ok ? response.blob() : null))
        .catch(() => null);
      this.files.set(url, pending);
    }
    return pending;
  }

  /**
   * The file behind a reference, or null when it cannot be read (missing,
   * cross-origin). An SVG comes with the artifact's pictures it names written
   * in, all but the ones that cannot be read.
   */
  blob(src: string): Promise<Blob | null> {
    const url = this.url(src);
    let pending = this.blobs.get(url);
    if (!pending) {
      pending = this.file(url).then(async (file) => {
        if (file) notePictureType(url, file.type);
        if (!file?.type.startsWith('image/svg+xml')) return file;
        const text = await file.text();
        const { svg } = await this.drawings.fill(text, url);
        return svg !== text ? new Blob([svg], { type: file.type }) : file;
      });
      this.blobs.set(url, pending);
    }
    return pending;
  }

  /** Check decoding as well as the media type. An HTML error page can have status 200. */
  textPicture(src: string): Promise<'ok' | 'missing' | 'format'> {
    const url = this.url(src);
    let check = this.paints.get(url);
    if (!check) {
      check = this.blob(url).then(async (blob): Promise<'ok' | 'missing' | 'format'> => {
        if (!blob) return 'missing';
        if (!/^image\/(png|jpeg|gif|webp|avif|svg\+xml)(?:;|$)/i.test(blob.type)) return 'format';
        return (await this.size(src)) ? 'ok' : 'missing';
      }).catch(() => 'missing' as const);
      this.paints.set(url, check);
    }
    return check;
  }

  /** A picture's own size, px; null when it cannot be read or decoded. */
  size(src: string): Promise<PictureSize | null> {
    const url = this.url(src);
    let pending = this.sizes.get(url);
    if (!pending) {
      pending = this.blob(url).then(async (blob) => {
        const picture = blob && (await decodePicture(blob));
        if (!picture) return null;
        const { width, height } = picture;
        if ('close' in picture) picture.close();
        return { width, height };
      }).catch(() => null);
      this.sizes.set(url, pending);
    }
    return pending;
  }

  /** The file as a `data:` URL, or null. */
  dataUrl(src: string): Promise<string | null> {
    if (src.startsWith('data:')) return svgPicture(src) ? this.inlineDrawing(src) : Promise.resolve(src);
    const url = this.url(src);
    let pending = this.urls.get(url);
    if (!pending) {
      pending = this.blob(url).then((blob) => (blob ? blobToDataUrl(blob).catch(() => null) : null));
      this.urls.set(url, pending);
    }
    return pending;
  }

  /** A drawing written into the slide: as it is, unless it names pictures of the artifact. */
  private async inlineDrawing(src: string): Promise<string> {
    const [stored, filled] = await Promise.all([this.file(this.url(src)), this.blob(src)]);
    return filled && filled !== stored ? blobToDataUrl(filled).catch(() => src) : src;
  }

  /**
   * The file as a picture PowerPoint reads: PNG, JPEG and GIF as they are,
   * anything else (WebP, AVIF, SVG) redrawn as PNG.
   */
  picture(src: string): Promise<OfficePicture | null> {
    const url = this.url(src);
    let pending = this.pictures.get(url);
    if (!pending) {
      pending = this.blob(url).then(async (blob) => {
        if (!blob) return null;
        if (blob.type.startsWith('image/svg+xml')) return drawingPicture(blob);
        const bitmap = await decodePicture(blob);
        if (!bitmap) return null;
        const { width, height } = bitmap;
        const type = /image\/(png|jpeg|jpg|gif)/.exec(blob.type)?.[1];
        if (type) {
          if ('close' in bitmap) bitmap.close();
          return { data: new Uint8Array(await blob.arrayBuffer()), type: type === 'jpg' ? 'jpeg' : (type as OfficePicture['type']), width, height };
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        if ('close' in bitmap) bitmap.close();
        const png = await canvasBlob(canvas, 'image/png');
        return png ? { data: new Uint8Array(await png.arrayBuffer()), type: 'png', width, height } : null;
      });
      this.pictures.set(url, pending);
    }
    return pending;
  }
}

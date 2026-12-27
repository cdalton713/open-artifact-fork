/**
 * Pictures made in the person's Chrome: a chart or drawing as pixels, for a screenshot or a Word reader that needs a
 * bitmap, and the pictures of an article in the types and sizes a service takes.
 */
import { type DocFont, drawnScale, imageInfo, MADE_PICTURE_MAX, type PictureCrop, type RenderedVisual, standaloneSvg } from '@openartifactsai/docs-core';
import type { ArticlePictureLimits } from '@openartifactsai/protocol/send';
import { findChrome, launchChrome, oneAtATime, type Page, within } from './chrome.ts';

const IMAGE_PAGE = 'data:text/html,' + encodeURIComponent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">`);

/** Only the renderer's SVG travels into the browser, as an image. It never becomes part of the page. */
async function pngIn(page: Page, drawing: RenderedVisual, { font, scale = 1 }: { font?: DocFont; scale?: number } = {}): Promise<Buffer> {
  const width = Math.ceil(drawing.width * scale);
  const height = Math.ceil(drawing.height * scale);
  if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 17_000_000)) throw new Error('The drawing is too large for a screenshot.');
  const data = Buffer.from(standaloneSvg(drawing.svg, font)).toString('base64');
  const image = await page.evaluate<string>(`(async () => {
    const image = new Image();
    image.src = 'data:image/svg+xml;base64,${data}';
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = ${width};
    canvas.height = ${height};
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  })()`);
  const prefix = 'data:image/png;base64,';
  if (!image.startsWith(prefix)) throw new Error('Chrome could not draw the image.');
  return Buffer.from(image.slice(prefix.length), 'base64');
}

/** Reuse the same tab for a whole file. */
function drawInChrome<T>(run: (page: Page) => Promise<T>, ms = 60_000): Promise<T> {
  return oneAtATime(async () => {
    const chrome = findChrome();
    if (!chrome) throw new Error('Drawing a PNG requires Chrome or Chromium.');
    const browser = await launchChrome(chrome);
    try {
      const page = await browser.page();
      await page.navigate(IMAGE_PAGE);
      return await within(run(page), ms, 'drawing images');
    } finally {
      await browser.close();
    }
  });
}

export function visualPng(drawing: RenderedVisual): Promise<Buffer> {
  return drawInChrome(page => pngIn(page, drawing));
}

/**
 * What a reader of Word files that takes no SVG shows, sharp when printed or opened large. The SVG still travels in the
 * file when this machine cannot make a PNG.
 */
export async function wordPreviews(drawings: ReadonlySet<RenderedVisual>, font?: DocFont): Promise<Map<RenderedVisual, Buffer>> {
  const pictures = new Map<RenderedVisual, Buffer>();
  if (drawings.size) {
    await drawInChrome(async page => {
      for (const drawing of drawings) {
        const png = await pngIn(page, drawing, { ...(font ? { font } : {}), scale: drawnScale(drawing.width, drawing.height) }).catch(() => null);
        if (png) pictures.set(drawing, png);
      }
    }).catch(() => undefined);
  }
  return pictures;
}

// ---- the pictures of an article -------------------------------------------------------------------------------------

/** A picture to fit to a service's limits. */
export interface PictureSource {
  bytes: Uint8Array;
  mime: string;
  crop?: PictureCrop;
  /** An SVG's own size, which its file may not say; a bitmap's is read from the file. */
  w: number;
  h: number;
}

export interface FittedPicture {
  bytes: Buffer;
  mime: string;
  /** Pixels. */
  w: number;
  h: number;
}

const FIT_MS = 120_000;
/** JPEG qualities, tried in turn while the file is too large. */
const JPEG_QUALITIES = [0.92, 0.85, 0.78, 0.7, 0.6];
/** A picture still too large at this many pixels across is left out. */
const SMALLEST_SIDE = 240;

/** The picture as it is, when the service takes it: no Chrome is needed for it. */
function asItIs(picture: PictureSource, limits: ArticlePictureLimits): FittedPicture | null {
  if (picture.crop || picture.mime === 'image/svg+xml' || !limits.types.includes(picture.mime)) return null;
  if (limits.maxBytes !== undefined && picture.bytes.length > limits.maxBytes) return null;
  const info = imageInfo(picture.bytes);
  if (!info || (limits.maxWidth !== undefined && (!info.width || info.width > limits.maxWidth))) return null;
  return { bytes: Buffer.from(picture.bytes), mime: picture.mime, w: info.width ?? picture.w, h: info.height ?? picture.h };
}

/**
 * Runs in the page. A bitmap keeps its pixels (never more of them), within the longest side, and an SVG gets as many as
 * `drawnScale` says. Over the size limit a PNG becomes a JPEG of falling quality, then smaller until it fits: fewer
 * pixels would blur small words more. The ground is white: a JPEG has no see-through part, and the article's page is white.
 */
const FIT_IN_PAGE = `async (job) => {
  const image = new Image();
  image.src = 'data:' + job.mime + ';base64,' + job.data;
  await image.decode();
  const whole = job.svg ? { w: job.w * job.scale, h: job.h * job.scale } : { w: image.naturalWidth, h: image.naturalHeight };
  const crop = job.crop || { x: 0, y: 0, w: 1, h: 1 };
  const own = { w: whole.w * crop.w, h: whole.h * crop.h };
  if (!(own.w >= 1 && own.h >= 1)) return null;
  const largest = Math.min(1, job.longest ? job.longest / Math.max(own.w, own.h) : 1, job.maxWidth ? job.maxWidth / own.w : 1);
  const canvas = document.createElement('canvas');
  const draw = (fit) => {
    canvas.width = Math.max(1, Math.round(own.w * fit));
    canvas.height = Math.max(1, Math.round(own.h * fit));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const w = canvas.width / crop.w, h = canvas.height / crop.h;
    ctx.drawImage(image, -crop.x * w, -crop.y * h, w, h);
  };
  const encode = (type, quality) => new Promise(done => canvas.toBlob(done, type, quality));
  const fits = blob => blob && (!job.maxBytes || blob.size <= job.maxBytes);
  const answer = async blob => {
    const url = await new Promise((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = () => fail(reader.error);
      reader.readAsDataURL(blob);
    });
    return { mime: blob.type, data: url.slice(url.indexOf(',') + 1), w: canvas.width, h: canvas.height };
  };
  const png = job.types.includes('image/png');
  const jpeg = job.types.includes('image/jpeg');
  let fit = largest;
  if (png && !(jpeg && job.mime === 'image/jpeg')) {
    draw(fit);
    const blob = await encode('image/png');
    if (fits(blob)) return answer(blob);
  }
  for (let round = 0; round < 12; round++) {
    draw(fit);
    if (round && Math.max(canvas.width, canvas.height) < job.smallest) return null;
    if (jpeg) {
      for (const quality of job.qualities) {
        const blob = await encode('image/jpeg', quality);
        if (fits(blob)) return answer(blob);
      }
    } else if (png) {
      const blob = await encode('image/png');
      if (fits(blob)) return answer(blob);
    } else return null;
    fit *= 0.75;
  }
  return null;
}`;

async function fitIn(page: Page, picture: PictureSource, limits: ArticlePictureLimits): Promise<FittedPicture | null> {
  const job = {
    mime: picture.mime,
    data: Buffer.from(picture.bytes).toString('base64'),
    svg: picture.mime === 'image/svg+xml',
    w: picture.w,
    h: picture.h,
    crop: picture.crop ?? null,
    types: limits.types,
    maxBytes: limits.maxBytes ?? 0,
    maxWidth: limits.maxWidth ?? 0,
    scale: drawnScale(picture.w * (picture.crop?.w ?? 1), picture.h * (picture.crop?.h ?? 1)),
    longest: picture.mime === 'image/svg+xml' ? 0 : MADE_PICTURE_MAX,
    smallest: SMALLEST_SIDE,
    qualities: JPEG_QUALITIES,
  };
  const made = await page.evaluate<{ mime: string; data: string; w: number; h: number } | null>(`(${FIT_IN_PAGE})(${JSON.stringify(job)})`);
  // A browser that can't write a type answers with a PNG instead.
  return made && limits.types.includes(made.mime) ? { bytes: Buffer.from(made.data, 'base64'), mime: made.mime, w: made.w, h: made.h } : null;
}

/**
 * Each picture as the service takes it, in order; null for one that can't be made (no Chrome here, or it would not fit
 * however small). A picture that already fits is passed on untouched, and Chrome starts only when one does not: one
 * tab makes them all, and what it made before it failed is kept.
 */
export async function fitPictures(pictures: readonly PictureSource[], limits: ArticlePictureLimits, allowBrowser = true): Promise<(FittedPicture | null)[]> {
  const fitted = pictures.map(picture => asItIs(picture, limits));
  if (allowBrowser && fitted.includes(null) && findChrome()) {
    await drawInChrome(async page => {
      for (const [index, picture] of pictures.entries()) fitted[index] ??= await fitIn(page, picture, limits).catch(() => null);
    }, FIT_MS).catch(() => undefined);
  }
  return fitted;
}

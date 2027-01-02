/**
 * Loads the deck's typefaces (`deck.json` `faces`) into a document: Google
 * Fonts stylesheets as `<link>`s, uploaded or installed files as
 * `@font-face` rules. Idempotent per document; faces that leave the index are
 * removed.
 */

import { drawnFontFiles, faceOrigin, type DeckFace, type DrawnFontFile } from '@openartifactsai/slides-core';
import { watchFonts, type FontRequest } from './recover-fonts.ts';

const MARK = 'data-open-artifacts-face';

/** CSS string literal. */
function quote(text: string): string {
  return `"${text.replace(/["\\]/g, '\\$&')}"`;
}

/** The `@font-face` rule of a face backed by a file (optional descriptors, and the name a reader who has the font knows it by). */
export function fontFaceRule(face: DeckFace, url: string, variant?: Omit<DrawnFontFile, 'src'>): string {
  const extra: string[] = [];
  if (variant?.weight !== undefined) extra.push(`font-weight:${variant.weight}`);
  if (variant?.style) extra.push(`font-style:${variant.style}`);
  if (variant?.stretch) extra.push(`font-stretch:${variant.stretch}`);
  if (variant?.unicodeRange) extra.push(`unicode-range:${variant.unicodeRange}`);
  const source = `${variant?.local ? `local(${quote(variant.local)}),` : ''}url(${quote(url)})`;
  return `@font-face{font-family:${quote(face.family)};src:${source};${extra.length ? `${extra.join(';')};` : ''}font-display:swap}`;
}

/** The rule for a page that travels: it always draws the file it brings, whatever the reader has installed. */
export function travellingFaceRule(face: DeckFace, url: string, { weight, style, stretch, unicodeRange }: DrawnFontFile): string {
  return fontFaceRule(face, url, { weight, stretch, unicodeRange, ...(style === 'normal' ? {} : { style }) });
}

/** What the browser is told of a font file besides where it is. */
export function fontDescriptors({ weight, style, stretch, unicodeRange }: DrawnFontFile): FontFaceDescriptors {
  return {
    ...(weight !== undefined ? { weight: String(weight) } : {}),
    ...(style ? { style } : {}),
    ...(stretch ? { stretch } : {}),
    ...(unicodeRange ? { unicodeRange } : {}),
  };
}

/** Brings a document's face elements in line with the deck's faces. */
export function syncDeckFonts(faces: Readonly<Record<string, DeckFace>>, resolveSrc: (src: string) => string, doc: Document = document): void {
  const requests = new Map<string, FontRequest>();
  const wanted = new Map<string, () => HTMLElement>();
  for (const [key, face] of Object.entries(faces)) {
    if (faceOrigin(face) === 'link') {
      const href = face.href!;
      const id = JSON.stringify([key, face.family, href]);
      requests.set(id, { family: face.family, url: href, sheet: true });
      wanted.set(id, () => {
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        return link;
      });
    } else {
      for (const file of drawnFontFiles(face)) {
        const url = resolveSrc(file.src);
        const id = JSON.stringify([key, face.family, url, file.weight, file.style, file.stretch, file.unicodeRange, file.local]);
        requests.set(id, { family: face.family, url, sheet: false, descriptors: fontDescriptors(file) });
        wanted.set(id, () => {
          const style = doc.createElement('style');
          style.textContent = fontFaceRule(face, url, file);
          return style;
        });
      }
    }
  }
  for (const el of Array.from(doc.head.querySelectorAll<HTMLElement>(`[${MARK}]`))) {
    const id = el.getAttribute(MARK)!;
    if (wanted.has(id)) wanted.delete(id);
    else el.remove();
  }
  for (const [id, make] of wanted) {
    const el = make();
    el.setAttribute(MARK, id);
    doc.head.appendChild(el);
  }
  watchFonts(doc, requests);
}

/** The families of the faces still loading, unquoted, each once. */
export function lateFontFamilies(faces: Iterable<{ family: string; status: string }>): string[] {
  const late = [...faces].filter((face) => face.status === 'loading').map((face) => face.family.replace(/^\s*["']|["']\s*$/g, '').trim());
  return [...new Set(late)].filter(Boolean);
}

/**
 * Resolves once the document's fonts finished loading, or after `timeout` ms
 * with the families still loading then (empty when all are in).
 */
export async function fontsReady(doc: Document = document, timeout = 4000): Promise<string[]> {
  const fonts = doc.fonts;
  if (!fonts) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), timeout);
  });
  const settled = await Promise.race([fonts.ready.then(() => 'ready' as const), late]).finally(() => clearTimeout(timer));
  return settled === 'ready' ? [] : lateFontFamilies(fonts);
}

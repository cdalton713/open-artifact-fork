/**
 * The deck's typefaces as self-contained CSS for exports.
 *
 * Pictures of slides are drawn from serialized markup, which cannot load
 * fonts from the network, and an HTML export should open offline; so every
 * face is inlined as `@font-face` rules with `data:` URLs. Google Fonts
 * stylesheets are split by `unicode-range`; only the blocks covering
 * characters the deck uses are kept.
 */

import { blockUnicodeRange, cssUrls, fontFaceBlocks, parseUnicodeRange, rangeCovers } from '@openartifactsai/export-kit';
import { cellPictures, drawnFontFiles, faceOrigin, nodeText, typedMarkerSigns, type DeckFace, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { travellingFaceRule } from '../../render/fonts.ts';
import { dataUrlBytes, type AssetCache } from './assets.ts';
import { googleFamily } from './font-embedding.ts';
import { fetchRetrying } from './retrying-fetch.ts';

/** Inlined font CSS and what could not be inlined. */
export interface FontBundle {
  /** `@font-face` rules with `data:` URLs. */
  css: string;
  /** Google Fonts stylesheets left to link (over budget or unreadable). */
  links: string[];
  /** Families that are missing from {@link css}. */
  missing: string[];
  /** The families, as Google Fonts calls them, whose files are in {@link css}. */
  inlined: string[];
  /** Bytes of inlined font data. */
  bytes: number;
}

/** Every character a set of slides shows (plus printable ASCII). */
export function deckText(slides: readonly Slide[]): Set<number> {
  const points = new Set<number>();
  for (let c = 0x20; c < 0x7f; c++) points.add(c);
  const add = (text: string): void => {
    for (const char of text) points.add(char.codePointAt(0)!);
  };
  const visit = (node: SlideNode): void => {
    if (node.kind === 'svg') add(node.markup.replace(/<[^>]*>/g, ' '));
    else if (node.kind === 'box') node.children.forEach(visit);
    else add(nodeText(node));
    if (node.kind === 'table') for (const row of node.rows) for (const cell of row.cells) cellPictures(cell).forEach(visit);
  };
  for (const slide of slides) {
    slide.children.forEach(visit);
    for (const node of slide.children) add(typedMarkerSigns(node));
  }
  // Bullets and numbering.
  add('•–—’“”…');
  return points;
}

/** Inlines the faces as CSS within a byte budget, but those of the families in `skip` (lower case). */
export async function deckFontCss(
  faces: Readonly<Record<string, DeckFace>>,
  options: { text: ReadonlySet<number>; assets: AssetCache; maxBytes: number; skip?: ReadonlySet<string> },
): Promise<FontBundle> {
  const bundle: FontBundle = { css: '', links: [], missing: [], inlined: [], bytes: 0 };
  const rules: string[] = [];
  for (const face of Object.values(faces)) {
    if (options.skip?.has(face.family.toLowerCase())) continue;
    if (face.href && faceOrigin(face) === 'link') {
      const css = await fetchRetrying(face.href)
        .then((response) => (response.ok ? response.text() : null))
        .catch(() => null);
      if (!css) {
        bundle.links.push(face.href);
        bundle.missing.push(face.family);
        continue;
      }
      const kept: string[] = [];
      const before = bundle.bytes;
      let complete = true;
      for (const block of fontFaceBlocks(css)) {
        if (!rangeCovers(parseUnicodeRange(blockUnicodeRange(block)), options.text)) continue;
        let rule = block;
        for (const { match, url } of cssUrls(block)) {
          const data = await options.assets.dataUrl(new URL(url, face.href).href);
          const size = data ? dataUrlBytes(data) : 0;
          if (!data || bundle.bytes + size > options.maxBytes) {
            complete = false;
            break;
          }
          bundle.bytes += size;
          rule = rule.replace(match, `url("${data}")`);
        }
        if (!complete) break;
        kept.push(rule);
      }
      if (complete) {
        rules.push(...kept);
        if (kept.length) bundle.inlined.push(googleFamily(face));
      } else {
        bundle.bytes = before;
        bundle.links.push(face.href);
        bundle.missing.push(face.family);
      }
    } else {
      const family: string[] = [];
      let bytes = 0;
      for (const file of drawnFontFiles(face)) {
        const data = await options.assets.dataUrl(file.src);
        if (data) bytes += dataUrlBytes(data);
        if (!data || bundle.bytes + bytes > options.maxBytes) {
          bundle.missing.push(face.family);
          break;
        }
        family.push(travellingFaceRule(face, data, file));
      }
      if (!bundle.missing.includes(face.family)) {
        bundle.bytes += bytes;
        rules.push(...family);
      }
    }
  }
  bundle.css = rules.join('\n');
  return bundle;
}

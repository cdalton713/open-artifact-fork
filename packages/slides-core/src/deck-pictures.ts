/** Pictures stored with the deck: the only files a slide's markup may draw. */
import { escapeAttribute, parseHtml, walkElements, type HtmlAttribute } from '@openartifactsai/dc/html';
import { BLOB_PATTERN } from './limits.ts';

const DESIGN_SYSTEM_PICTURE = /^project\/ds\/[a-z0-9][a-z0-9_-]{0,63}\/(?:[\w][\w.@-]{0,99}\/){0,8}[\w][\w.@-]{0,99}\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** An upload, or a picture file of an installed design system. */
export function isDeckPicture(src: string): boolean {
  return BLOB_PATTERN.test(src) || (DESIGN_SYSTEM_PICTURE.test(src) && !src.includes('..'));
}

function imageAddresses(markup: string): HtmlAttribute[] {
  const found: HtmlAttribute[] = [];
  walkElements(parseHtml(markup), (el) => {
    if (el.tag !== 'image') return;
    for (const attr of el.attrs) if (/^(?:xlink:)?href$/i.test(attr.name) && isDeckPicture(attr.value ?? '')) found.push(attr);
  });
  return found.sort((a, b) => a.start - b.start);
}

/** The deck pictures a drawing's `<image>`s show. */
export function svgPictures(markup: string): string[] {
  if (!/<image\b/i.test(markup)) return [];
  return [...new Set(imageAddresses(markup).map((attr) => attr.value!))];
}

/** The drawing with the address of each deck picture replaced by `address(src)`. */
export function withSvgPictures(markup: string, address: (src: string) => string): string {
  if (!/<image\b/i.test(markup)) return markup;
  let out = '';
  let from = 0;
  for (const attr of imageAddresses(markup)) {
    out += `${markup.slice(from, attr.start)}${attr.name}="${escapeAttribute(address(attr.value!))}"`;
    from = attr.end;
  }
  return out + markup.slice(from);
}

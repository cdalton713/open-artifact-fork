/** The pictures a slide shows, and whether an SVG one moves without end. */

import { walkNodes, type Slide } from '@openartifactsai/slides-core';

/** Written into other parts of a slide's model: clips are not pictures, and embedded pages load nothing. */
const NOT_PICTURES = new Set(['video', 'html', 'notes']);

/** Pictures that may be SVG, as a slide names them: an upload (its address does not say), a design system's file, or one written in place. */
const MAYBE_SVG = /\/_blob\/[0-9a-f]{32}|project\/ds\/[^"'()\s\\]+\.svg|data:image\/svg\+xml;base64,[a-z0-9+/]+={0,2}/gi;

/** Every picture of `slide` that may be an SVG, on its objects, in their fills and behind its lines. */
export function svgCandidates(slide: Slide): string[] {
  const text = JSON.stringify(slide, (key, value: unknown) => (NOT_PICTURES.has(key) ? undefined : value));
  return [...new Set(text.match(MAYBE_SVG) ?? [])];
}

/** The pictures of `slide` that are objects of their own. */
export function pictureObjects(slide: Slide): string[] {
  const out = new Set<string>();
  walkNodes(slide, (node) => {
    if (node.kind === 'image' && node.src) out.add(node.src);
  });
  return [...out];
}

/** Whether `slide` was read from a source deck, where the page's own look and motion are kept as written. */
export function isSourceSlide(slide: Slide): boolean {
  return slide.children.some((child) => child.origin !== undefined);
}

/** Whether an SVG says somewhere that it goes on for ever. */
export function loopsForever(svg: string): boolean {
  return /\binfinite\b/.test(svg) || /\srepeat(?:Count|Dur)=["']indefinite["']/.test(svg);
}

/** What an SVG written in place (`data:…;base64,`) holds; null for any other address, and for one that cannot be read. */
export function svgInPlace(address: string): string | null {
  const data = /^data:image\/svg\+xml;base64,(.+)$/i.exec(address)?.[1];
  if (data === undefined) return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** `slide` with only the top-level objects that hold a picture somewhere; null when there are none. */
export function pictureParts(slide: Slide): Slide | null {
  const children = slide.children.filter((child) => pictureObjects({ ...slide, children: [child] }).length > 0);
  return children.length > 0 ? { ...slide, children } : null;
}

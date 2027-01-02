import { isTextual, toRgba, walkNodes, type LayoutId, type Slide } from '@openartifactsai/slides-core';

function isWhite(slide: Slide): boolean {
  const ground = slide.style.background;
  if (ground === undefined) return true;
  const color = toRgba(ground);
  return color?.r === 255 && color.g === 255 && color.b === 255 && color.a === 1;
}

function hasText(slide: Slide): boolean {
  let found = false;
  walkNodes(slide, (node) => {
    if (isTextual(node) || node.kind === 'table' || (node.kind === 'shape' && node.label)) found = true;
  });
  return found;
}

/**
 * The layout of a slide added without choosing one. A deck in a look, or with
 * text to go by, gets a title and body. One that is only drawings on colour
 * so far gets a blank slide.
 */
export function nextLayout(slides: readonly Slide[], current: Slide | null, inLook: boolean): LayoutId {
  return current === null || inLook || isWhite(current) || slides.some(hasText) ? 'title-body' : 'blank';
}

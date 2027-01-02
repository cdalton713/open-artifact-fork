import type { LayerWrap } from '../../protocol.ts';
import { srect, union, type StageRect } from '../kit/geometry.ts';
import { laidOn } from './parts.ts';

const px = (value: string): number => parseFloat(value) || 0;

export function insets(style: CSSStyleDeclaration): LayerWrap['inset'] {
  return [px(style.paddingLeft) + px(style.borderLeftWidth), px(style.paddingRight) + px(style.borderRightWidth)];
}

/** The box round an element's text alone: a Range over the element would also take in each child element's whole box. */
export function wordsBox(el: Element, rect = srect): StageRect | null {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const span = doc.createRange();
  let out: StageRect | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n instanceof Text) || !/\S/.test(n.data)) continue;
    span.selectNodeContents(n);
    const r = rect(span);
    if (r.w > 0 && r.h > 0) out = union(out, r);
  }
  if (out && el instanceof HTMLElement && el.offsetWidth && laidOn(el, 'wide')) {
    // A short last line still fills the width the person has set.
    const whole = rect(el);
    const [left, right] = insets(getComputedStyle(el));
    const unit = whole.w / el.offsetWidth;
    out.x = whole.x + unit * left;
    out.w = whole.w - unit * (left + right);
  }
  return out;
}

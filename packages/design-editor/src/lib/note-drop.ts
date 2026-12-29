/**
 * Text controls do not expose their internal nodes. Temporarily lay out the
 * same text at the same scale so the browser can hit-test the insertion point,
 * including wrapped lines, bidi text and empty trailing lines.
 */
export function droppedOffset(field: HTMLTextAreaElement, x: number, y: number): number {
  const owner = field.ownerDocument;
  const scale = field.getBoundingClientRect();
  const mirror = owner.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  const measured = getComputedStyle(field);
  const text = owner.createTextNode(field.value + '\u200b');
  mirror.append(text);
  for (const key of ['font', 'font-size', 'font-kerning', 'line-height', 'letter-spacing', 'text-align', 'word-spacing', 'tab-size', 'direction', 'unicode-bidi', 'white-space', 'word-break', 'overflow-wrap', 'padding', 'border']) {
    mirror.style.setProperty(key, measured.getPropertyValue(key));
  }
  Object.assign(mirror.style, {
    position: 'fixed', left: `${scale.left}px`, top: `${scale.top}px`, opacity: '0', zIndex: '2147483647',
    width: measured.width, height: measured.height, boxSizing: measured.boxSizing, transformOrigin: '0 0',
    transform: `scale(${scale.width / field.offsetWidth},${scale.height / field.offsetHeight})`,
  });
  owner.body.append(mirror);
  try {
    mirror.scrollTop = field.scrollTop;
    mirror.scrollLeft = field.scrollLeft;
    const caret = owner.caretPositionFromPoint?.(x, y);
    if (caret?.offsetNode === text) return Math.min(field.value.length, caret.offset);
    const range = owner.caretRangeFromPoint?.(x, y);
    if (range?.startContainer === text) return Math.min(field.value.length, range.startOffset);
    return field.selectionEnd;
  } finally {
    mirror.remove();
  }
}

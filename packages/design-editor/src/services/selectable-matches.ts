/** WebKit can skip painting highlights when their text is not selectable. */
const pending = new WeakMap<Document, () => void>();

export function showHiddenMatches(doc: Document, ...batches: Range[][]): void {
  if (!('GestureEvent' in window)) return;
  pending.get(doc)?.();
  const view = doc.defaultView;
  if (!view) return;
  const blocked = new Set<Element>();
  for (const ranges of batches) {
    for (const { startContainer, endContainer } of ranges) {
      for (const node of [startContainer, endContainer]) {
        const el = node.parentElement;
        if (!el || blocked.has(el)) continue;
        if (view.getComputedStyle(el).getPropertyValue('-webkit-user-select') === 'none') blocked.add(el);
      }
    }
  }
  if (!blocked.size) return;
  const changes: (() => void)[] = [];
  if (doc === document) {
    const key = '-webkit-user-select';
    for (const el of blocked) {
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
      const { style } = el;
      const prior = style.getPropertyValue(key);
      const priority = style.getPropertyPriority(key);
      changes.push(() => {
        if (style.getPropertyValue(key) === 'text') style.setProperty(key, prior, priority);
      });
      style.setProperty(key, 'text');
    }
  } else {
    const layer = doc.createElement('style');
    layer.textContent = '* { -webkit-user-select: text !important }';
    doc.head.append(layer);
    changes.push(() => layer.remove());
  }
  const restore = () => {
    if (pending.get(doc) !== restore) return;
    pending.delete(doc);
    for (const undo of changes) undo();
  };
  pending.set(doc, restore);
  requestAnimationFrame(() => requestAnimationFrame(restore));
}

/** CSS rotate can be an angle, a named axis and an angle, or an arbitrary axis. */
export function rotation(value: string): [number, number, number, number] {
  const tokens = value.trim().split(/\s+/);
  const last = tokens.pop() ?? '';
  const degrees = last.endsWith('turn') ? 360 : last.endsWith('grad') ? 0.9 : last.endsWith('rad') ? 180 / Math.PI : 1;
  const angle = (parseFloat(last) || 0) * degrees;
  if (tokens.length === 3) return [Number(tokens[0]), Number(tokens[1]), Number(tokens[2]), angle];
  if (tokens[0] === 'x') return [1, 0, 0, angle];
  if (tokens[0] === 'y') return [0, 1, 0, angle];
  return [0, 0, 1, angle];
}

/** Grouping effects flatten children into one surface even when the computed transform-style still says preserve-3d. */
export function depthFlows(css: CSSStyleDeclaration): boolean {
  if (css.display === 'contents') return true;
  if (css.transformStyle !== 'preserve-3d') return false;
  const groups = (value: string, initial: string) => Boolean(value && value !== initial);
  return !(groups(css.opacity, '1') || groups(css.overflow, 'visible') ||
    groups(css.mixBlendMode, 'normal') || groups(css.isolation, 'auto') ||
    [css.filter, css.clipPath, css.maskImage].some(value => groups(value, 'none')));
}

export function rearFace(element: Element, style: (node: Element) => CSSStyleDeclaration): boolean {
  const keepsDepth = (node: Element | null) => node !== null && depthFlows(style(node));
  let normal = new DOMPoint(0, 0, 1, 0);
  let current: Element | null = element;
  do {
    const css = style(current);
    const box = css.display !== 'contents' && (css.display !== 'inline' || current.clientWidth > 0);
    if (box && !('ownerSVGElement' in current && current.ownerSVGElement)) {
      try {
        let next = normal;
        if (css.transform && css.transform !== 'none') next = next.matrixTransform(new DOMMatrixReadOnly(css.transform));
        if (css.rotate && css.rotate !== 'none') next = next.matrixTransform(new DOMMatrixReadOnly().rotateAxisAngle(...rotation(css.rotate)));
        normal = next;
      } catch {
        // An unresolved transform contributes no rotation to this chain.
      }
    }
    current = current.parentElement;
  } while (current && keepsDepth(current));
  if (normal.z >= -0.5) return false;
  if (keepsDepth(element)) return [...element.children].every(child => rearFace(child, style));
  if (keepsDepth(element.parentElement)) return true;
  return ![...element.querySelectorAll('*')].some(child => style(child).transform.includes('3d'));
}

/** Printing flattens 3D trees in some browsers. Hide just the faces that the screen would have culled. */
export function watchPrint(doc: Document): () => void {
  const view = doc.defaultView;
  if (!view) return () => {};
  const media = view.matchMedia('print');
  const host = window.matchMedia('print');
  const effects: Animation[] = [];
  const reset = () => {
    for (const effect of effects.splice(0)) effect.cancel();
  };
  const update = () => {
    reset();
    if (!host.matches || !media.matches) return;
    const style = (node: Element) => view.getComputedStyle(node);
    // Decide before applying opacity, which would itself flatten the following descendants.
    const hidden = [...doc.querySelectorAll('body *')].filter(layer => style(layer).backfaceVisibility === 'hidden' && rearFace(layer, style));
    for (const layer of hidden) effects.push(layer.animate([{ opacity: 0 }, { opacity: 0 }], { fill: 'both' }));
  };
  media.addEventListener('change', update);
  host.addEventListener('change', update);
  window.addEventListener('afterprint', reset);
  update();
  return () => {
    media.removeEventListener('change', update);
    host.removeEventListener('change', update);
    window.removeEventListener('afterprint', reset);
    reset();
  };
}

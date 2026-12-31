/** Where the elements of a page are in the window, and whether a person can see them. */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const area = (box: Box): number => Math.max(0, box.width) * Math.max(0, box.height);

/** The stretch two stretches of a line share, each a start and a length. */
function overlap([a, lengthA]: [number, number], [b, lengthB]: [number, number]): [number, number] {
  const start = a > b ? a : b;
  const room = (a > b ? b + lengthB : a + lengthA) - start;
  return [start, Math.max(0, Math.min(room, a > b ? lengthA : lengthB))];
}

/** What two boxes share; its width or height is 0 when they do not meet. */
export function shared(a: Box, b: Box): Box {
  const [left, width] = overlap([a.left, a.width], [b.left, b.width]);
  const [top, height] = overlap([a.top, a.height], [b.top, b.height]);
  return { left, top, width, height };
}

/** The element children. A form with a field named `children` hides the property of that name. */
export const childrenOf = (el: Element): Element[] => Array.from(el.childNodes).filter((node): node is Element => node.nodeType === 1);

/** Laid out, and neither invisible nor wholly transparent, itself or through what holds it. */
export function isSeen(el: Element): boolean {
  if (!el.getClientRects().length) return false;
  if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const style = getComputedStyle(el);
  return style.visibility === 'visible' && style.opacity !== '0';
}

const cutsOff = (overflow: string): boolean => overflow !== 'visible' && overflow !== '';

/** `box` without what the scroll boxes and clipping boxes around `el` hide of it. */
export function insideClips(box: Box, el: Element): Box {
  let out = box;
  let { position } = getComputedStyle(el);
  for (let at = el.parentElement; at && at !== document.body && at !== document.documentElement && position !== 'fixed'; at = at.parentElement) {
    const style = getComputedStyle(at);
    // An absolutely placed box is clipped by its containing block and further out, not by the boxes between.
    if (position === 'absolute' && style.position === 'static' && style.transform === 'none') continue;
    position = style.position;
    if (style.display === 'inline' || style.display === 'contents') continue;
    const across = cutsOff(style.overflowX);
    const down = cutsOff(style.overflowY);
    if (!across && !down) continue;
    const clip = at.getBoundingClientRect();
    out = shared(out, {
      left: across ? clip.left : out.left,
      top: down ? clip.top : out.top,
      width: across ? clip.width : out.width,
      height: down ? clip.height : out.height,
    });
  }
  return out;
}

/** The middle of what shows of an element in the window, or null when none of it does. */
export function visibleMiddle(el: Element): { x: number; y: number } | null {
  const box = shared(insideClips(el.getBoundingClientRect(), el), { left: 0, top: 0, width: innerWidth, height: innerHeight });
  return box.width > 0 && box.height > 0 ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
}

/**
 * The words laid over a scene (a canvas or video that fills the window) in one layer that lets the pointer through: a
 * press there lands on the scene and is about the words. Null when there is no such layer, more than one, or the page
 * scrolls.
 */
export function wordsOverScene(scene: Element): Element | null {
  if (!scene.matches('canvas,video') || document.documentElement.scrollHeight > innerHeight + 1) return null;
  const whole = scene.getBoundingClientRect();
  if (whole.width < innerWidth / 2) return null;
  const layers: Element[] = [];
  for (let at = scene; at.parentElement && at !== document.body; at = at.parentElement) {
    for (const beside of childrenOf(at.parentElement)) {
      if (beside === at || !beside.textContent?.trim() || beside.matches('script,style,template') || !isSeen(beside)) continue;
      const covers = area(shared(beside.getBoundingClientRect(), whole)) >= area(whole) * 0.8;
      if (covers && getComputedStyle(beside).pointerEvents === 'none') layers.push(beside);
    }
  }
  return layers.length === 1 ? layers[0]! : null;
}

/**
 * An orange frame around the node holding the current find match, when the
 * canvas shows its words too small to read. It is drawn over the canvas, not
 * in the artboard, and keeps the same width at every zoom.
 */

import { wordsTooSmall } from '../lib/find-outline.ts';
import { useView } from '../state/view.ts';
import { frameOf } from './frames.ts';

let target: { node: Element; board: string | null } | null = null;
let box: HTMLElement | null = null;
let stop: (() => void) | null = null;
let pending = 0;

function place(): void {
  pending = 0;
  const node = target?.node;
  const frame = target?.board ? frameOf(target.board) : null;
  const surface = (target?.board ? frame : node)?.closest<HTMLElement>('[data-canvas-surface]');
  const view = node?.ownerDocument.defaultView;
  if (!node?.isConnected || !surface || !view) return box?.remove();
  const around = frame?.getBoundingClientRect();
  const scale = around ? around.width / (frame!.offsetWidth || 1) : useView.getState().camera.zoom;
  if (!wordsTooSmall(parseFloat(view.getComputedStyle(node).fontSize), scale)) return box?.remove();
  const own = node.getBoundingClientRect();
  // An element of an artboard is measured inside its frame; one of this window already is on screen.
  const at = around
    ? { left: around.left + own.left * scale, top: around.top + own.top * scale, width: own.width * scale, height: own.height * scale }
    : own;
  const origin = surface.getBoundingClientRect();
  if (!box) {
    box = document.createElement('div');
    box.setAttribute('data-find-outline', '');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:absolute;z-index:3;pointer-events:none;outline:3px solid rgb(255 150 50);outline-offset:3px';
  }
  Object.assign(box.style, { left: `${at.left - origin.left}px`, top: `${at.top - origin.top}px`, width: `${at.width}px`, height: `${at.height}px` });
  if (box.parentElement !== surface) surface.append(box);
}

const later = (): void => {
  pending ||= requestAnimationFrame(place);
};

/** Follows the current match as the view moves; nothing to follow takes the frame away. */
export function outlineMatch(match: { range: Range; board: string | null } | undefined): void {
  const node = match?.range.startContainer.parentElement;
  target = node ? { node, board: match!.board } : null;
  if (!target) {
    stop?.();
    stop = null;
    cancelAnimationFrame(pending);
    pending = 0;
    box?.remove();
    return;
  }
  if (!stop) {
    const unsubscribe = useView.subscribe(later);
    document.addEventListener('transitionend', later);
    window.addEventListener('resize', later);
    stop = () => {
      unsubscribe();
      document.removeEventListener('transitionend', later);
      window.removeEventListener('resize', later);
    };
  }
  place();
  later();
}

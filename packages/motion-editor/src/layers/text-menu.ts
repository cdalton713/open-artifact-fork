import { textMenuOffset, type Edges } from './text-bar-place.ts';

function subject(strip: HTMLElement, edges: Edges) {
  const origin = strip.offsetParent?.getBoundingClientRect();
  if (!origin) return null;
  const words = {
    top: origin.top + edges.top, bottom: origin.top + edges.bottom,
    left: origin.left + edges.left, right: origin.left + edges.right,
  };
  const frame = strip.closest('[data-video-player-area]')?.querySelector('[data-layer-box]');
  return { words, box: frame?.getBoundingClientRect() ?? words };
}

/** Follow only menus opened by this strip, including a size or font list inside a popover. */
export function placeTextMenus(strip: HTMLElement, edges: Edges): () => void {
  let frame = 0;
  const changed = new Set<HTMLElement>();
  const watching = new Set<HTMLElement>();
  const clear = (): void => {
    for (const popup of changed) popup.style.removeProperty('translate');
    changed.clear();
  };
  const scan = (root: HTMLElement, seen: Set<HTMLElement>, sizes: Set<HTMLElement>): void => {
    if (seen.has(root)) return;
    seen.add(root);
    controls.observe(root, { subtree: true, childList: true, attributeFilter: ['aria-expanded', 'aria-controls'] });
    for (const trigger of root.querySelectorAll<HTMLElement>('[aria-expanded="true"][aria-controls][aria-haspopup]')) {
      const popup = document.getElementById(trigger.getAttribute('aria-controls')!);
      if (!popup || trigger.contains(popup) || popup.contains(trigger) || !popup.parentElement) continue;
      const positioner = popup.parentElement;
      sizes.add(positioner);
      const menu = positioner.getBoundingClientRect();
      const button = trigger.getBoundingClientRect();
      const centre = (button.top + button.bottom) / 2;
      const target = subject(strip, edges);
      if (target && (menu.top >= centre || menu.bottom <= centre)) {
        const bounds = (trigger.parentElement ?? trigger).getBoundingClientRect();
        const offset = textMenuOffset(menu, target, bounds, document.documentElement.clientWidth);
        if (offset) {
          positioner.style.translate = `${offset}px 0`;
          changed.add(positioner);
        }
      }
      scan(popup, seen, sizes);
    }
  };
  const place = (): void => {
    frame = 0;
    controls.disconnect();
    clear();
    const sizes = new Set<HTMLElement>();
    if (strip.isConnected) scan(strip, new Set(), sizes);
    for (const node of watching) {
      if (sizes.has(node)) continue;
      watching.delete(node);
      resize.unobserve(node);
    }
    for (const node of sizes) {
      if (watching.has(node)) continue;
      watching.add(node);
      resize.observe(node);
    }
  };
  const schedule = (): void => { frame ||= requestAnimationFrame(place); };
  const controls = new MutationObserver(schedule);
  const resize = new ResizeObserver(schedule);
  window.addEventListener('resize', schedule);
  place();
  return () => {
    controls.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
    clear();
  };
}

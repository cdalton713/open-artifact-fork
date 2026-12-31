/** The edges and the corner of an artifact shown in the page, dragged or moved with the arrow keys to size it. */
import { isComposingKey } from '@openartifactsai/ui/keys';
import { uiText } from '@openartifactsai/ui/language';
import { LEAST_HEIGHT, LEAST_WIDTH, MOST_HEIGHT, resized, type Side, type Size } from './size.ts';

export interface Sized {
  /** The size it is drawn at, in the text's own pixels. */
  size(): Size;
  /** The widest it can be, and the height its page asks for. */
  room(): { widest: number; natural: number };
  zoom(): number;
  /** Draws it at a size nothing is written for yet; null goes back to the written one. */
  try(size: Partial<Size> | null): void;
  /** Writes the size. */
  set(size: Partial<Size>): void;
  undo(): void;
  redo(): void;
}

export interface Handles {
  elements: readonly HTMLElement[];
  /** Says the size to assistive technology. */
  tell(): void;
  /** Gives up what is being sized; true when something was. */
  cancel(): boolean;
}

const STEP = 8;
const LONG_STEP = 32;
/** Which way an arrow moves a side. */
const ARROWS: Readonly<Record<string, { side: Side; by: number }>> = {
  ArrowLeft: { side: 'width', by: -1 },
  ArrowRight: { side: 'width', by: 1 },
  ArrowUp: { side: 'height', by: -1 },
  ArrowDown: { side: 'height', by: 1 },
};

function separator(side: 'width' | 'height'): HTMLElement {
  const handle = document.createElement('div');
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', side === 'width' ? 'vertical' : 'horizontal');
  handle.setAttribute('aria-label', side === 'width' ? uiText('Resize embed width') : uiText('Resize embed height'));
  return handle;
}

export function sizeHandles(box: Sized): Handles {
  let stop: (() => void) | null = null;
  const cancel = (): boolean => {
    if (!stop) return false;
    stop();
    box.try(null);
    return true;
  };

  const drag = (handle: HTMLElement, side: Side, press: PointerEvent): void => {
    if (press.button !== 0 || stop) return;
    const [start, zoom] = [box.size(), box.zoom()];
    let next: Partial<Size> = {};
    const during = new AbortController();
    const { signal } = during;
    stop = () => {
      stop = null;
      during.abort();
      delete handle.dataset.dragging;
    };
    const finish = (): void => {
      stop?.();
      box.set(next);
    };
    handle.dataset.dragging = '';
    handle.setPointerCapture(press.pointerId);
    handle.addEventListener('pointermove', move => {
      if (move.pointerId !== press.pointerId) return;
      next = resized(start, { x: (move.clientX - press.clientX) / zoom, y: (move.clientY - press.clientY) / zoom }, side, box.room());
      box.try(next);
    }, { signal });
    handle.addEventListener('pointerup', finish, { signal });
    handle.addEventListener('lostpointercapture', finish, { signal });
    handle.addEventListener('pointercancel', cancel, { signal });
    window.addEventListener('keydown', key => {
      if (key.code !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    }, { signal, capture: true });
  };

  const keys = (handle: HTMLElement, side: Side): void => {
    let moved: { start: Size; by: number; next: Partial<Size> } | null = null;
    const finish = (): void => {
      if (!moved) return;
      const { next } = moved;
      stop?.();
      box.set(next);
    };
    handle.addEventListener('keydown', event => {
      if (isComposingKey(event)) return;
      const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
      const back = mod && event.code === 'KeyZ' && !event.shiftKey;
      const again = mod && ((event.code === 'KeyZ' && event.shiftKey) || (event.code === 'KeyY' && !event.shiftKey));
      const arrow = event.altKey || event.ctrlKey || event.metaKey ? undefined : ARROWS[event.code];
      if (back || again) {
        finish();
        if (back) box.undo();
        else box.redo();
      } else if (event.code === 'Escape' && moved) {
        cancel();
      } else if (arrow?.side === side && (moved || !stop)) {
        moved ??= { start: box.size(), by: 0, next: {} };
        moved.by += arrow.by * (event.shiftKey ? LONG_STEP : STEP);
        moved.next = resized(moved.start, { x: moved.by, y: moved.by }, side, box.room());
        stop = () => { stop = moved = null; };
        box.try(moved.next);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
    handle.addEventListener('keyup', event => { if (ARROWS[event.code]) finish(); });
    handle.addEventListener('blur', finish);
  };

  const width = separator('width');
  const height = separator('height');
  const corner = document.createElement('div');
  corner.tabIndex = -1;
  const sides: [HTMLElement, Side][] = [[width, 'width'], [height, 'height'], [corner, 'both']];
  for (const [handle, side] of sides) {
    handle.dataset.liveHandle = side;
    // The keyboard stays where it is, in the text or in the artifact.
    handle.addEventListener('mousedown', event => event.preventDefault());
    handle.addEventListener('pointerdown', event => drag(handle, side, event));
    if (side !== 'both') keys(handle, side);
  }

  const tell = (): void => {
    const { widest } = box.room();
    const size = box.size();
    const values = [[width, size.width, Math.min(LEAST_WIDTH, widest), widest], [height, size.height, LEAST_HEIGHT, MOST_HEIGHT]] as const;
    for (const [handle, now, least, most] of values) {
      handle.setAttribute('aria-valuenow', String(Math.round(now)));
      handle.setAttribute('aria-valuemin', String(Math.round(least)));
      handle.setAttribute('aria-valuemax', String(Math.round(most)));
    }
  };

  return { elements: sides.map(([handle]) => handle), tell, cancel };
}

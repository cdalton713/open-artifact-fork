import { isComposingKey } from '@openartifactsai/ui/keys';

type Keys = Pick<PointerEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

export function sameDragKeys(a: Keys, b: Keys): boolean {
  return a.altKey === b.altKey && a.shiftKey === b.shiftKey && a.ctrlKey === b.ctrlKey && a.metaKey === b.metaKey;
}

/** Some pointing devices report a move with no buttons just before the actual release. */
export class DragRelease {
  private readonly events = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last: PointerEvent;
  private closed = false;
  private readonly finish: (event: PointerEvent, update: boolean) => void;

  constructor(start: PointerEvent, finish: (event: PointerEvent, update: boolean) => void) {
    this.last = start;
    this.finish = finish;
    const opts = { capture: true, signal: this.events.signal };
    const host = start.view ?? window;
    host.addEventListener('pointerdown', this.complete, opts);
    host.addEventListener('blur', event => {
      if (event.target === host) this.wait(3000);
    }, opts);
    host.addEventListener('keydown', event => {
      if (!this.waiting || isComposingKey(event) || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      this.complete();
    }, opts);
    host.addEventListener('lostpointercapture', event => {
      if (event.pointerId === start.pointerId && start.pointerType !== 'touch') this.wait(200);
    }, opts);
  }

  get waiting(): boolean {
    return this.timer !== undefined;
  }

  private wait(ms: number): void {
    if (this.closed || this.waiting) return;
    this.timer = setTimeout(this.complete, ms);
  }

  private complete = (): void => {
    if (this.closed) return;
    this.dispose();
    this.finish(this.last, false);
  };

  move(event: PointerEvent): boolean {
    if (this.closed || this.last.pointerId !== event.pointerId) return false;
    if (event.pointerType !== 'touch' && !event.buttons) {
      this.wait(200);
      return false;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.last = event;
    return true;
  }

  release(event: PointerEvent): void {
    if (this.closed || event.pointerId !== this.last.pointerId) return;
    const fresh = event.type === 'pointerup' && (!this.waiting || sameDragKeys(this.last, event));
    this.dispose();
    this.finish(fresh || event.type === 'pointercancel' ? event : this.last, fresh);
  }

  dispose(): void {
    this.closed = true;
    this.events.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

import { TEXT_ENTRY_SELECTOR } from '../keyboard/install.ts';

/** Keep a text edit out of the next pointer action, even if it ends in a blur handler. */
export class InputFocus<T> {
  private pending: { target: T; handled: boolean } | null = null;
  private protected = false;
  private press = 0;
  private pointer: number | null = null;

  get field(): T | null { return this.pending?.target ?? null; }
  input(target: T): void { this.pending = { target, handled: false }; }
  handled(): void { if (this.pending) this.pending.handled = true; }
  submitted(auto: boolean): void { if (!auto) this.pending = null; }

  leave(): () => void {
    const was = this.pending;
    return () => {
      if (this.pending === was) this.pending = null;
    };
  }

  down(inside: boolean): void {
    this.press++;
    this.pointer = null;
    this.protected = !inside && this.pending?.handled === false;
    if (!inside) this.pending = null;
  }

  ownPointer(id: number): void { this.pointer = id; }
  accepts(handled: boolean, id?: number): boolean {
    return !this.protected && (handled || this.pointer === id);
  }

  release(id: number, later: (run: () => void, ms: number) => void): void {
    const generation = this.press;
    if (id === this.pointer) later(() => {
      if (generation === this.press) this.pointer = null;
    }, 0);
    if (this.protected) later(() => {
      if (generation === this.press) this.protected = false;
    }, 500);
  }
}

let focus = new InputFocus<Element>();
const observed = new WeakSet<Event>();
const fromGesture = new WeakSet<object>();
let forced: boolean | undefined;

/** Observe the native input before the editor and any of its portals receive it. */
export function observeInputs(view: Window): () => void {
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  const inField = (target: EventTarget | null): boolean => target instanceof Node && !!focus.field?.contains(target);
  view.addEventListener('input', (event) => {
    const field = event.target;
    if (!event.isTrusted || !(field instanceof HTMLElement)) return;
    if (field.matches(TEXT_ENTRY_SELECTOR) || field.isContentEditable) focus.input(field);
  }, capture);
  view.addEventListener('focusout', (event) => {
    if (event.isTrusted && inField(event.target)) view.setTimeout(focus.leave(), 0);
  }, capture);
  view.addEventListener('pointerdown', (event) => {
    if (event.isTrusted) focus.down(inField(event.target));
  }, capture);
  const finish = (event: PointerEvent): void => {
    if (event.isTrusted) focus.release(event.pointerId, (run, ms) => view.setTimeout(run, ms));
  };
  view.addEventListener('pointerup', finish, capture);
  view.addEventListener('pointercancel', finish, capture);
  return () => {
    controller.abort();
    focus = new InputFocus();
  };
}

function seen({ nativeEvent }: { nativeEvent: Event }): void {
  if (!nativeEvent.isTrusted) return;
  observed.add(nativeEvent);
  if (nativeEvent.type === 'input') focus.handled();
  if (nativeEvent.type === 'pointerdown' && nativeEvent instanceof PointerEvent && nativeEvent.button === 0) focus.ownPointer(nativeEvent.pointerId);
}

export const editorEvents = {
  onClickCapture: seen, onDoubleClickCapture: seen, onContextMenuCapture: seen,
  onKeyDownCapture: seen, onKeyUpCapture: seen, onPointerDownCapture: seen,
  onPointerUpCapture: seen, onPointerMoveCapture: seen, onInputCapture: seen,
  onChangeCapture: seen, onBlurCapture: seen,
  onDropCapture: seen, onPasteCapture: seen, onCutCapture: seen,
};

function gesture(): boolean {
  if (forced !== undefined) return forced;
  const event = typeof window === 'undefined' ? undefined : window.event;
  if (!event) return false;
  return focus.accepts(observed.has(event), event.type.startsWith('pointer') ? (event as PointerEvent).pointerId : undefined);
}

/** A deferred move still belongs to the key or drag that started it. */
export function withEditOrigin<T>(run: () => T): () => T {
  const origin = gesture();
  return () => {
    const saved = forced;
    try {
      forced = origin;
      return run();
    } finally {
      forced = saved;
    }
  };
}

/** Edit activity compares the object before a write with the resulting film. Never annotate saved data. */
export function markEdit(before: object, automatic: boolean): void {
  if (gesture()) fromGesture.add(before);
  else fromGesture.delete(before);
  if (typeof document !== 'undefined' && focus.field?.contains(document.activeElement)) focus.submitted(automatic);
}

export const editWasGesture = (before: object): boolean => fromGesture.has(before);

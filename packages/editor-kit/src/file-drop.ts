/**
 * A file or link dropped where nothing takes it (a read-only canvas, panels,
 * toolbars) would make the browser open it in place of the editor. This guard
 * swallows drags that come from outside the page: a handler that takes the drop
 * has already prevented its default, an enabled file input keeps a file, and an
 * editable field keeps dropped text. Drags that start inside the page are left
 * to the page.
 */

/** Minimal shape of a drag event target, so the guard runs without a DOM. */
export interface FileDropTarget {
  readonly tagName?: string;
  readonly type?: string;
  readonly disabled?: boolean;
  readonly isContentEditable?: boolean;
  matches?(selector: string): boolean;
}

/** The parts of a drag event the guard reads. */
export interface FileDragEvent {
  readonly type: string;
  readonly defaultPrevented: boolean;
  readonly target?: EventTarget | FileDropTarget | null;
  readonly dataTransfer: { types: ArrayLike<string> | Iterable<string>; dropEffect: string } | null;
  composedPath?(): readonly unknown[];
  preventDefault(): void;
}

/** The parts of a window the guard listens on. */
export interface FileDropWindow {
  addEventListener(type: FileDragType, listener: (event: FileDragEvent) => void, capture?: boolean): void;
  removeEventListener(type: FileDragType, listener: (event: FileDragEvent) => void, capture?: boolean): void;
  /** Takes the focus for the page after it took a file drop while another window had it. */
  focus?(): void;
  readonly document?: { hasFocus(): boolean; readonly defaultView?: Window | null };
}

type FileDragType = 'dragenter' | 'dragover' | 'drop' | 'dragstart' | 'dragend';

/** True when the drag carries files from outside the page. */
export function carriesFiles(event: FileDragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function isEnabledFileInput(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const target = node as FileDropTarget;
  return typeof target.tagName === 'string' && target.tagName.toLowerCase() === 'input' && target.type === 'file' && target.disabled !== true;
}

function isEditableField(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const target = node as FileDropTarget;
  return target.isContentEditable === true || target.matches?.('input:read-write, textarea:read-write') === true;
}

const landedOn = (event: FileDragEvent): unknown => event.composedPath?.()[0] ?? event.target ?? null;

/** Where the drop may land as the browser would have it: a file on a file input, other drags on an editable field. */
function dropKept(event: FileDragEvent): boolean {
  return carriesFiles(event) ? isEnabledFileInput(landedOn(event)) : isEditableField(landedOn(event));
}

/** Installs the guard; returns a function that removes it. */
export function guardFileDrops(win: FileDropWindow, onFileEnter?: (event: FileDragEvent) => void): () => void {
  const view = win.document?.defaultView;
  let fromPage = false;
  let lastOver: FileDragEvent | null = null;
  const guard = (event: FileDragEvent): void => {
    if (fromPage || event.defaultPrevented || event.dataTransfer === null || dropKept(event)) return;
    event.preventDefault();
    if (event.type === 'dragover') event.dataTransfer.dropEffect = 'none';
  };
  const started = (): void => void (fromPage = true);
  const ended = (): void => {
    fromPage = false;
    lastOver = null;
  };
  const entered = (event: FileDragEvent): void => {
    lastOver = null;
    if (!fromPage && carriesFiles(event)) onFileEnter?.(event);
  };
  const outside = (event: DragEvent) => {
    if (!event.relatedTarget && view &&
        (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= view.innerWidth || event.clientY >= view.innerHeight)) ended();
  };
  const noteOver = (event: FileDragEvent): void => void (lastOver = event);
  // Seen before the drop's own handlers: whether the last dragover was taken, so the page gets the focus to act on it.
  const dropped = (event: FileDragEvent): void => {
    const taken = lastOver !== null && lastOver.defaultPrevented && lastOver.dataTransfer?.dropEffect !== 'none';
    lastOver = null;
    if (taken && !fromPage && carriesFiles(event) && win.document?.hasFocus() === false) win.focus?.();
  };
  // Browsers can miss dragend when the pointer leaves the editor.
  view?.addEventListener('dragleave', outside, true);
  view?.addEventListener('blur', ended);
  view?.addEventListener('mousemove', ended, true);
  win.addEventListener('dragenter', entered, true);
  win.addEventListener('dragenter', guard);
  win.addEventListener('dragstart', started, true);
  win.addEventListener('dragend', ended, true);
  win.addEventListener('dragover', noteOver, true);
  win.addEventListener('dragover', guard);
  win.addEventListener('drop', dropped, true);
  win.addEventListener('drop', guard);
  win.addEventListener('drop', ended);
  return () => {
    view?.removeEventListener('dragleave', outside, true);
    view?.removeEventListener('blur', ended);
    view?.removeEventListener('mousemove', ended, true);
    win.removeEventListener('dragenter', entered, true);
    win.removeEventListener('dragenter', guard);
    win.removeEventListener('dragstart', started, true);
    win.removeEventListener('dragend', ended, true);
    win.removeEventListener('dragover', noteOver, true);
    win.removeEventListener('dragover', guard);
    win.removeEventListener('drop', dropped, true);
    win.removeEventListener('drop', guard);
    win.removeEventListener('drop', ended);
  };
}

/** What an open menu puts over the page: itself, and the cover that keeps presses from the page. */
const OVER_PAGE = '[role="menu"], [data-base-ui-inert][role="presentation"]';

/** A file let go on `target` goes nowhere, until the drag leaves it. */
function refuseDropOn(target: EventTarget): void {
  const over = new AbortController();
  const { signal } = over;
  target.addEventListener('dragleave', () => over.abort(), { signal });
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    over.abort();
  }, { signal });
}

/**
 * For {@link guardFileDrops}: closes the open menus as files are dragged in, so the page under them takes the drop. A
 * file let go while still over a closing menu is not placed. A page without the focus keeps its menus.
 */
export function closeMenusForFiles(event: FileDragEvent, doc: Document = document): void {
  if (!doc.hasFocus() && (!doc.activeElement || doc.activeElement.matches('body, iframe'))) return;
  const menus = [...doc.querySelectorAll<HTMLElement>('[role="menu"]:not([data-ending-style])')].filter((menu) => menu.offsetWidth > 0);
  const view = doc.defaultView;
  if (menus.length === 0 || !view) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  const over = event.target as Element | null | undefined;
  if (over?.closest?.(OVER_PAGE)) refuseDropOn(over);
  for (const menu of menus.reverse()) {
    menu.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  }
}

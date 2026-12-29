import { isComposingKey } from '@openartifactsai/ui/keys';
import { isTextField } from '@openartifactsai/editor-kit';
import { attributeValue, elementPath, isTextEditable, resolveElement } from '@openartifactsai/dc';
import { useView, type ElementSelection, type Selection } from '../state/view.ts';
import { useDocument, type HistoryEntry } from '../state/document.ts';
import { isTouchDevice } from '../lib/replace-gate.ts';
import { carryTids } from '../lib/outline.ts';
import { templateOf } from './agent.ts';
import { boardApi, frameOf } from './frames.ts';
import { commitTextEdit } from './text-commit.ts';
import { startTextEdit } from './commands.ts';
import { flush } from './sync.ts';

interface Resume {
  path: string;
  item: ElementSelection;
  selection: Selection;
  saved: string;
  history: HistoryEntry | undefined;
  at: number;
}

let away: Resume | undefined;
let linked: Resume | undefined;
let space: Resume | undefined;
let resumeTimer: ReturnType<typeof setTimeout> | undefined;

function snapshot(path: string, item: ElementSelection): Resume | undefined {
  const doc = useDocument.getState();
  const saved = doc.boards[path]?.source;
  const selection = useView.getState().selection;
  if (!saved || selection.kind !== 'elements' || selection.board !== path || selection.items.length !== 1) return;
  return { path, item, selection, saved, history: doc.undo.at(-1), at: performance.timeOrigin + performance.now() };
}

/** Leave the link selected until the user types, then put the caret back in its original paragraph. */
export function followLink(path: string, parent: ElementSelection): void {
  linked = snapshot(path, parent);
}

function current(point: Resume): ElementSelection | null {
  const { path, selection, saved, item } = point;
  const view = useView.getState();
  const doc = useDocument.getState();
  const source = doc.boards[path]?.source;
  if (!source || view.textEdit || doc.readOnly || doc.undo.at(-1) !== point.history || view.selection !== selection || view.playing) return null;
  const model = templateOf(source);
  const tid = saved === source ? item.tid : carryTids(templateOf(saved), model).get(item.tid);
  if (tid === undefined) return null;
  const element = model.elements[tid];
  if (!element || !isTextEditable(element)) return null;
  for (let node = element.parent; node; node = node.parent) {
    if (node.tag === 'sc-for' || attributeValue(node, 'data-uneditable') !== undefined) return null;
  }
  if (saved === source && !resolveElement(model, item.tid, item.path)) return null;
  const frame = frameOf(path);
  const bounds = frame?.getBoundingClientRect();
  const rect = boardApi(path)?.rects([tid])[tid]?.[item.instance];
  if (!frame || !bounds || !rect || !bounds.width || !bounds.height) return null;
  const zoom = bounds.width / (frame.offsetWidth || 1);
  const left = bounds.left + rect.x * zoom;
  const top = bounds.top + rect.y * zoom;
  if (left >= innerWidth || top >= innerHeight || left + rect.width * zoom < 0 || top + rect.height * zoom < 0) return null;
  return { ...item, tid, path: elementPath(model, element) };
}

function reopen(point: Resume, key?: string): boolean {
  if (document.hidden || !document.hasFocus() || isTextField(document.activeElement)) return false;
  const child = frameOf(point.path)?.contentDocument;
  if (!child || child.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return false;
  const item = current(point);
  if (!item || !startTextEdit(point.path, item, 'end', { fontAsked: true })) return false;
  if (key) child.execCommand('insertText', false, key);
  return true;
}

/** Committing synchronously also flushes a final keystroke reported by the frame on blur. */
export function pauseTyping(): void {
  const { textEdit, selection } = useView.getState();
  if (!textEdit || selection.kind !== 'elements' || selection.items.length !== 1) return;
  const item = selection.items[0];
  if (textEdit.tid !== item?.tid || textEdit.board !== selection.board || !commitTextEdit()) return;
  if (!isTouchDevice({ maxTouchPoints: navigator.maxTouchPoints, matchMedia: query => window.matchMedia(query) })) {
    away = snapshot(textEdit.board, item);
  }
  void flush();
}

/** A delayed key can still arrive after its board has received a pointer press. */
function cancel(event: Event): void {
  const source = (event as UIEvent).view ?? window;
  const when = source.performance.timeOrigin + event.timeStamp;
  if (linked && when >= linked.at) linked = undefined;
  if (space && when >= space.at) space = undefined;
  if (away && event.type === 'pointerdown' && when >= away.at) away = undefined;
}

export function pendingTextTarget(path: string): ElementSelection | undefined {
  const { textEdit, selection } = useView.getState();
  if (textEdit?.board === path && selection.kind === 'elements') return selection.items.find(item => item.tid === textEdit.tid);
  const point = linked ?? away;
  return point?.path === path ? current(point) ?? undefined : undefined;
}

/** One listener set per window, including the active board's own window. */
export function watchTyping(host: Window): () => void {
  const restore = (): void => {
    if (document.hidden || !away) return;
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      if (!away || document.hidden || !document.hasFocus()) return;
      const point = away;
      away = undefined;
      reopen(point);
    }, 50);
  };
  const visibility = (): void => { if (document.hidden) pauseTyping(); else restore(); };
  const lost = (): void => {
    setTimeout(() => { if (!document.hasFocus()) pauseTyping(); }, 0);
  };
  const down = (event: KeyboardEvent): void => {
    const point = linked;
    if (!point || event.defaultPrevented || isComposingKey(event) || event.ctrlKey || event.metaKey || event.altKey || isTextField(event.target)) return;
    if (['Shift', 'Alt', 'Meta', 'Control'].includes(event.key)) return;
    linked = undefined;
    if ([...event.key].length !== 1) return;
    if (event.key === ' ') {
      space = point;
      event.preventDefault();
    } else if (!reopen(point, event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const up = (event: KeyboardEvent): void => {
    if (!space || event.key !== ' ' || isComposingKey(event)) return;
    const point = space;
    space = undefined;
    if (reopen(point, ' ')) event.preventDefault();
  };
  const abort = new AbortController();
  const opts = { capture: true, signal: abort.signal };
  host.addEventListener('keydown', down, opts);
  host.addEventListener('keyup', up, opts);
  host.addEventListener('wheel', cancel, opts);
  host.addEventListener('pointerdown', cancel, opts);
  host.addEventListener('pointermove', cancel, opts);
  host.addEventListener('focus', restore, opts);
  if (host === window) {
    host.addEventListener('blur', lost, { signal: abort.signal });
    document.addEventListener('visibilitychange', visibility, opts);
  }
  return () => {
    abort.abort();
    if (host === window) {
      clearTimeout(resumeTimer);
      linked = space = away = undefined;
    }
  };
}

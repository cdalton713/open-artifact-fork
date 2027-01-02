import { restoreTextSelection, saveTextSelection, type SavedTextSelection } from '../find/find-focus.ts';
import { useAsk } from '../state/ask.ts';

interface ReturnPoint {
  node: HTMLElement;
  time: number;
  span?: [number, number];
  rich?: SavedTextSelection | null;
}

const panel = '.wb-ask-panel';
const trigger = '[data-wb-ask]';

export function returningRange(start: number, end: number, length: number, singleLine: boolean, submitted: boolean, readOnly: boolean): [number, number] {
  const all = singleLine && start === 0 && end === length;
  return submitted && !readOnly && !all ? [end, end] : [start, end];
}

function capture(node: Element | null): ReturnPoint | undefined {
  if (!(node instanceof HTMLElement) || node.closest(panel)) return;
  const time = performance.now();
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd } = node;
    if (selectionStart !== null && selectionEnd !== null) return { node, time, span: [selectionStart, selectionEnd] };
  }
  if (node.isContentEditable) return { node, time, rich: saveTextSelection(node) };
}

/** A rich text editor can restore its own selection as it receives focus. Keep the caret at the end until the next input. */
function finishSelection(node: HTMLElement, signal: AbortSignal): void {
  const doc = node.ownerDocument;
  const collapse = () => {
    const range = doc.getSelection();
    if (doc.activeElement === node && range && !range.isCollapsed && node.contains(range.focusNode)) range.collapseToEnd();
  };
  collapse();
  doc.addEventListener('selectionchange', collapse, { signal });
  window.setTimeout(() => doc.removeEventListener('selectionchange', collapse), 100);
}

/** Remember the last field only while moving into Ask. Later clicks and new keystrokes always win. */
export function followAskFocus(): () => void {
  let recent: ReturnPoint | undefined;
  let previous: ReturnPoint | undefined;
  let submitted = false;
  let returning: AbortController | undefined;
  const life = new AbortController();
  const options = { capture: true, signal: life.signal };
  const stop = () => returning?.abort();
  const remember = (source: Element | null) => {
    if (useAsk.getState().open) return;
    const point = capture(source);
    if (point) recent = point;
  };
  window.addEventListener('focusout', event => {
    if (event.target instanceof Element) remember(event.target);
  }, options);
  window.addEventListener('pointerdown', event => {
    stop();
    if (event.target instanceof Element && event.target.closest(trigger)) remember(document.activeElement);
    else recent = undefined;
  }, options);
  window.addEventListener('keydown', event => {
    if (!event.repeat) stop();
  }, options);

  function returnTo(point: ReturnPoint, sent: boolean): void {
    const task = new AbortController();
    returning = task;
    const { node } = point;
    const attempt = () => {
      if (task.signal.aborted || !node.isConnected || !document.hasFocus()) return;
      const active = document.activeElement;
      if (active && active !== node && active !== document.body && !active.closest(trigger + ', ' + panel)) return stop();
      node.focus({ preventScroll: true });
      if (document.activeElement !== node) return;
      if (point.span && (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement)) {
        node.setSelectionRange(...returningRange(...point.span, node.value.length, node instanceof HTMLInputElement, sent, node.readOnly));
      } else if (point.rich && node.isContentEditable) {
        restoreTextSelection(node, point.rich);
        if (sent && !node.hasAttribute('readonly')) finishSelection(node, task.signal);
      }
      finished = true;
    };
    let finished = false;
    requestAnimationFrame(attempt);
    for (const delay of [100, 300]) window.setTimeout(() => {
      if (!finished) attempt();
    }, delay);
  }

  const unsubscribe = useAsk.subscribe((current, last) => {
    if (current.open && !last.open) {
      stop();
      const point = capture(document.activeElement) ?? recent;
      previous = point && performance.now() - point.time <= 1000 ? point : undefined;
      submitted = false;
      recent = undefined;
    }
    if (last.open && last.draft.trim() && !current.draft.trim()) submitted = true;
    if (!current.open && last.open) {
      if (previous) returnTo(previous, submitted);
      previous = undefined;
    }
  });
  return () => {
    unsubscribe();
    life.abort();
    stop();
  };
}

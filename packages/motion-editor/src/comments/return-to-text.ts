type TypingField = HTMLTextAreaElement | HTMLInputElement;
type FocusStamp = { field: TypingField; time: number };

function typingField(target: EventTarget | null): TypingField | null {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return null;
  if (target.closest('[data-comment-card], [data-comment-composer]') || target.selectionStart == null) return null;
  return target;
}

/** A draft can open just after pressing a button has blurred the field. */
export function draftFocus() {
  let last: FocusStamp | undefined;
  let restore: ((sent: boolean) => void) | undefined;
  let frame = 0;
  const left = (event: FocusEvent) => {
    const field = typingField(event.target);
    if (field && !restore) last = { field, time: performance.now() };
  };
  document.addEventListener('focusout', left, true);
  return {
    begin() {
      cancelAnimationFrame(frame);
      const field = typingField(document.activeElement) ?? (last && performance.now() - last.time <= 1000 ? last.field : null);
      last = undefined;
      if (!field) return;
      const start = field.selectionStart;
      const end = field.selectionEnd;
      const direction = field.selectionDirection;
      restore = (sent) => {
        if (!document.hasFocus() || !field.isConnected || field.disabled) return;
        if (document.activeElement !== document.body && document.activeElement !== field) return;
        field.focus({ preventScroll: true });
        if (document.activeElement !== field || start === null || end === null) return;
        const caret = sent && !field.readOnly;
        field.setSelectionRange(caret ? end : start, end, caret ? 'none' : direction ?? undefined);
      };
    },
    end(sent: boolean) {
      const restoreField = restore;
      restore = undefined;
      last = undefined;
      if (!restoreField) return;
      frame = requestAnimationFrame(() => restoreField(sent));
    },
    stop() {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusout', left, true);
    },
  };
}

import { useView } from '../state/view.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;
const navigation = new Set(['Control', 'Meta', 'Alt', 'Shift', 'F6', 'Tab']);

/** Return to the text range that was active just before opening the request. */
export function watchComposerFocus(): { sent(): void; dispose(): void } {
  let recent: Field | null = null;
  let origin: Field | null = null;
  let until = 0;
  let sent = false;
  let timer = 0;
  let frame = 0;
  const leave = ({ target }: FocusEvent) => {
    if (origin || useView.getState().composer) return;
    if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && !target.readOnly &&
        target.selectionStart !== null && !target.closest('[data-agent-request]')) {
      recent = target;
      until = performance.now() + 1000;
    }
  };
  const cancel = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    recent = null;
  };
  const key = (event: KeyboardEvent) => { if (!navigation.has(event.key)) cancel(); };
  const unsubscribe = useView.subscribe((view, previous) => {
    if (previous.composer === view.composer) return;
    if (view.composer) {
      sent = false;
      const active = document.activeElement;
      origin = (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && !active.readOnly &&
        active.selectionStart !== null ? active : performance.now() <= until ? recent : null;
      cancel();
      return;
    }
    const field = origin;
    origin = null;
    if (!field?.isConnected || field.disabled) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (start === null || end === null) return;
    const direction = field.selectionDirection ?? 'none';
    const collapse = sent;
    frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!field.isConnected || (active && active !== document.body && !active.closest('[data-agent-request]'))) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(collapse ? end : start, end, direction);
      if (collapse) timer = window.setTimeout(() => {
        if (document.activeElement === field) field.setSelectionRange(end, end);
      }, 100);
    });
  });
  document.addEventListener('focusout', leave, true);
  document.addEventListener('keydown', key, true);
  document.addEventListener('pointerdown', cancel, true);
  return {
    sent: () => { sent = true; },
    dispose: () => {
      cancel();
      unsubscribe();
      document.removeEventListener('focusout', leave, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', cancel, true);
    },
  };
}

type Notice = () => void;
type Wait = (release: Notice, ms: number) => Notice;

export function viewNotices(wait: Wait) {
  let cancel: Notice | undefined;
  const notices: Notice[] = [];
  const finish = () => {
    cancel?.();
    cancel = undefined;
    for (const notice of notices.splice(0)) notice();
  };
  return {
    hold() {
      cancel ??= wait(finish, 3000);
    },
    after(notice: Notice) {
      if (cancel) notices.push(notice);
      else notice();
    },
    finish,
    stop() {
      notices.length = 0;
      finish();
    },
  };
}

let frame = 0;
const queue = viewNotices((release, ms) => {
  const timer = setTimeout(release, ms);
  return () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
});

export const afterViewFocus = queue.after;
export const stopViewNotices = queue.stop;

/** Let the active board or tile take focus before reading the result of a switch. */
export function expectViewFocus(ready: () => boolean): void {
  queue.hold();
  cancelAnimationFrame(frame);
  function check(): void {
    if (!ready()) {
      frame = requestAnimationFrame(check);
      return;
    }
    if (document.hasFocus() && document.activeElement === document.body) {
      const current = document.querySelector<HTMLElement>('[data-grid-board][aria-current="true"], [data-ratio-tile][aria-checked="true"]');
      current?.focus({ preventScroll: true });
    }
    queue.finish();
  }
  frame = requestAnimationFrame(check);
}

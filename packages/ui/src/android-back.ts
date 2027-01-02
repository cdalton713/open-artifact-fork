import { onAndroid, type NavigatorLike } from './android.ts';
import { holdPull } from './pull-refresh.ts';

interface Watcher {
  onclose: (() => void) | null;
  destroy(): void;
}

interface BackWindow extends EventTarget {
  navigator: NavigatorLike;
  CloseWatcher?: new () => Watcher;
}

type Dismiss = () => void;

// A browser can deliver one Back to several watchers created in the same gesture.
// Keep one per window and send it to the last popup opened there.
function backStack(view: BackWindow, Watch: new () => Watcher) {
  const layers = new Set<Dismiss>();
  let current: Watcher | undefined;
  let waiting: AbortController | undefined;
  function listen(): void {
    waiting?.abort();
    waiting = undefined;
    if (current || !layers.size) return;
    try {
      current = new Watch();
    } catch {
      return; // An inactive document cannot take Back.
    }
    current.onclose = () => {
      current = undefined;
      const top = [...layers].at(-1);
      if (!top) return;
      top();
      if (current || !layers.has(top)) return;
      // The popup can decline to close. Wait for another gesture before asking again.
      waiting = new AbortController();
      const options = { capture: true, signal: waiting.signal };
      view.addEventListener('pointerup', listen, options);
      view.addEventListener('keydown', listen, options);
    };
  }
  return (dismiss: Dismiss) => {
    layers.add(dismiss);
    listen();
    return () => {
      const top = [...layers].at(-1);
      layers.delete(dismiss);
      if (!layers.size) {
        current?.destroy();
        current = undefined;
        waiting?.abort();
        waiting = undefined;
      } else if (top === dismiss) {
        listen();
      }
    };
  };
}

const stacks = new WeakMap<BackWindow, ReturnType<typeof backStack>>();

export function androidBack(view: BackWindow) {
  const { navigator, CloseWatcher } = view;
  if (!CloseWatcher || !onAndroid(navigator)) return;
  if (!stacks.has(view)) stacks.set(view, backStack(view, CloseWatcher));
  return stacks.get(view);
}

/**
 * On Android, while the popup is open: Back closes it, and the page does not refresh when pulled down. Back uses the
 * popup's own Escape handling, including draft cancellation and focus restoration. Serves as the popup's `ref`.
 */
export function watchPopupBack(popup: HTMLElement | null): (() => void) | undefined {
  const view = popup?.ownerDocument.defaultView;
  if (!popup || !view || !onAndroid(view.navigator)) return;
  const register = androidBack(view);
  const dismiss = () => popup.dispatchEvent(new view.KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true,
  }));
  let release: (() => void) | undefined;
  const hold = () => {
    const letGo = [register?.(dismiss), holdPull(view)];
    return () => letGo.forEach((end) => end?.());
  };
  const sync = () => {
    if (popup.hasAttribute('data-open')) release ??= hold();
    else {
      release?.();
      release = undefined;
    }
  };
  const observer = new view.MutationObserver(sync);
  observer.observe(popup, { attributeFilter: ['data-open'] });
  sync();
  return () => {
    observer.disconnect();
    release?.();
  };
}

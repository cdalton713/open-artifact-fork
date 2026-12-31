/**
 * Safari 27 on a Mac: a frame whose window loses the focus while nothing in it is focused does not quite let go of the
 * keyboard. It does once the focus has gone through an element of its own that then leaves the document. The page
 * hears nothing of that.
 */

/** Keys that take the person out of the frame, and how recent the last one has to be. */
const LEAVING_KEYS = ['Tab', 'Escape', 'F6'];
const LEFT_BY_KEY_MS = 1500;
const LEFT_BY_MOUSE_MS = 5000;
/** A Command shortcut this close to the blur is the system's: another app or window came to the front. */
const SYSTEM_KEY_MS = 500;

function isSafari27OnMac(): boolean {
  const { userAgent, vendor } = navigator;
  const version = Number.parseInt(userAgent.split('Version/')[1] ?? '', 10);
  if (!(version >= 27) || !vendor.startsWith('Apple')) return false;
  // An iPhone or an iPad has this property.
  return !CSS.supports('-webkit-touch-callout', 'default');
}

/** The elements the focus goes through, so that their events can be kept from the page. */
const passing = new WeakSet<EventTarget>();

/** An arrow key in a hidden radio button moves the focus, for a moment, into the document. */
function passThrough(doc: Document): void {
  const Sheet = doc.defaultView?.CSSStyleSheet;
  if (!Sheet) return;
  const host = doc.createElement('span');
  passing.add(host);
  const inside = host.attachShadow({ mode: 'closed' });
  const sheet = new Sheet();
  sheet.replaceSync(':host { all: initial !important; position: fixed !important; inset: 0 auto auto 0 !important; opacity: 0 !important }');
  inside.adoptedStyleSheets = [sheet];
  const radio = (): HTMLInputElement => {
    const input = doc.createElement('input');
    input.type = 'radio';
    inside.append(input);
    return input;
  };
  const from = radio();
  const to = radio();
  to.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // Behind an open modal dialog nothing can take the focus.
    const dialogs = doc.querySelectorAll('dialog:modal');
    (dialogs[dialogs.length - 1] ?? doc.documentElement).prepend(host);
    const box = to.getBoundingClientRect();
    const shows = inside.elementsFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2).includes(to);
    // Safari reads the key's older name.
    const down: KeyboardEventInit & { keyIdentifier: string } = { keyIdentifier: 'Down' };
    if (shows) from.dispatchEvent(new KeyboardEvent('keydown', down));
    host.remove();
  }, { once: true });
  to.click();
}

function watch(win: Window): void {
  const doc = win.document;
  let bodyFocused = doc.body?.matches(':focus') ?? false;
  /** Since the focus last moved. */
  let lastKey: KeyboardEvent | null = null;
  let lastInput: { ev: Event; leaves: boolean; within: number } | null = null;

  const letGo = (): void => {
    if (doc.body && doc.activeElement === doc.body && !bodyFocused && !doc.hasFocus()) passThrough(doc);
  };
  const windowAside = (at: number): boolean => {
    if (doc.hidden || doc.body?.matches(':window-inactive')) return true;
    return lastKey !== null && lastKey.metaKey && !lastKey.defaultPrevented && at - lastKey.timeStamp < SYSTEM_KEY_MS;
  };
  const personLeft = (at: number): boolean => {
    if (!lastInput) return false;
    const { ev, leaves, within } = lastInput;
    // A Command shortcut the page used for itself is no less a key of the person's.
    const used = 'metaKey' in ev && ev.metaKey === true && ev.type === 'keydown' && ev.defaultPrevented;
    return (leaves || used) && at - ev.timeStamp < within;
  };

  for (const type of ['focus', 'focusin'] as const) {
    win.addEventListener(type, (ev) => {
      if (ev.target && passing.has(ev.target)) {
        ev.stopImmediatePropagation();
        (ev.target as Element).remove();
        return;
      }
      lastKey = lastInput = null;
      if (ev.target === doc.body) bodyFocused = true;
    }, true);
  }
  win.addEventListener('focusout', (ev) => {
    lastKey = null;
    if (ev.target === doc.body) bodyFocused = false;
  }, true);
  win.addEventListener('keydown', (ev) => {
    lastKey = ev;
    if (ev.isTrusted) lastInput = { ev, leaves: LEAVING_KEYS.includes(ev.key), within: LEFT_BY_KEY_MS };
  }, true);
  for (const type of ['mouseover', 'mouseout'] as const) {
    win.addEventListener(type, (ev) => {
      if (ev.isTrusted) lastInput = { ev, leaves: type === 'mouseout' && ev.relatedTarget === null, within: LEFT_BY_MOUSE_MS };
    }, true);
  }
  win.addEventListener('blur', (ev) => {
    if (!ev.isTrusted || !doc.body || windowAside(ev.timeStamp)) return;
    if (personLeft(ev.timeStamp)) letGo();
    else setTimeout(letGo, 0);
  });
}

/** Watches this window and the frames of the artifact inside it, at any depth. */
export function letGoOfFocusInSafari(): void {
  if (!isSafari27OnMac()) return;
  const enter = (win: Window): void => {
    if (win.parent !== win) watch(win);
    const inner = (at: EventTarget | null): void => {
      const frame = at && 'contentDocument' in at ? (at as HTMLIFrameElement) : null;
      const view = frame?.localName === 'iframe' ? frame.contentDocument?.defaultView : null;
      if (view) enter(view);
    };
    win.document.addEventListener('load', (ev) => inner(ev.target), true);
    for (const frame of win.document.querySelectorAll('iframe')) inner(frame);
  };
  enter(window);
}

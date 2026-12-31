/**
 * What every behavior of a page shares (client/page.ts and the modules beside this one): the way to the shell and its
 * messages, the tab's storage, when the page is ready, its fragment, and finding an element again.
 */

import type { FrameBoot } from '../../wire.ts';

export const boot: Partial<FrameBoot> = (window as Window & { __OPEN_ARTIFACTS_FRAME?: FrameBoot }).__OPEN_ARTIFACTS_FRAME || {};
export const SHELL = boot.shellOrigin || '';
export const parentWin = window.parent;
export const framed = !!SHELL && !!parentWin && parentWin !== window;
/** Inside another page of the artifact (a frame of the same origin), not straight in the shell's frame. */
export const nested = ((): boolean => {
  try {
    return window.frameElement !== null;
  } catch {
    return true;
  }
})();

export type Fields = Record<string, unknown>;
export const isRecord = (value: unknown): value is Fields => value !== null && typeof value === 'object';

export function post(msg: Fields): void {
  if (!framed || nested) return;
  try {
    parentWin.postMessage(msg, SHELL);
  } catch {
    // the shell went away
  }
}

/** Handlers of the shell's messages, by the key that marks them. */
export const fromShell = new Map<string, (message: Fields) => void>();

/** Hands the shell's messages to their handlers. Called once, by client/page.ts. */
export function listenToShell(): void {
  window.addEventListener('message', (ev: MessageEvent<unknown>) => {
    if (ev.source !== parentWin || ev.origin !== SHELL || !isRecord(ev.data)) return;
    for (const [key, handle] of fromShell) {
      if (key in ev.data) {
        try {
          handle(ev.data);
        } catch {
          // one behavior failing leaves the others working
        }
        return;
      }
    }
  });
}

const session: Storage | null = (() => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
})();
export function readStored(key: string): unknown {
  try {
    const raw = session?.getItem(key);
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}
export function store(key: string, value: unknown): void {
  try {
    session?.setItem(key, JSON.stringify(value));
  } catch {
    // full, or no storage in this context
  }
}
export function unstore(key: string): void {
  try {
    session?.removeItem(key);
  } catch {
    // no storage
  }
}

export const nextFrame: (fn: () => void) => void = typeof requestAnimationFrame === 'function' ? (fn) => requestAnimationFrame(() => fn()) : (fn) => setTimeout(fn, 16);
export const loaded: Promise<void> = document.readyState === 'complete' ? Promise.resolve() : new Promise((done) => addEventListener('load', () => done(), { once: true }));
export const parsed: Promise<void> = document.readyState !== 'loading' ? Promise.resolve() : new Promise((done) => document.addEventListener('DOMContentLoaded', () => done(), { once: true }));
/** The shell shows this page: until then the version before it may still be the one in front, taking what the person does. */
export const inFront: Promise<void> = new Promise((done) => void fromShell.set('__frame_in_front', () => done()));

/** This page within the artifact: its path under `/_f/<ver>/`, `index.html` left off. */
export const pagePath = ((): string => {
  const m = /^\/_f\/[^/]{1,128}\/(.*)$/.exec(location.pathname);
  return withoutIndex(m ? m[1]! : location.pathname);
})();
function withoutIndex(path: string): string {
  return path.replace(/(^|\/)index\.html$/, '$1');
}

/**
 * The shell names this frame's window `{"tab": "<id>"}`: each tab of the shell keeps its own position. `keep`: this
 * is the person's own view of the artifact, so where they are is also remembered from one visit to the next. `within`: it
 * is shown inside another artifact. `path`: the page the shell's address opens, when that is not the first one.
 */
export const named = ((): Fields => {
  try {
    const value: unknown = JSON.parse(window.name);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
})();
/** The page the shell's address opens, as {@link pagePath} writes it. */
export const openedPath = typeof named.path === 'string' ? withoutIndex(named.path.replace(/\?.*$/s, '')) : '';
export const tab = typeof named.tab === 'string' && /^[0-9a-z]{1,32}$/.test(named.tab) ? named.tab : null;

/**
 * The address has a fragment that says where to be. A page with `<meta name="open-artifacts:fragment" content="no-jump">`
 * keeps its own state there: a fragment that names nothing on it is no place to go (a comment's still is).
 */
export const hasFragment = (): boolean => {
  try {
    const hash = location.hash;
    return hash.length > 1 && (hash.startsWith('#comment-') || !fragmentIsState(hash.slice(1)));
  } catch {
    return true;
  }
};
/** The fragment is what the page keeps there for itself: it says so, and names nothing on the page. */
export function fragmentIsState(fragment: string): boolean {
  const metas = document.querySelectorAll('meta[name="open-artifacts:fragment" i]');
  if (metas[metas.length - 1]?.getAttribute('content')?.trim().toLowerCase() !== 'no-jump') return false;
  return fragmentIds(fragment).every((id) => document.getElementById(id) === null && document.getElementsByName(id).length === 0);
}
/**
 * The ids a fragment may name, as the browser looks for them: as written, then decoded. A fragment that does not
 * decode (`#100%`) names only itself.
 */
export function fragmentIds(fragment: string): string[] {
  try {
    const decoded = decodeURIComponent(fragment);
    return decoded === fragment ? [fragment] : [fragment, decoded];
  } catch {
    return [fragment];
  }
}
/** The element the address's fragment names, if it says where to be and is short enough to keep for a reload. */
export function fragmentTarget(): Element | null {
  if (!hasFragment() || location.hash.length > 129) return null;
  for (const id of fragmentIds(location.hash.slice(1))) {
    const el = document.getElementById(id);
    if (el) return el;
  }
  return null;
}

export function scrollWindowTo(top: number): void {
  try {
    window.scrollTo({ top, left: 0, behavior: 'instant' });
  } catch {
    window.scrollTo(0, top);
  }
}

export function scrollBoxTo(box: Element, top: number, left: number): void {
  try {
    box.scrollTo({ top, left, behavior: 'instant' });
  } catch {
    box.scrollTop = top;
    box.scrollLeft = left;
  }
}

/** A selector that finds this element again in the same document: ids where there are some, else child positions. */
export function pathTo(el: Element): string | null {
  const steps: string[] = [];
  for (let at: Element | null = el, depth = 0; at && at !== document.documentElement && depth < 32; at = at.parentElement, depth++) {
    if (at.id && at.id.length <= 128) {
      steps.unshift(`#${CSS.escape(at.id)}`);
      return steps.join(' > ');
    }
    const parent: Element | null = at.parentElement;
    if (!parent) break;
    steps.unshift(`${at.localName}:nth-child(${Array.prototype.indexOf.call(parent.children, at) + 1})`);
  }
  return steps.length ? `:root > ${steps.join(' > ')}` : null;
}

export function find(selector: unknown): Element | null {
  if (typeof selector !== 'string' || !selector || selector.length > 2048) return null;
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/** A number for a text, to tell whether it is still the same without keeping it (FNV-1a). */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Links, forms and files: what would leave the page goes through the shell, and the artifact's own pages open in it.
 */

import { nested, pagePath, post } from './frame.ts';

/** The part of a path that names a version of the artifact (`/_f/<version>/`, which its pages are served under). */
function versionIn(path: string): string | null {
  const [, server, version, page] = path.split('/', 4);
  return server === '_f' && version && version.length <= 128 && page !== undefined ? `/_f/${version}/` : null;
}
/** Read each time: a page that takes a change of its files in place (`hot.accept`) moves to the new version. */
const pageRoot = (): URL | null => {
  const version = versionIn(location.pathname);
  return version === null ? null : new URL(version, location.origin);
};
export const isChromium = ((): boolean => {
  try {
    const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands;
    return Array.isArray(brands) && brands.some((b) => b?.brand === 'Chromium');
  } catch {
    return false;
  }
})();

/** The link an event went through, if any (an SVG `<a>` may hold its link as `xlink:href`). */
function linkOf(ev: Event): Element | null {
  for (const at of ev.composedPath ? ev.composedPath() : [ev.target]) {
    if (at instanceof Element && hrefOf(at) !== null) return at;
  }
  return null;
}
function hrefOf(el: Element): string | null {
  if (el.localName !== 'a' && el.localName !== 'area') return null;
  const href = el.getAttribute('href');
  if (href === null && el.namespaceURI === 'http://www.w3.org/2000/svg') return el.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  return href;
}
const targetOf = (el: Element): string => (el.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target') ?? '').toLowerCase();
/** Cmd, Ctrl or Shift, or the middle button: the person asked for a new tab. */
const asksNewTab = (ev: MouseEvent): boolean => ev.type === 'auxclick' || ev.metaKey || ev.ctrlKey || ev.shiftKey;
const opensElsewhere = (ev: MouseEvent, el: Element): boolean => asksNewTab(ev) || ev.altKey || !['', '_self', '_top', '_parent'].includes(targetOf(el));
const plainClick = (ev: MouseEvent, el: Element): boolean =>
  ev.button === 0 && !(ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) && !(el instanceof HTMLElement && el.isContentEditable);
function hasFrameNamed(name: string, win: Window = window): boolean {
  try {
    for (let i = 0; i < win.length; i++) {
      const child = win[i];
      if (child && (child.name.toLowerCase() === name || hasFrameNamed(name, child))) return true;
    }
    return false;
  } catch {
    return true;
  }
}
/** A plain click on a link that would open a new tab: `_blank`, or a target that names no frame of this page. */
function opensNewTab(ev: MouseEvent, el: Element): boolean {
  const target = targetOf(el);
  if (!plainClick(ev, el) || el.hasAttribute('download')) return false;
  return target === '_blank' || (!['', '_self'].includes(target) && (['_top', '_parent'].includes(target) || !hasFrameNamed(target)));
}
/** Read past any getter the page may have put on its own events. */
export const prevented = (ev: Event): boolean => Reflect.get(Event.prototype, 'defaultPrevented', ev) === true;
function urlOf(href: string, base: string = document.baseURI): URL | null {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

let lastBlocked = 0;
/** Tells the shell a link, form or file could not open here, so it can say so to the person (once a second at most). */
function blocked(kind: 'link' | 'form' | 'file'): void {
  const now = Date.now();
  if (now - lastBlocked < 1000) return;
  lastBlocked = now;
  post({ __frame_blocked: true, kind });
}

/** Whether the last input was a key: a link followed with Enter keeps focus on the keyboard path in the shell. */
let byKey = false;
const noteInput = (ev: Event): void => {
  if (!(ev as KeyboardEvent).repeat) byKey = ev.type === 'keydown';
};

/** An Enter went down here, not in the shell or before the focus came. */
let enterIsOurs = false;
/** An Enter held since before the focus came to the page (it opened something in the shell) does not press what has it. */
function onEnter(ev: KeyboardEvent): void {
  if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
  if (!ev.repeat) enterIsOurs = true;
  else if (!enterIsOurs) {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
}

const WEB = ['http:', 'https:'];
/** Links handed to another app; a sandboxed frame cannot follow them itself. */
const APPS = ['mailto:', 'sms:', 'tel:'];

/** The link `ev` followed off the page's origin with one of `protocols`, opened by the shell instead of this frame. */
function openOutside(ev: MouseEvent, protocols: string[]): void {
  const el = linkOf(ev);
  const href = el && hrefOf(el);
  if (!el || !href || href.trim()[0] === '#') return;
  const url = urlOf(href);
  if (!url || !protocols.includes(url.protocol) || url.origin === location.origin) return;
  if (protocols === APPS && !plainClick(ev, el)) return;
  Event.prototype.preventDefault.call(ev);
  post({ __frame_nav: true, url: url.href, rawHref: href, newTab: opensElsewhere(ev, el), ...(asksNewTab(ev) ? { newTabGesture: true } : {}), ...(ev.isTrusted ? { byKey } : {}) });
}

/** A web page opens in a new tab of the shell's window: the frame never leaves the artifact. */
function onOutsideLink(ev: MouseEvent): void {
  if (ev.type !== 'auxclick' || ev.button === 1) openOutside(ev, WEB);
}

/** An email or phone link opens in its app, unless the page did something of its own with the click (copied the address). */
function onAppLink(ev: MouseEvent): void {
  if (!prevented(ev)) openOutside(ev, APPS);
}

/** A fragment link is told to the shell, which opens it in a new tab when the person asked for one. */
function onFragmentLink(ev: MouseEvent): void {
  if (prevented(ev) || (ev.type === 'auxclick' && ev.button !== 1)) return;
  const el = linkOf(ev);
  const href = el && hrefOf(el);
  if (!el || !href || href[0] !== '#' || href.length < 2) return;
  const url = urlOf(href);
  if (url && url.origin === location.origin) post({ __frame_nav: true, url: url.href, rawHref: href, newTab: asksNewTab(ev) || ev.altKey });
}

/** Under a `<base href>`, a fragment link would leave the page: it goes to the fragment of this page instead. */
function onBasedFragment(ev: MouseEvent): void {
  if (prevented(ev)) return;
  const el = linkOf(ev);
  if (!el || !plainClick(ev, el) || el.hasAttribute('download')) return;
  const href = hrefOf(el)?.trim();
  if (!href || href[0] !== '#' || !['', '_self'].includes((el.getAttribute('target') ?? '').toLowerCase())) return;
  const here = urlOf(href, location.href);
  const based = urlOf(href);
  if (!here || !based || here.href === based.href) return;
  ev.preventDefault();
  location.assign(here.href);
}

/** Opens another page of the artifact in this frame; what cannot open here is told to the shell. */
function openInArtifact(url: URL): void {
  const root = pageRoot();
  if (!root) return;
  const fromRoot = !url.pathname.startsWith('/_');
  const to = fromRoot ? new URL(`.${url.pathname}${url.search}${url.hash}`, root) : url;
  const version = versionIn(to.pathname);
  const toPath = to.pathname.slice(version?.length ?? 0).replace(/(^|\/)index\.html$/, '$1');
  const samePage = to.search === '' && version !== null && toPath === pagePath;
  if (samePage && (fromRoot || to.hash !== '')) location.assign(new URL(to.hash || '#', location.href).href);
  else if (samePage || version === null) blocked('link');
  else if (/\.html?$|\/$/i.test(to.pathname)) void openIfThere(to.href);
  else blocked(fromRoot ? 'link' : 'file');
}
async function openIfThere(href: string): Promise<void> {
  try {
    if ((await fetch(href, { method: 'HEAD' })).ok) {
      location.assign(href);
      return;
    }
  } catch {
    // not served
  }
  blocked('link');
}

/** Whether an address leads out of the artifact's pages and out of the server's own paths (`/_runtime/…`). */
const leavesArtifact = ({ pathname }: URL): boolean => versionIn(pathname) === null && (!pathname.startsWith('/_') || pathname === '/_f' || pathname.startsWith('/_f/'));

/** A page of this version other than the one on screen and the artifact's first page (which is always there). */
function isAnotherPage(url: URL): boolean {
  const root = pageRoot();
  return !!root && url.host === location.host && url.pathname !== location.pathname && url.pathname.startsWith(root.pathname) && !/^(index\.html)?$/.test(url.pathname.slice(root.pathname.length));
}

/** How long the server has to say that a page is missing, before the reader goes there anyway. */
const MISSING_WAIT_MS = 1500;

/**
 * Goes on to the page `stopped` led to, unless the artifact has no such page: the reader stays where they are and is
 * told, instead of ending on a bare "Not found". Nothing happens when the page went elsewhere meanwhile.
 */
async function goUnlessMissing(stopped: Navigating, kind: 'link' | 'form'): Promise<void> {
  let elsewhere = false;
  const onNavigate = (ev: Event): void => {
    const nav = ev as Navigating;
    if (!nav.destination.sameDocument && nav.downloadRequest === null) elsewhere = true;
  };
  navigation?.addEventListener('navigate', onNavigate);
  let missing = false;
  try {
    const answer = await fetch(stopped.destination.url, { method: 'HEAD', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(MISSING_WAIT_MS) });
    missing = answer.status === 404 || answer.status === 400;
  } catch {
    // No answer in time says nothing about the page.
  }
  navigation?.removeEventListener('navigate', onNavigate);
  if (elsewhere) return;
  if (missing) blocked(kind);
  else location.assign(stopped.destination.url);
}

/** A form is about to be sent within this origin: nothing here takes a POST, and a GET may ask for a missing page. */
function onFormSent(ev: FormDataEvent): void {
  if (!pageRoot()) return;
  const form = ev.target;
  const sentBy = (el: Element | null | undefined): boolean => !!el && (el === form || (el as Partial<HTMLButtonElement>).form === form);
  takeNavigation(
    ev,
    (nav) => {
      const url = urlOf(nav.destination.url);
      if (!url || url.host !== location.host || nav.destination.sameDocument) return false;
      return nav.formData !== null || (sentBy(nav.sourceElement) && (leavesArtifact(url) || isAnotherPage(url)));
    },
    (nav) => {
      if (nav.formData !== null || leavesArtifact(new URL(nav.destination.url))) blocked('form');
      else void goUnlessMissing(nav, 'form');
    },
  );
}

/**
 * Links between the artifact's pages stay in it: a root-relative link (`/about.html`) opens that page of the
 * artifact, and a link that would open a new tab opens its page here. A page the artifact does not have is told.
 */
function onArtifactLink(ev: MouseEvent): void {
  if (prevented(ev) || !pageRoot() || nested) return;
  const el = linkOf(ev);
  const href = el && hrefOf(el)?.trim();
  if (!el || !href) return;
  const newTab = opensNewTab(ev, el);
  if (href[0] === '#') {
    if (newTab) {
      ev.preventDefault();
      location.assign(new URL(href, location.href).href);
    }
    return;
  }
  const url = urlOf(href);
  if (!url || url.host !== location.host) return;
  if (newTab) {
    ev.preventDefault();
    openInArtifact(url);
    return;
  }
  const sameDocument = url.hash !== '' && url.pathname === location.pathname && url.search === location.search;
  if (sameDocument || !plainClick(ev, el) || el.hasAttribute('download') || !['', '_self'].includes(targetOf(el))) return;
  const toHere = (nav: Navigating): boolean => nav.destination.url === url.href;
  if (leavesArtifact(url)) {
    if (takeNavigation(ev, toHere, () => openInArtifact(url))) return;
    ev.preventDefault();
    openInArtifact(url);
  } else if (isAnotherPage(url)) takeNavigation(ev, toHere, (nav) => void goUnlessMissing(nav, 'link'));
}

type Navigating = Event & {
  destination: { url: string; sameDocument: boolean };
  navigationType: string;
  downloadRequest: string | null;
  formData: FormData | null;
  sourceElement?: Element | null;
  intercept(...args: unknown[]): void;
};
const navigation = (window as Window & { navigation?: EventTarget }).navigation;
const routed = new WeakSet<Event>();
let watchedProto: { intercept(...args: unknown[]): void } | null = null;
/**
 * Stops the navigation that `ev` leads to and gives it to `take`, unless the page's own router took it (one that calls
 * `navigation.intercept`). False where the browser has no Navigation API.
 */
function takeNavigation(ev: Event, expected: (nav: Navigating) => boolean, take: (nav: Navigating) => void): boolean {
  const proto = (window as Window & { NavigateEvent?: { prototype: Navigating } }).NavigateEvent?.prototype;
  if (!(navigation instanceof EventTarget) || !proto || typeof proto.intercept !== 'function') return false;
  if (watchedProto !== proto) {
    watchedProto = proto;
    const intercept = proto.intercept;
    proto.intercept = function (this: Navigating, ...args: unknown[]) {
      intercept.apply(this, args);
      routed.add(this);
    };
  }
  // Added now, so it hears the navigation after the page's own listeners.
  const onNavigate = (event: Event): void => {
    const nav = event as Navigating;
    if (!expected(nav)) return;
    navigation.removeEventListener('navigate', onNavigate);
    if (routed.has(nav) || prevented(nav) || prevented(ev)) return;
    nav.preventDefault();
    take(nav);
  };
  navigation.addEventListener('navigate', onNavigate);
  setTimeout(() => navigation.removeEventListener('navigate', onNavigate), 1000);
  return true;
}

/** A PDF of the artifact opened in the frame would replace the page with a viewer that does not work here. */
function onPdfLink(ev: MouseEvent): void {
  if (prevented(ev)) return;
  const el = linkOf(ev);
  const href = el && hrefOf(el)?.trim();
  if (!el || !href || el.hasAttribute('download') || !plainClick(ev, el)) return;
  const target = targetOf(el);
  if (!['', '_self', '_blank'].includes(target) || (target !== '_blank' && !isChromium)) return;
  const url = urlOf(href);
  if (!url || url.origin !== location.origin || !/\.pdf$/i.test(url.pathname)) return;
  ev.preventDefault();
  blocked('file');
}

/** Whether a form is what goes there. `guess`: what to think where the browser does not say what started a navigation. */
function byForm({ formData, sourceElement: source }: Navigating, guess: boolean): boolean {
  if (formData !== null) return true;
  if (source === undefined) return guess;
  // The source is the form, or the button that sent it.
  return source !== null && (source instanceof HTMLFormElement || 'form' in source);
}
/** The person did something on the page a moment ago (true where the browser cannot tell). */
const justPressed = (): boolean => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false;

/**
 * Whatever else would take the frame off the artifact (a script setting `location`, a form sent elsewhere) is
 * stopped where the browser has the Navigation API: a link goes to the shell to open, a form is told to the person.
 */
function watchNavigations(): void {
  if (!(navigation instanceof EventTarget) || !('currentEntry' in navigation)) return;
  // Outside Chromium, any other scheme is left to the browser.
  const stopped = [...WEB, ...APPS, 'blob:', 'data:', 'about:'];
  navigation.addEventListener('navigate', (event) => {
    const nav = event as Navigating;
    if (nav.defaultPrevented || !nav.cancelable || nav.navigationType === 'traverse' || nav.downloadRequest !== null) return;
    const url = urlOf(nav.destination.url);
    if (!url || !(isChromium || stopped.includes(url.protocol)) || (url.protocol === location.protocol && url.host === location.host)) return;
    nav.preventDefault();
    const web = WEB.includes(url.protocol);
    const form = byForm(nav, web && url.search !== '');
    if (!form && (web || APPS.includes(url.protocol))) post({ __frame_nav: true, url: url.href, rawHref: url.href, newTab: false });
    else if (justPressed()) blocked(form ? 'form' : 'link');
  });
}

/**
 * `window.open` where the page may open no window (a restricted page's frame, on a site or of an installed type): the
 * shell is asked to open the web page, as it is for a link. Elsewhere the browser opens it, or blocks it as a pop-up,
 * and the shell does nothing (`windowOpen`).
 */
function askForWindows(): void {
  const open = window.open;
  window.open = function (this: unknown, ...args: Parameters<typeof open>): Window | null {
    let opened: Window | null = null;
    try {
      opened = Reflect.apply(open, this ?? window, args);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'InvalidAccessError') throw error;
    }
    const url = opened || args[0] === undefined ? null : urlOf(String(args[0]));
    const target = String(args[1] ?? '').toLowerCase();
    const newWindow = ['', '_blank'].includes(target) || (!['_self', '_parent', '_top'].includes(target) && !hasFrameNamed(target));
    if (url && newWindow && justPressed() && WEB.includes(url.protocol) && url.origin !== location.origin) post({ __frame_nav: true, url: url.href, newTab: true, windowOpen: true });
    return opened;
  };
}

/** Watches where the page's links, forms and scripts lead. Called once, by client/page.ts, in the shell's own frame. */
export function followLinks(): void {
  addEventListener('keydown', noteInput, true);
  addEventListener('keydown', onEnter, true);
  addEventListener('blur', () => (enterIsOurs = false));
  addEventListener('pointerdown', noteInput, true);
  addEventListener('click', onOutsideLink, true);
  addEventListener('auxclick', onOutsideLink, true);
  addEventListener('click', onAppLink);
  addEventListener('click', onFragmentLink);
  addEventListener('auxclick', onFragmentLink);
  addEventListener('click', onBasedFragment);
  addEventListener('click', onArtifactLink);
  addEventListener('click', onPdfLink);
  addEventListener('formdata', onFormSent, true);
  askForWindows();
  watchNavigations();
}

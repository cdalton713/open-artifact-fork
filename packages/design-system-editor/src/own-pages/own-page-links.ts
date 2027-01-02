/**
 * What a press on a link does in one of the system's own pages. The page is
 * shown from text, so a link must never take its frame somewhere else: it
 * opens outside, moves within the page, goes to another page's section, or
 * saves a file.
 */

import { canOpenLink } from '@openartifactsai/ui/link-card';

export type LinkChoice =
  | { kind: 'outside'; url: string }
  /** A place in this page; `hash` is empty or starts with `#`. */
  | { kind: 'within'; hash: string }
  | { kind: 'page'; url: string }
  | { kind: 'save'; url: string; filename: string }
  | { kind: 'leave' };

/** What the frame tells the editor. */
export type PageLinkMessage =
  | { kind: 'outside'; url: string }
  | { kind: 'page'; url: string }
  | { kind: 'save'; filename: string; file: Blob }
  | { kind: 'project'; filename: string; url: string; version: number }
  | { kind: 'unsaved'; filename: string };

/**
 * `written` is the link's address as the page wrote it, `resolved` the whole
 * URL it comes to. Runs inside the frame too, so it uses nothing outside its
 * own body.
 */
export function chooseLink(written: string, resolved: string, download: string | null, pageUrl: string): LinkChoice {
  let target: URL;
  let page: URL;
  try {
    target = new URL(resolved);
    page = new URL(pageUrl);
  } catch {
    return { kind: 'leave' };
  }
  const web = ['http:', 'https:', 'mailto:', 'tel:'].includes(target.protocol);
  if (web && target.origin !== page.origin) return { kind: 'outside', url: target.href };

  let path = target.pathname;
  if (path.endsWith('/')) path += 'index.html';
  let last = path.slice(path.lastIndexOf('/') + 1);
  try {
    last = decodeURIComponent(last);
  } catch {
    // Kept as written.
  }
  const stored = target.protocol === 'data:' || target.protocol === 'blob:';
  const named = download || (stored ? '' : last) || 'download';
  if (download !== null) return { kind: 'save', url: target.href, filename: named };
  if (written === '' || written.startsWith('#')) return { kind: 'within', hash: written };
  if (!web) return { kind: 'leave' };
  if (target.href.startsWith(`${page.href}#`)) return { kind: 'within', hash: target.hash };
  if (path === page.pathname) return { kind: 'within', hash: '' };
  if (/\.html?$/i.test(last) || !last.includes('.')) {
    // A folder's link and an address with no extension both name a page.
    return { kind: 'page', url: target.origin + path + target.hash };
  }
  return { kind: 'save', url: target.href, filename: named };
}

interface LinkElement {
  localName?: string;
  baseURI?: string;
  isConnected?: boolean;
  getAttribute?(name: string): string | null;
}

interface PressEvent {
  type: string;
  defaultPrevented: boolean;
  preventDefault(): void;
  composedPath(): unknown[];
}

interface Clickable {
  isConnected: boolean;
  addEventListener(type: 'click', listener: (event: PressEvent) => void, options: { once: true }): void;
}

/** The parts of a page frame's window the link watch touches. */
export interface LinkWindow {
  addEventListener(type: 'click', listener: (event: PressEvent) => void): void;
  location: { hash: string };
  scrollTo(x: number, y: number): void;
  fetch(url: string): Promise<{ ok: boolean; blob(): Promise<Blob> }>;
  HTMLAnchorElement: { prototype: { click(): void; dispatchEvent(event: Event): boolean } };
}

/**
 * Runs inside the page's frame, so it must not use anything outside its own
 * body: `choose` is handed to it.
 */
export function watchLinks(frame: LinkWindow, pageUrl: string, send: (message: PageLinkMessage) => void, choose: typeof chooseLink, version: number | null = null): void {
  const press = (event: PressEvent): void => {
    // The page's own script has taken the press.
    if (event.defaultPrevented) return;
    const link = (event.composedPath() as LinkElement[]).find((node) => node.localName === 'a' || node.localName === 'area');
    if (!link?.getAttribute) return;
    const written = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    if (written === null) return;
    let resolved: string;
    try {
      resolved = new URL(written, link.baseURI).href;
    } catch {
      return;
    }
    const choice = choose(written.trim(), resolved, link.getAttribute('download'), pageUrl);
    if (choice.kind === 'leave') return;
    event.preventDefault();
    if (choice.kind === 'within') {
      // Setting the hash stays in this document, where following the link would load the base address.
      if (choice.hash.length > 1) frame.location.hash = choice.hash;
      else frame.scrollTo(0, 0);
    } else if (choice.kind === 'save') {
      const { filename } = choice;
      if (version !== null && /^https?:/.test(choice.url)) {
        send({ kind: 'project', url: choice.url, filename, version });
        return;
      }
      // Fetched at once: a page often lets go of its object URL right after the press.
      frame
        .fetch(choice.url)
        .then((response) => {
          if (!response.ok) throw new Error('not found');
          return response.blob();
        })
        .then(
          (file) => send({ kind: 'save', filename, file }),
          () => send({ kind: 'unsaved', filename }),
        );
    } else send(choice);
  };
  frame.addEventListener('click', press);

  // A link a script made and never put in the page sends its press to no one else.
  const anchors = frame.HTMLAnchorElement.prototype;
  const click = anchors.click;
  const dispatch = anchors.dispatchEvent;
  anchors.click = function (this: Clickable): void {
    if (!this.isConnected) this.addEventListener('click', press, { once: true });
    click.call(this);
  };
  anchors.dispatchEvent = function (this: Clickable, event: Event): boolean {
    if (!this.isConnected && event.type === 'click') this.addEventListener('click', press, { once: true });
    return dispatch.call(this, event);
  };
}

const inline = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

/** The `<script>` an own page gets before its own markup. Its messages carry `id`. */
export function pageLinkScript(pageUrl: string, id: string, version: number | null = null): string {
  return `<script>(${watchLinks.toString()})(window,${inline(pageUrl)},function(link){parent.postMessage({openArtifactsPageLink:link,id:${inline(id)}},'*')},${chooseLink.toString()},${version})</script>`;
}

/** The file an address names, as a person reads it. */
export function linkName(url: string): string {
  const last = url.split(/[?#]/)[0]!.split('/').at(-1)!;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** The frame reports external addresses. The editor decides which ones can open. */
export function pageMayOpen(url: string, host: string): boolean {
  if (/\s/.test(url) || !canOpenLink(url)) return false;
  const target = new URL(url);
  if (target.protocol === 'mailto:') {
    const [addresses, fields] = url.slice('mailto:'.length).split('?', 2);
    if (url.includes('#') || !addresses?.split(',').every((to) => /^[^@%/&]+@[^@%/&]+$/.test(to))) return false;
    return fields === undefined || fields.split('&').every((field) => /^(?:cc|bcc|body|subject)=/i.test(field));
  }
  const { hostname } = target;
  if (!/^https?:\/\//i.test(url) || target.username || target.password || hostname.endsWith('.') || hostname === host) return false;
  const domain = host.split('.').slice(1).join('.');
  return !domain.includes('.') || (hostname !== domain && !hostname.endsWith('.' + domain));
}

/** Match a whole project path. A missing page in a subfolder must not open a namesake at the root. */
export function linkedPage(url: string, projectRoot: string, pages: readonly string[]): string | null {
  try {
    const target = new URL(url);
    const root = new URL(projectRoot);
    if (target.origin !== root.origin) return null;
    const prefix = target.pathname.startsWith(root.pathname) ? root.pathname : '/';
    const path = decodeURIComponent(target.pathname.slice(prefix.length));
    return pages.includes(path) ? path : null;
  } catch {
    return null;
  }
}

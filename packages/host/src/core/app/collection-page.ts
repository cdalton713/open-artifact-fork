/**
 * The collection page: `GET /c/<id>` and `GET /c/<id>/<artifact id>` on the app origin.
 *
 * Who sees what is exactly what `GET site.collection` decides ({@link collectionAsSeen}): the rail lists the artifacts
 * of the collection the person can open, and nothing else. A collection they cannot see (unknown, no role on it, in
 * the trash for anyone but those who manage it, collections off) answers as `/a/<id>` does for an artifact they cannot
 * open: the sign-in page for someone not signed in, the same "No access" page for anyone else. An artifact id that is
 * not one of the items they see goes back to `/c/<id>` (302, `no-store`).
 *
 * The page is the Shell's own document, served at the collection's address with the rail written into it by the
 * server: the open item (the first one at `/c/<id>`) is booted exactly as `/a/<id>` boots it (the same Shell, the same
 * principal and role, the same page token, the same CSP with the artifact's content origin), so nothing about framing
 * changes: the Shell is never put in a frame, and `/a/<id>` keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
 * The rail is plain HTML and CSS (no script): each item is a link, and moving between them is a navigation. Below
 * {@link NARROW_PX} the rail is a drawer (the HTML `popover` attribute: it opens from a bar with the title, the
 * position and previous / next links, and closes on Escape or a click outside, with the focus put in it and given
 * back), so it works with JavaScript off too. A collection with nothing to open shows the rail and a sentence, no Shell.
 *
 * A link preview gets nothing of the collection unless it is public (and the site allows public access): then its
 * title and description go in the Open Graph tags. The text is in the language of the host's own pages.
 */

import { ARTIFACT_ID, COLLECTION_ID, type ShellBoot, type SiteCollectionItem } from '@openartifactsai/protocol';
import { escapeHtml, pageLanguage, type PageLanguage } from '../auth/pages.ts';
import { SIGN_IN_PATH } from '../auth/routes.ts';
import type { Router } from '../http.ts';
import { collectionAsSeen, type SeenCollection } from './collections.ts';
import { noAccessPage, SHELL_BOOT_PLACEHOLDER, signInRedirect } from './pages.ts';
import { builtPage, inlineBoot } from './security.ts';
import type { AppCtx } from './services.ts';
import { collectionPath } from './share.ts';
import { live, shellBoot, visit } from './views.ts';

/** Below this width (CSS pixels) the rail is a drawer. */
export const NARROW_PX = 720;

/** The drawer's element id (the bar's button opens it with `popovertarget`). */
const DRAWER_ID = 'oa-c-drawer';

const WORDS = {
  en: {
    collection: 'Collection',
    count: (n: number) => (n === 1 ? '1 artifact' : `${n} artifacts`),
    home: 'Your artifacts',
    list: 'Artifacts in this collection',
    show: 'Show the list',
    close: 'Close the list',
    previous: 'Previous',
    next: 'Next',
    position: (at: number, of: number) => `${at} of ${of}`,
    empty: 'There is nothing in this collection you can open yet.',
  },
  zh: {
    collection: '合集',
    count: (n: number) => `${n} 个 artifact`,
    home: '你的 artifact',
    list: '合集里的 artifact',
    show: '显示列表',
    close: '关闭列表',
    previous: '上一个',
    next: '下一个',
    position: (at: number, of: number) => `第 ${at} 个，共 ${of} 个`,
    empty: '这个合集里还没有你能打开的 artifact。',
  },
} satisfies Record<PageLanguage, unknown>;

type Words = (typeof WORDS)[PageLanguage];

/** The items in the order the rail shows them: those in no section first, then each section in the collection's order. */
export function railOrder(sections: readonly string[], items: readonly SiteCollectionItem[]): Array<{ section: string | null; items: SiteCollectionItem[] }> {
  const groups: Array<{ section: string | null; items: SiteCollectionItem[] }> = [{ section: null, items: items.filter((item) => item.section === null) }];
  for (const section of sections) groups.push({ section, items: items.filter((item) => item.section === section) });
  return groups.filter((group) => group.items.length > 0);
}

// ---- type marks ----------------------------------------------------------------------------------------------------

/** A small drawing for each built-in type (24 by 24, stroked in the text colour); any other type gets a square. */
const MARKS: Record<string, string> = {
  slides: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
  docs: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 11h6M9 15h6"/>',
  sheets: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/>',
  whiteboard: '<path d="M4 17c3-7 6 3 9-4s5 1 7-3"/><path d="M4 21h16"/>',
  design: '<rect x="3" y="3" width="12" height="12" rx="2"/><rect x="9" y="9" width="12" height="12" rx="2"/>',
  'design-system': '<circle cx="7" cy="8" r="3"/><circle cx="17" cy="8" r="3"/><circle cx="12" cy="17" r="3"/>',
  data: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  motion: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
  page: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
};
const OTHER_MARK = '<rect x="4" y="4" width="16" height="16" rx="3"/>';

function markOf(type: string): string {
  return (
    `<svg class="oa-c-mark" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${MARKS[type] ?? OTHER_MARK}</svg>`
  );
}

const ICON_LIST = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';
const ICON_PREVIOUS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>';

// ---- the rail ------------------------------------------------------------------------------------------------------

/**
 * The rail's style. Its colours are the Shell's (light, dark by the system, or the theme the Shell sets on `<html>`).
 * The page's own layout moves aside for it: the body gets the rail's width (or the bar's height) as padding, so the
 * Shell's `#root` (100% of the body) fills the rest; the Shell's loading cover moves with it.
 */
const RAIL_CSS = `
:root { --oa-c-canvas: #f2f2f0; --oa-c-surface: #ffffff; --oa-c-line: rgb(0 0 0 / 0.1); --oa-c-fg: #1c1c1a; --oa-c-muted: #5c5c57; --oa-c-subtle: #8a8a84; --oa-c-hover: rgb(0 0 0 / 0.05); --oa-c-current: rgb(0 0 0 / 0.08); --oa-c-focus: #c96442; --oa-c-rail: 272px; --oa-c-bar: 48px; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --oa-c-canvas: #1a1a19; --oa-c-surface: #242423; --oa-c-line: rgb(255 255 255 / 0.1); --oa-c-fg: #ededeb; --oa-c-muted: #a8a8a3; --oa-c-subtle: #7c7c77; --oa-c-hover: rgb(255 255 255 / 0.06); --oa-c-current: rgb(255 255 255 / 0.1); } }
:root[data-theme="dark"] { --oa-c-canvas: #1a1a19; --oa-c-surface: #242423; --oa-c-line: rgb(255 255 255 / 0.1); --oa-c-fg: #ededeb; --oa-c-muted: #a8a8a3; --oa-c-subtle: #7c7c77; --oa-c-hover: rgb(255 255 255 / 0.06); --oa-c-current: rgb(255 255 255 / 0.1); }
html, body { height: 100%; margin: 0; }
body { box-sizing: border-box; background: var(--oa-c-canvas); }
.oa-c-rail, .oa-c-bar, .oa-c-drawer, .oa-c-empty { box-sizing: border-box; color: var(--oa-c-fg); font: 13px/1.45 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.oa-c-rail *, .oa-c-bar *, .oa-c-drawer *, .oa-c-empty * { box-sizing: border-box; }
.oa-c-rail { position: fixed; z-index: 30; top: 0; bottom: 0; left: 0; width: var(--oa-c-rail); display: flex; flex-direction: column; background: var(--oa-c-surface); border-right: 1px solid var(--oa-c-line); overflow: hidden; }
.oa-c-head { flex: none; padding: 14px 16px 12px; border-bottom: 1px solid var(--oa-c-line); }
.oa-c-home { display: inline-flex; align-items: center; gap: 4px; margin: 0 0 8px -2px; color: var(--oa-c-muted); text-decoration: none; font-size: 12px; border-radius: 6px; padding: 2px 4px 2px 2px; }
.oa-c-home:hover { color: var(--oa-c-fg); background: var(--oa-c-hover); }
.oa-c-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.oa-c-desc { margin: 6px 0 0; color: var(--oa-c-muted); white-space: pre-line; overflow-wrap: anywhere; max-height: 9em; overflow: auto; }
.oa-c-count { margin: 6px 0 0; color: var(--oa-c-subtle); font-size: 12px; }
.oa-c-items { flex: 1; min-height: 0; overflow: auto; padding: 8px 8px 16px; }
.oa-c-section { margin: 14px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--oa-c-subtle); overflow-wrap: anywhere; }
.oa-c-list { list-style: none; margin: 0; padding: 0; }
.oa-c-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; color: var(--oa-c-fg); text-decoration: none; min-height: 32px; }
.oa-c-item:hover { background: var(--oa-c-hover); }
.oa-c-item[aria-current="page"] { background: var(--oa-c-current); font-weight: 600; }
.oa-c-item span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oa-c-mark { flex: none; display: block; color: var(--oa-c-muted); }
.oa-c-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.oa-c-rail a:focus-visible, .oa-c-bar a:focus-visible, .oa-c-bar button:focus-visible, .oa-c-drawer a:focus-visible, .oa-c-drawer button:focus-visible { outline: 2px solid var(--oa-c-focus); outline-offset: 1px; }
.oa-c-bar { display: none; }
.oa-c-drawer { display: none; }
.oa-c-drawer-nav { display: contents; }
.oa-c-empty { display: flex; align-items: center; justify-content: center; height: 100%; padding: 32px; text-align: center; color: var(--oa-c-muted); font-size: 15px; }
.oa-c-empty p { margin: 0; max-width: 28em; }
@media (min-width: ${NARROW_PX}px) {
  body { padding-left: var(--oa-c-rail); }
  body > #oa-preboot, body > #oa-preboot-error { left: var(--oa-c-rail); }
}
@media (max-width: ${NARROW_PX - 0.02}px) {
  body { padding-top: var(--oa-c-bar); }
  body > #oa-preboot, body > #oa-preboot-error { top: var(--oa-c-bar); }
  .oa-c-rail { display: none; }
  .oa-c-bar { position: fixed; z-index: 30; top: 0; left: 0; right: 0; height: var(--oa-c-bar); display: flex; align-items: center; gap: 4px; padding: 0 6px; background: var(--oa-c-surface); border-bottom: 1px solid var(--oa-c-line); }
  .oa-c-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--oa-c-fg); font: inherit; text-align: left; cursor: pointer; }
  .oa-c-open:hover { background: var(--oa-c-hover); }
  .oa-c-open svg { flex: none; }
  .oa-c-bar-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .oa-c-pos { flex: none; color: var(--oa-c-subtle); font-variant-numeric: tabular-nums; }
  .oa-c-step { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 8px; color: var(--oa-c-fg); text-decoration: none; }
  .oa-c-step:hover { background: var(--oa-c-hover); }
  .oa-c-step[aria-disabled="true"] { color: var(--oa-c-subtle); opacity: 0.45; }
  .oa-c-drawer:popover-open { display: block; position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: transparent; overflow: hidden; }
  .oa-c-scrim { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; background: rgb(0 0 0 / 0.35); cursor: default; }
  .oa-c-drawer .oa-c-drawer-nav { position: relative; display: flex; flex-direction: column; width: min(320px, 86vw); height: 100%; background: var(--oa-c-surface); border-right: 1px solid var(--oa-c-line); overflow: hidden; }
  .oa-c-drawer .oa-c-head { position: relative; padding-right: 48px; }
  .oa-c-close { position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 0; border-radius: 8px; background: transparent; color: var(--oa-c-muted); cursor: pointer; }
  .oa-c-close:hover { background: var(--oa-c-hover); color: var(--oa-c-fg); }
}
`;

/** What the rail is drawn from. */
interface RailInput {
  seen: SeenCollection;
  /** The open item's artifact id, or null (nothing to open). */
  open: string | null;
  /** Whether the person manages the collection (its owner or a site admin, signed in): a link home. */
  manager: boolean;
  typeTitle: (type: string) => string;
  w: Words;
}

/** The rail's header and list (written twice: the wide rail and the narrow drawer; only one of them shows). */
function railBody(input: RailInput, inDrawer: boolean): string {
  const { seen, open, manager, w } = input;
  const { collection, view } = seen;
  const base = collectionPath(collection.id);
  const head =
    `<div class="oa-c-head">` +
    (manager ? `<a class="oa-c-home" href="/">${ICON_BACK}${escapeHtml(w.home)}</a>` : '') +
    (inDrawer ? `<button type="button" class="oa-c-close" popovertarget="${DRAWER_ID}" popovertargetaction="hide" aria-label="${escapeHtml(w.close)}">${ICON_CLOSE}</button>` : '') +
    `<${inDrawer ? 'p' : 'h1'} class="oa-c-title">${escapeHtml(collection.title)}</${inDrawer ? 'p' : 'h1'}>` +
    (collection.description ? `<p class="oa-c-desc">${escapeHtml(collection.description)}</p>` : '') +
    `<p class="oa-c-count">${escapeHtml(w.count(view.items.length))}</p>` +
    `</div>`;
  const groups = railOrder(collection.sections, view.items)
    .map((group) => {
      const items = group.items
        .map((item) => {
          const current = item.artifact === open;
          return (
            `<li><a class="oa-c-item" href="${escapeHtml(`${base}/${item.artifact}`)}"${current ? ' aria-current="page"' : ''}${current && inDrawer ? ' autofocus' : ''}>` +
            `${markOf(item.type)}<span>${escapeHtml(item.title || item.artifact)}</span><span class="oa-c-sr"> (${escapeHtml(input.typeTitle(item.type))})</span></a></li>`
          );
        })
        .join('');
      return (group.section !== null ? `<p class="oa-c-section">${escapeHtml(group.section)}</p>` : '') + `<ul class="oa-c-list">${items}</ul>`;
    })
    .join('');
  return `${head}<div class="oa-c-items">${groups}</div>`;
}

/** The narrow screen's bar: the drawer's button (title and position), previous and next. */
function railBar(input: RailInput): string {
  const { seen, open, w } = input;
  const ordered = railOrder(seen.collection.sections, seen.view.items).flatMap((group) => group.items);
  const at = open ? ordered.findIndex((item) => item.artifact === open) : -1;
  const base = collectionPath(seen.collection.id);
  const step = (index: number, label: string, icon: string, rel: string): string => {
    const item = index >= 0 ? ordered[index] : undefined;
    return item
      ? `<a class="oa-c-step" href="${escapeHtml(`${base}/${item.artifact}`)}" rel="${rel}" aria-label="${escapeHtml(label)}">${icon}</a>`
      : `<span class="oa-c-step" aria-disabled="true" role="link" aria-label="${escapeHtml(label)}">${icon}</span>`;
  };
  const position = at >= 0 ? `<span class="oa-c-pos" aria-label="${escapeHtml(w.position(at + 1, ordered.length))}">${at + 1} / ${ordered.length}</span>` : '';
  return (
    `<header class="oa-c-bar">` +
    `<button type="button" class="oa-c-open" popovertarget="${DRAWER_ID}" aria-label="${escapeHtml(`${w.show}: ${seen.collection.title}`)}">${ICON_LIST}<span class="oa-c-bar-title">${escapeHtml(seen.collection.title)}</span>${position}</button>` +
    (at >= 0 ? step(at - 1, w.previous, ICON_PREVIOUS, 'prev') + step(at + 1 < ordered.length ? at + 1 : -1, w.next, ICON_NEXT, 'next') : '') +
    `</header>`
  );
}

/** Everything the page puts before the Shell's root: the wide rail, the narrow bar and its drawer. */
function railHtml(input: RailInput): string {
  return (
    `<nav class="oa-c-rail" aria-label="${escapeHtml(input.w.list)}">${railBody(input, false)}</nav>` +
    railBar(input) +
    `<div class="oa-c-drawer" id="${DRAWER_ID}" popover role="dialog" aria-label="${escapeHtml(input.w.list)}">` +
    // The parts of the screen beside the panel: the Shell's frame is underneath, and a click in a frame never reaches
    // this document, so the popover's own light dismiss would not see it. This button covers them and closes the drawer.
    `<button type="button" class="oa-c-scrim" popovertarget="${DRAWER_ID}" popovertargetaction="hide" tabindex="-1" aria-hidden="true"></button>` +
    `<nav class="oa-c-drawer-nav" aria-label="${escapeHtml(input.w.list)}">${railBody(input, true)}</nav></div>`
  );
}

/**
 * The page's `<title>` and Open Graph tags: the collection's title and description only when it is public on a site
 * that allows public access (anyone may see them anyway); otherwise only the generic title, so that a preview of the
 * address shows nothing of it.
 */
function headOf(ctx: AppCtx, seen: SeenCollection, w: Words): { title: string; meta: string } {
  const open = seen.collection.generalAccess === 'public' && ctx.config.publicAccess;
  if (!open) return { title: w.collection, meta: '' };
  const { title, description } = seen.collection;
  const meta =
    `<meta property="og:type" content="website"><meta property="og:title" content="${escapeHtml(title)}">` +
    (description ? `<meta property="og:description" content="${escapeHtml(description)}"><meta name="description" content="${escapeHtml(description)}">` : '');
  return { title, meta };
}

/** The Shell's document with the rail written in: the style and tags at the end of `<head>`, the rail first in `<body>`. */
export function withRail(html: string, rail: string, head: { title: string | null; meta: string }): string {
  const body = /<body\b[^>]*>/i.exec(html);
  if (!body || !/<\/head>/i.test(html)) throw new Error('The Shell page has no <head> or <body>: rebuild the Shell (npm run build).');
  let out = html.slice(0, body.index + body[0].length) + rail + html.slice(body.index + body[0].length);
  let meta = head.meta;
  if (head.title !== null) {
    const title = `<title>${escapeHtml(head.title)}</title>`;
    if (/<title>[\s\S]*?<\/title>/i.test(out)) out = out.replace(/<title>[\s\S]*?<\/title>/i, () => title);
    else meta = title + meta;
  }
  return out.replace(/<\/head>/i, () => `${meta}<style>${RAIL_CSS}</style></head>`);
}

/** The page of a collection with nothing to open: the rail and a sentence, no Shell. */
function emptyDocument(lang: PageLanguage, rail: string, head: { title: string; meta: string }, w: Words): string {
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="referrer" content="same-origin"><title>${escapeHtml(head.title)}</title>${head.meta}<style>${RAIL_CSS}</style></head>` +
    `<body>${rail}<main class="oa-c-empty"><p>${escapeHtml(w.empty)}</p></main></body></html>`
  );
}

/** The answer for an item that is not one the person sees: back to the collection. */
function backToCollection(id: string): Response {
  return new Response(null, { status: 302, headers: { location: collectionPath(id), 'cache-control': 'no-store' } });
}

/** `/c/<id>` (the first item open) and `/c/<id>/<artifact id>`. */
async function collectionPage(request: Request, ctx: AppCtx, id: string, item: string | null): Promise<Response> {
  const here = COLLECTION_ID.test(id) ? collectionPath(id) + (item !== null && ARTIFACT_ID.test(item) ? `/${item}` : '') : '/';
  const { principal, seen } = await collectionAsSeen(request, ctx, id);
  if (!seen) {
    // As `/a/<id>` answers an artifact you cannot open: signing in may help someone not signed in; anyone else is told
    // the same whether or not it exists.
    if (principal.kind === 'anonymous') return signInRedirect(here);
    return noAccessPage(request, principal, here);
  }
  const items = seen.view.items;
  if (item !== null && !items.some((entry) => entry.artifact === item)) return backToCollection(seen.collection.id);
  const lang = pageLanguage(request);
  const w = WORDS[lang];
  const first = railOrder(seen.collection.sections, items).flatMap((group) => group.items)[0];
  let open: string | null = item ?? first?.artifact ?? null;

  // The open item, as `/a/<id>` would show it to this request.
  let shown: { boot: ShellBoot; setCookie?: string } | null = null;
  if (open) {
    const visited = await visit(request, ctx, open);
    const access = live(visited.access);
    if (access) {
      const boot = await shellBoot(ctx, access.artifact, access.principal, access.role);
      // Signing in from the Shell comes back here, not to the artifact's own address.
      if (boot.cloud) boot.cloud = { ...boot.cloud, signInUrl: `${ctx.config.appOrigin}${SIGN_IN_PATH}?${new URLSearchParams({ return_to: here })}` };
      shown = { boot, ...(visited.auth.setCookie ? { setCookie: visited.auth.setCookie } : {}) };
    } else if (item !== null) {
      // Listed a moment ago, not open to them now (a sharing change in between): back to the collection.
      return backToCollection(seen.collection.id);
    } else {
      open = null;
    }
  }

  const rail = railHtml({
    seen,
    open,
    manager: principal.kind === 'user' && seen.role === 'owner',
    typeTitle: (type) => ctx.typeInfo(type)?.title ?? type,
    w,
  });
  const head = headOf(ctx, seen, w);
  const headers = shown?.setCookie ? { 'set-cookie': shown.setCookie } : undefined;
  if (!shown || !open) return builtPage(emptyDocument(lang, rail, head, w), ctx.config, undefined, headers ? { headers } : {});
  const html = withRail(inlineBoot(await ctx.shellHtml(), SHELL_BOOT_PLACEHOLDER, shown.boot), rail, { title: head.meta ? head.title : null, meta: head.meta });
  return builtPage(html, ctx.config, open, headers ? { headers } : {});
}

/** Registers `GET /c/:id` and `GET /c/:id/:item`. */
export function collectionPageRoutes(router: Router<AppCtx>): void {
  router.get('/c/:id', (request, ctx) => collectionPage(request, ctx, ctx.params.id ?? '', null));
  router.get('/c/:id/:item', (request, ctx) => collectionPage(request, ctx, ctx.params.id ?? '', ctx.params.item ?? ''));
}

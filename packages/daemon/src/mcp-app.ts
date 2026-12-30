/**
 * The MCP App: an artifact's live page inside the conversation, for MCP clients that show MCP Apps
 * (the `io.modelcontextprotocol/ui` extension).
 *
 * By default, a client that declares the extension in `initialize` (the `open-artifacts mcp` bridge then sends
 * {@link MCP_HEADERS}`.ui` with every request) gets:
 * - the `ShowArtifact {url}` tool, whose `_meta.ui.resourceUri` is {@link VIEW_URI};
 * - the view resource: a bar with the artifact's title, Full screen, Open in browser and Send comments, over a frame
 *   of the artifact's page (the Shell on the daemon's loopback origin, which its CSP `frameDomains` allows and its
 *   `openai/ui` network permission asks the host to let through);
 * - a note in the instructions saying when to call it.
 * Clients that cannot frame local HTTP pages get a read-only card instead (mcp-preview.ts).
 * The view knows the page showed when the Shell greets it (`shell_hello`). When the host's content policy refuses the
 * frame, the view says so at once,
 * with Open in browser and the address to copy. When no greeting comes in time (the host may ask the person to allow the
 * page first), it says so with Retry as well. Either way it then shows the preview pane (mcp-pane.ts) in the page's
 * place, when the host passes on tool calls; a page that greets it later takes its place back. When the host does not
 * open the link, the view points to the address.
 * Other clients see none of this: their tools and instructions stay as they were.
 */

import { CARD_ICON_SVG, CARD_MIME, CARD_THEME_CSS, cardKitJs } from '@openartifactsai/protocol';
import { PANE_CSS, PANE_HTML, PANE_JS } from './mcp-pane.ts';

/** The MCP Apps extension id. */
export const MCP_APP_EXTENSION = 'io.modelcontextprotocol/ui';
/** MCP Apps' HTML resource type. */
export const MCP_APP_MIME = CARD_MIME;
/** The view's resource. */
export const VIEW_URI = 'ui://open-artifacts/view.html';

/** Whether an `initialize` request's client capabilities show MCP Apps. */
export function clientShowsApps(capabilities: unknown): boolean {
  const extensions = (capabilities as { extensions?: Record<string, unknown> } | null | undefined)?.extensions;
  const ui = extensions?.[MCP_APP_EXTENSION] as { mimeTypes?: unknown } | undefined;
  if (!ui || typeof ui !== 'object') return false;
  return !Array.isArray(ui.mimeTypes) || ui.mimeTypes.includes(MCP_APP_MIME);
}

/**
 * `preview-checked` is the preview card for a host that decides on each of the card's calls as on the agent's own (it asks
 * the person, or a model) and may pass a result on without its `structuredContent`.
 */
export type McpAppMode = false | 'live' | 'preview' | 'preview-checked';

/**
 * Clients whose sandbox keeps this computer's pages out of a card. The Claude desktop app frames `https` origins with a
 * domain name only; its Code sessions connect through Claude Code, under that name.
 */
const PREVIEW_CLIENTS: ReadonlySet<unknown> = new Set(['claude-ai', 'github/autopilot', 'codex-mcp-client', 'opencode']);

/** The CLI can have the same name or plugin as its desktop app. Only hosts that negotiate the UI get a card. */
export function clientAppMode(info: unknown, capabilities: unknown): McpAppMode {
  if (!clientShowsApps(capabilities)) return false;
  const name = (info as { name?: unknown } | null)?.name;
  // It drops structuredContent once a PostToolUse hook has seen the result, whatever the hook answered (2.1.358).
  if (name === 'claude-code') return 'preview-checked';
  // Claude uses the connector's display name as the suffix in its shared Cowork and Code process.
  const cowork = typeof name === 'string' && name.startsWith('local-agent-mode-');
  return cowork || PREVIEW_CLIENTS.has(name) ? 'preview' : 'live';
}

/** What the agent is told when its app shows MCP Apps. */
export const MCP_APP_NOTE = [
  'This app shows MCP Apps in the conversation:',
  '- If your app has a built-in browser (browser panel, tab, or browser subagent), open view_url there by default once the artifact is filled and checked — or right after the first playable batch when the type\'s instructions ask to show progress live (such as motion\'s rough cut). Do not use ShowArtifact in place of the built-in browser: ShowArtifact only renders an inline card in the conversation (which can collapse or scroll out of view in multi-step builds) and does not open a browser tab.',
  '- When your app has no built-in browser (or in addition when an inline card is helpful), call ShowArtifact {url} to embed the artifact\'s live page in the conversation, where the person can look, edit and comment, go full screen or open it in a browser. Always include view_url in your final reply, and if you have no built-in browser and your app does not visibly render MCP Apps cards inline, call Artifact {action: "open", url} once.',
  '- When the person presses "Send comments" there, a message asks you to read the comments: read them with ArtifactComments {action: "read", url}, handle them and reply.',
].join('\n');

/** The `ShowArtifact` tool. */
export const SHOW_TOOL = {
  name: 'ShowArtifact',
  title: 'Open Artifacts',
  description:
    "Show an Open Artifacts (or the Open Artifacts library when `url` is omitted) as an MCP App view, where the person can look, edit and comment without leaving the app, with buttons to go full screen, open it in a browser and send their comments back to you. If your app has a built-in browser (browser panel, tab, or browser subagent), open view_url there by default instead of relying on ShowArtifact alone — ShowArtifact does not open a browser tab and an inline card can collapse or scroll out of view in multi-step builds. Always include view_url in your final reply too (and call Artifact {action: \"open\", url} if you have no built-in browser and no preview opened visibly).",
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The artifact: open-artifacts://artifact/<id>. Omit to open the Open Artifacts library.',
      },
    },
    additionalProperties: false,
  },
  annotations: { title: 'Open Artifacts', readOnlyHint: true, openWorldHint: false },
  _meta: {
    // Every argument is optional, so the person can open it from the host's own menus, in and out of a conversation.
    ui: { resourceUri: VIEW_URI, entrypoints: [{ type: 'global' }, { type: 'thread' }] },
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'Open Artifacts' },
        { type: 'global', title: 'Open Artifacts' },
      ],
    },
  },
} as const;

/**
 * The network permission a host's sandbox needs to frame pages from `origin`, as the `openai/ui` extension of
 * `_meta` declares it (Codex reads it there; the standard `ui.permissions` has no such key). Chromium's Local Network
 * Access blocks a page on a public address (the host's sandbox) from framing one on this computer (`loopbackNetwork`)
 * or the local network (`localNetwork`) unless the host grants it, and hosts grant only what the app declares.
 * Null for a public origin.
 */
export function networkPermission(origin: string): 'loopbackNetwork' | 'localNetwork' | null {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)) return 'loopbackNetwork';
  if (/^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+/.test(host) || /^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/.test(host) || host.endsWith('.local')) return 'localNetwork';
  return null;
}

/** How the view can show: named on its resource, and again in `ui/initialize` for hosts that read only that. */
const DISPLAY_MODES = ['inline', 'fullscreen'] as const;

/**
 * The view's `_meta`: it frames pages from the daemon's origin and fetches nothing itself. A host that keeps MCP Apps
 * on a public origin needs the network permission too, or Chromium blocks the frame.
 */
function viewMeta(origin: string): Record<string, unknown> {
  const permission = networkPermission(origin);
  return {
    ui: { prefersBorder: false, availableDisplayModes: DISPLAY_MODES, csp: { connectDomains: [], resourceDomains: [], frameDomains: [origin] } },
    ...(permission ? { 'openai/ui': { permissions: { [permission]: {} } } } : {}),
  };
}

/** `resources/list`'s entry. */
export function viewListing(origin: string): Record<string, unknown> {
  return { uri: VIEW_URI, name: 'open-artifacts-view', title: 'Open Artifacts', mimeType: MCP_APP_MIME, _meta: viewMeta(origin) };
}

/** `resources/read`'s contents. */
export function viewContents(origin: string, version: string): Record<string, unknown> {
  return { uri: VIEW_URI, mimeType: MCP_APP_MIME, text: viewHtml(version), _meta: viewMeta(origin) };
}

/**
 * The view. It speaks the MCP Apps messages: `ui/initialize` (theme and display modes from the host context),
 * `ui/notifications/tool-result` (the artifact to show), `ui/request-display-mode`, `ui/open-link`, `ui/message`
 * and `ui/notifications/size-changed`. From its frame it hears a greeting (the Shell's `shell_hello`, the library
 * page's `home_hello`), which says the page showed; a `securitypolicyviolation` for the frame says the host refused it.
 * With no artifact (`ShowArtifact` from an app's sidebar or side pane) it frames the library page without the bar,
 * answers its `home_hello` with `host_hello` (`caps.artifacts`, the view's theme), and shows the artifact a card or a
 * new artifact asks for (`open_artifact`) in the same frame.
 * An artifact shown from the library has no bar either: the view answers its Shell's `shell_hello` with `host_hello`
 * (`caps.home`, `caps.browser`, the view's theme), so the Shell's own bar starts with a home button (its `close` takes
 * the view back to the library) and its title menu offers Open in browser (`open_browser`, opened with `ui/open-link`).
 * The bar stays away while the Shell has not answered, and comes back, with its Library button, when the Shell says no
 * `shell_ready` in time (it took no host: another app's adapter declared its hosts) or the page did not show.
 * A card's Shell gets a `host_hello` too, as from a host with a bar of its own (`caps.toolbar`): it follows the view's
 * theme and says where it is (`place`), which Open in browser, the model's context (`ui/update-model-context`) and what
 * the host keeps for the view (`ui/set-view-state`) follow.
 * The page may go elsewhere by itself (the Shell's Switch artifact, All artifacts or close button): the view follows
 * what the frame says without loading it again. A `shell_hello` for another artifact puts that artifact in the bar, Open
 * in browser and Send comments; a `home_hello` while an artifact shows takes the view back to its library, or, for a card
 * that had none, makes the home page it reached its library.
 */
const viewHtml = (version: string): string => String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open Artifacts</title>
<style>
${CARD_THEME_CSS}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 var(--face)}
body{display:flex;flex-direction:column;min-height:100vh}
body.full,body.library{height:100vh}
.bar{display:flex;gap:10px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--edge);flex-wrap:wrap}
body.library .bar,body.bare .bar{display:none}
.mark{width:28px;height:28px;flex:none;color:var(--accent)}
.text{flex:1;min-width:140px}
.title{font-weight:600;overflow-wrap:anywhere}
.meta{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.actions{display:flex;gap:6px;flex-wrap:wrap}
.bar button,.notice button{font:inherit;font-size:13px;font-weight:550;border-radius:7px;padding:5px 10px;cursor:pointer;border:1px solid var(--edge);background:transparent;color:var(--ink)}
.bar button.primary,.notice button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.bar button:disabled{opacity:.55;cursor:default}
.stage{position:relative;flex:1;min-height:560px}
body.full .stage,body.library .stage{min-height:0}
.stage>p{position:absolute;inset:0;margin:0;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;color:var(--muted)}
iframe{position:absolute;inset:0;display:block;border:0;width:100%;height:100%;background:transparent}
iframe:not([src]){display:none}
.notice{position:absolute;left:12px;right:12px;top:12px;z-index:1;display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--edge);border-radius:10px;background:var(--bg);box-shadow:0 4px 18px rgba(0,0,0,.14)}
.notice .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.notice input{flex:1;min-width:180px;font:12px/1.4 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);padding:5px 8px;border:1px solid var(--edge);border-radius:7px;background:transparent;color:var(--ink)}
.stage.blocked>p,.stage.blocked iframe{visibility:hidden}
/* A picture in the page's place: the notice is a line above it, and the frame waits out of sight. */
body.preview{min-height:0}
body.preview .stage{flex:none;min-height:0}
body.preview .stage>p,body.preview .stage iframe{display:none}
body.preview .notice{position:static;border-width:0 0 1px;border-radius:0;box-shadow:none;color:var(--muted);font-size:13px}
body:not(.preview) #pane{display:none}
${PANE_CSS}
#pane{font-size:13px}#tabs{padding-top:9px}
body.preview #pane #image,body.preview #pane #status{border-top:0}
body.preview.full #image{max-height:calc(100vh - 160px)}
</style></head><body>
<div class="bar">
${CARD_ICON_SVG}
<div class="text"><div class="title" id="title">Open Artifacts</div><div class="meta" id="meta"></div></div>
<div class="actions">
<button id="back" hidden></button>
<button id="full" hidden></button>
<button id="open" disabled></button>
<button id="send" class="primary" hidden></button>
</div>
</div>
<div class="stage" id="stage"><p id="note"></p><iframe id="page" title="Artifact page" allow="clipboard-read; clipboard-write; fullscreen; screen-wake-lock"></iframe>
<div class="notice" id="notice" role="status" hidden>
<div id="why"></div>
<div class="row" id="where" hidden><input id="addr" readonly><button id="copy"></button></div>
<div class="row"><button id="retry" hidden></button><button id="open2" class="primary" hidden></button><button id="close" hidden></button></div>
</div></div>
${PANE_HTML}
<script>
${cardKitJs(version, 'agent')}
${PANE_JS}
/* How long the page has to greet the view once its frame loaded, to load at all, and the host to open a link. */
const HELLO_MS = 4000, LOAD_MS = 15000, LINK_MS = 3000;
let data = null, home = null, libOrigin = '', library = false, problem = '';
/* The origin the artifact's Shell said hello from (the view answered it), whether, under a library, that Shell took the
   view as its host (null while it has not said; false when it did not in time or the page did not show), and the wait for
   its answer. */
let shellOrigin = '', hosted = null, hostTimer = 0;
/* The address the host was last asked to open, and the message it did not take, for the notice. */
let linkAt = '', refused = '';
/* The address in the frame: what frame() loaded, or where the page said it went since; '' when not known. */
let framed = '';
/* Where the page says it is: a slide, a tab, a sheet. */
let place = '';
let shown = false, stuck = false, blocked = false, linkOff = false, timer = 0;
const artifactId = url => /^open-artifacts:\/\/artifact\/(art_[0-9a-z]+)$/.exec(url || '')?.[1];
const isId = id => typeof id === 'string' && /^art_[0-9a-z]+$/.test(id);
const picture = () => document.body.classList.contains('preview');
const pane = previewPane({
  /* The page may have come after all while its picture was on the way. */
  shown: () => { if (stuck && !picture()) { document.body.classList.add('preview'); render(); } sized(); },
  failed: () => { showPicture(false); },
  busy: () => {},
});
function size() { if (!library) sized(); }
function mode() { return host.context.displayMode || 'inline'; }
function setMode(m) {
  if (m !== mode()) { host.context.displayMode = m; toldHeight = 0; }
  const full = mode() === 'fullscreen';
  document.body.classList.toggle('full', full);
  $('full').textContent = full ? tr('Exit full screen','退出全屏') : tr('Full screen','全屏');
  size();
}
function scheme() {
  const theme = host.context.theme;
  if (theme === 'light' || theme === 'dark') return theme;
  return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
const greet = (origin, caps) => $('page').contentWindow?.postMessage({openArtifacts:'host_hello', caps, protocol:1, theme:{scheme:scheme()}}, origin);
/* The library page's host_hello: it shows artifacts here (open_artifact), with a message for the conversation when the
   person starts one from a template's form, in this view's theme. */
function helloLibrary() { if (libOrigin) greet(libOrigin, {artifacts:true, message:true}); }
/* The Shell of an artifact: its title menu opens the page in the browser through this view (caps.browser). Under a
   library its bar starts with a home button (caps.home: its close comes back here); a card has a bar of its own. */
function helloShell() { if (shellOrigin) greet(shellOrigin, home ? {home:true, browser:true} : {toolbar:true, browser:true}); }
/* The bar goes while the Shell under a library draws the way back itself (or has not said yet). */
function bare() {
  const on = !library && !!home && hosted !== false;
  if (document.body.classList.contains('bare') === on) return;
  document.body.classList.toggle('bare', on);
  size();
}
function relabel() {
  $('title').textContent = data ? data.title || (library ? 'Open Artifacts' : tr('Untitled artifact','未命名作品')) : 'Open Artifacts';
  $('meta').textContent = problem || (data ? (data.type ? data.type + ' · ' : '') + (data.view_url || data.url) : tr('Loading…','加载中…'));
  $('note').textContent = problem || tr('The page shows here once the artifact is ready. If it stays empty, use Open in browser.','作品准备好后会显示在这里。如果一直是空的，请点“在浏览器打开”。');
  $('page').title = tr('Artifact page','作品页面');
  $('back').textContent = tr('Library','作品库');
  $('back').title = tr('Back to the Open Artifacts library','回到 Open Artifacts 作品库');
  $('open').textContent = $('open2').textContent = tr('Open in browser','在浏览器打开');
  $('retry').textContent = tr('Retry','重试');
  $('close').textContent = tr('Close','关闭');
  $('copy').textContent = tr('Copy','复制');
  sendLabel();
  pane.relabel();
  render();
}
heard.context = changed => {
  if (changed.theme) { if (library) helloLibrary(); else helloShell(); }
  $('full').hidden = !(host.context.availableDisplayModes || []).includes('fullscreen');
  relabel();
  setMode(changed.displayMode || mode());
};
const hostOf = url => { try { return new URL(url).host; } catch { return url; } };
/* The notice over the page: the app's policy keeps the page out (blocked), the page did not show (stuck), or the host
   did not open the link (linkOff) or take the message (refused). It shows what to copy whenever the page is not here. */
function render() {
  $('stage').classList.toggle('blocked', blocked);
  $('notice').hidden = !data || (!stuck && !linkOff && !refused);
  if ($('notice').hidden) return;
  const at = hostOf(data.view_url), why = [];
  if (picture()) why.push(blocked
    ? tr('Your app does not show live pages in the conversation, so this is a picture of it. Open it in your browser to edit and comment.','你的应用不在对话里显示实时页面，所以这里是它的图片。请在浏览器打开后编辑和评论。')
    : tr('The live page did not show here, so this is a picture of it. If your app asks you to allow '+at+', allow it and press Retry.','实时页面没有显示出来，所以这里是它的图片。如果应用询问是否允许 '+at+'，请允许后点“重试”。'));
  else if (blocked) why.push(tr('Your app does not let pages from '+at+' show inside the conversation. Open the page in your browser, or copy its address:','你的应用不允许在对话里显示 '+at+' 的页面。请在浏览器打开，或复制它的地址：'));
  else if (stuck) why.push(tr('The page did not show here: your app may keep '+at+' out of the conversation. If it asks you to allow it, allow it and press Retry. You can also open the page in your browser, or copy its address:','页面没有显示出来：你的应用可能不让 '+at+' 出现在对话里。如果它询问是否允许，请允许后点“重试”。你也可以在浏览器打开，或复制它的地址：'));
  if (refused) why.push(tr('If the message does not show in the chat, copy it there.','如果对话里没有出现这条消息，请复制到对话中发送。'));
  else if (linkOff) why.push(tr('If the page did not open, copy its address into your browser.','如果页面没有打开，请把地址复制到浏览器。'));
  $('why').textContent = why.join(' ');
  $('where').hidden = picture() && !linkOff && !refused;
  const text = refused || (linkOff && linkAt) || data.view_url;
  if ($('addr').value !== text) $('addr').value = text;
  $('addr').setAttribute('aria-label', refused ? tr('Message','消息') : tr('Page address','页面地址'));
  $('retry').hidden = !stuck || blocked;
  $('open2').hidden = !stuck || linkOff || !!refused || picture();
  $('close').hidden = stuck && !linkOff && !refused;
}
/* The picture of the artifact in the page's place, or the page's place again. */
function showPicture(on) {
  document.body.classList.toggle('preview', on);
  render();
  size();
}
function noPicture() {
  pane.close();
  if (picture()) showPicture(false);
}
function fail() {
  if (shown) return;
  stuck = true;
  hosted = false;
  clearTimeout(hostTimer);
  bare();
  render();
  if (data?.url && (!host.caps || host.caps.serverTools)) pane.open(data, keptFor(data.url));
}
/* The page's Shell greets its parent (shell_hello) once it runs: then the page shows. */
function landed() {
  if (shown) return;
  shown = true;
  stuck = blocked = false;
  clearTimeout(timer);
  noPicture();
  render();
}
function loaded() { if (!shown && !stuck) { clearTimeout(timer); timer = setTimeout(fail, HELLO_MS); } }
/* Frames the page anew (a fresh frame, so Retry loads it again even at the same address). */
function frame(url) {
  const old = $('page'), next = old.cloneNode(false);
  next.removeAttribute('src');
  old.parentNode.replaceChild(next, old);
  next.addEventListener('load', loaded);
  shown = stuck = blocked = false;
  clearTimeout(timer);
  noPicture();
  render();
  hosted = null;
  shellOrigin = place = '';
  clearTimeout(hostTimer);
  timer = setTimeout(fail, LOAD_MS);
  framed = url;
  next.setAttribute('src', url);
}
/* The host's content policy refused the frame: no wait, and no Retry. */
document.addEventListener('securitypolicyviolation', e => {
  if (shown || !data?.view_url || !/^(frame|child|default)-src/.test(String(e.effectiveDirective || e.violatedDirective || ''))) return;
  let at;
  try { at = new URL(e.blockedURI).origin; } catch { return; }
  if (at !== new URL(data.view_url, location.href).origin) return;
  blocked = true;
  clearTimeout(timer);
  fail();
});
/* Shows an artifact, or the library (no url), at a place of it (at). With here, the frame is already there: the bar
   follows, the frame stays. */
function show(d, here, at) {
  if (!d || (!d.url && !d.view_url)) return;
  if (data?.url !== d.url) { linkOff = false; refused = ''; }
  data = d;
  problem = '';
  library = !d.url;
  if (library) { home = d; libOrigin = ''; }
  $('back').hidden = library || !home;
  document.body.classList.toggle('library', library);
  $('open').disabled = !d.view_url;
  $('send').hidden = library;
  relabel();
  if (here !== undefined) framed = here;
  else if (d.view_url && framed !== d.view_url) frame(d.view_url + (at || ''));
  bare();
  size();
}
/* Where the person is now, for the model and for the next time the host draws this view. */
function looked() {
  keepView(library ? {v:1, url:''} : {v:1, url:data.url, place, ...(home ? {library:true, title:data.title, type:data.type} : {})});
  if (!library) tellModel('The person is looking at the artifact "' + (data.title || data.url) + '" (' + data.url + ')' + (place ? ', at ' + place : '') + '.');
}
/* The result to show: where the person left it, when the host kept that (an artifact opened from the library too). */
function open(d) {
  const kept = host.context.viewState;
  show(d, undefined, d?.url && typeof keptFor(d.url)?.place === 'string' ? keptFor(d.url).place : '');
  if (!library || kept?.v !== 1 || !kept.library || !artifactId(kept.url)) return;
  show({url:kept.url, view_url:new URL('/a/' + artifactId(kept.url), home.view_url).href, title:String(kept.title || ''), type:String(kept.type || '')}, undefined, typeof kept.place === 'string' ? kept.place : '');
}
function linkFailed() { linkOff = true; render(); }
/* Puts what the person started into the conversation, as Send comments does; when the host does not take it, shows it to
   copy, over the artifact it is about. */
function say(text) {
  const about = data.url;
  ask('ui/message', {role:'user', content:[{type:'text', text}]}, 60000)
    .catch(() => { if (data.url === about) { refused = text; linkOff = false; render(); } });
}
/* Asks the host to open the page (or url, the Shell's address at its place); when it says no, fails, or does not answer,
   shows the address to copy. */
function openPage(url) {
  if (!data?.view_url) return;
  refused = '';
  linkAt = typeof url === 'string' ? url : new URL(data.view_url).href + (picture() ? pane.place() : place);
  if (host.caps && !host.caps.openLinks) return linkFailed();
  ask('ui/open-link', {url:linkAt}, LINK_MS).catch(linkFailed);
}
const words = value => typeof value === 'string' ? value : '';
/* What the framed page says: the library page, or an artifact's Shell. */
function fromPage(m, origin) {
  if (!data?.view_url || origin !== new URL(data.view_url, location.href).origin) return;
  switch (m.openArtifacts) {
    /* A home page says hello: the library page, or the home page the Shell went to (its close button, All artifacts).
       Away from the library, the view goes back to it where the frame now is; with no library of its own (a card in the
       conversation), that page becomes its library. */
    case 'home_hello':
      if (!library) { show(home || {title:'Open Artifacts', view_url:new URL('/', origin).href}, ''); looked(); }
      libOrigin = origin;
      helloLibrary();
      return;
    /* The Shell says which artifact it shows (it may have switched in the frame): the bar, Open in browser and Send
       comments follow it. */
    case 'shell_hello': {
      if (!isId(m.id)) return;
      const url = 'open-artifacts://artifact/' + m.id, at = new URL('/a/' + m.id, origin).href;
      if (library || data.url !== url) {
        place = '';
        show({url, view_url:at, title:words(m.title), type:words(m.type)}, at);
        looked();
      }
      shellOrigin = origin;
      helloShell();
      /* Under a library, the Shell is asked to draw the way back itself; the bar comes back if it does not take it. */
      if (home) {
        hosted = null;
        clearTimeout(hostTimer);
        hostTimer = setTimeout(() => { if (!hosted) { hosted = false; bare(); } }, HELLO_MS);
      }
      return;
    }
    /* The library page asks for the artifact a card or New opens. */
    case 'open_artifact':
      if (!library || !isId(m.id)) return;
      show({url:'open-artifacts://artifact/' + m.id, view_url:new URL('/a/' + m.id, data.view_url).href, title:words(m.title), type:words(m.type)});
      looked();
      if (words(m.message).trim()) say(m.message.slice(0, 8000));
      return;
  }
  if (library || origin !== shellOrigin) return;
  switch (m.openArtifacts) {
    case 'shell_ready':
      if (home) { hosted = true; clearTimeout(hostTimer); bare(); }
      return;
    /* The Shell's home button (or Delete): back to the library. */
    case 'close':
      if (home) { show(home); looked(); }
      return;
    /* Where the page is now. The first word of it only says where it opened. */
    case 'place': {
      const next = /^#[^\s]{1,2000}$/.test(words(m.hash)) ? m.hash : '';
      const moved = placed && next !== place;
      placed = true;
      place = next;
      if (moved) looked();
      return;
    }
    /* The Shell's Open in browser: its own address, on the page's origin. */
    case 'open_browser': {
      let to;
      try { to = new URL(m.url); } catch { return; }
      if (to.origin === origin && to.pathname.startsWith('/a/') && isId(to.pathname.slice(3))) openPage(to.href);
    }
  }
}
let placed = false;
addEventListener('message', e => {
  if (!e.source || e.source !== $('page').contentWindow || typeof e.data?.openArtifacts !== 'string') return;
  landed();
  fromPage(e.data, e.origin);
});
heard['ui/notifications/tool-result'] = params => {
  if (!params.isError) return open(toolData(params));
  if (data) return;
  problem = toolError(params).message || tr('The artifact could not be shown.','无法显示这个作品。');
  relabel();
};
heard['ui/notifications/tool-cancelled'] = () => {
  if (data) return;
  problem = tr('Showing the artifact was cancelled.','显示作品的操作已取消。');
  relabel();
};
$('full').onclick = () => {
  rpc('ui/request-display-mode', {mode:mode() === 'fullscreen' ? 'inline' : 'fullscreen'}).then(r => { if (r?.mode) setMode(r.mode); }, () => {});
};
$('back').onclick = () => { if (home) { show(home); looked(); } };
$('open').onclick = $('open2').onclick = () => openPage();
$('retry').onclick = () => { if (data?.view_url) frame(data.view_url); };
$('close').onclick = () => { linkOff = false; linkAt = refused = ''; render(); };
$('addr').onfocus = () => $('addr').select();
$('copy').onclick = () => {
  const done = ok => {
    $('copy').textContent = ok ? tr('Copied','已复制') : tr('Select and copy','请选中后复制');
    setTimeout(() => { $('copy').textContent = tr('Copy','复制'); }, 2000);
  };
  const legacy = () => {
    $('addr').focus();
    $('addr').select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    done(ok);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText($('addr').value).then(() => done(true), legacy);
  else legacy();
};
$('send').onclick = () => sendComments(data, text => { refused = text || ''; linkOff = false; render(); });
addEventListener('resize', size);
connect({availableDisplayModes:['inline','fullscreen']}).catch(() => {});
</script></body></html>`;

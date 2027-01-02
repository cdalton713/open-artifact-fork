/**
 * MCP Apps cards: what every card shares, and the card a site's `/mcp` serves.
 *
 * A card is one HTML file a host puts in a sandboxed frame. It can use only its own script and the host's messages
 * (`ui/*`, JSON-RPC over `postMessage`), so what the cards share is text put into each of them:
 * - {@link CARD_THEME_CSS}: the colours, the host's own (`hostContext.styles.variables`) when it gives them;
 * - {@link cardKitJs}: requests to the host, its context (theme, language), Send comments, what the model is told and
 *   what the host keeps for the card.
 * The daemon's cards (`mcp-app.ts`, `mcp-preview.ts`) are built from these too. They live here since the host may not
 * import the daemon; there are no Node or DOM imports.
 */

import { INLINE_VIEW_FRAGMENT } from './shell.ts';

/** The MCP Apps protocol version the cards speak. */
export const CARD_PROTOCOL = '2026-01-26';
/** The artifact card's resource (MCP Apps). */
export const CARD_URI = 'ui://open-artifacts/card.html';
/** MCP Apps' HTML resource type. */
export const CARD_MIME = 'text/html;profile=mcp-app';
/**
 * Where a `ShowArtifact` result carries the page a site's card frames ({@link CardPage}). It is in `_meta`: the host
 * hands it to the card and leaves it out of what the model reads.
 */
export const CARD_PAGE_META = 'open-artifacts/page';

/** A read-only page of an artifact for a card to frame, for a short while. */
export interface CardPage {
  url: string;
  /** When the address stops working, ms since the epoch. */
  until: number;
}

/** What the framed page posts to the card once it has drawn: a page that was refused, or could not start, never shows. */
export const CARD_PAGE_READY = 'open-artifacts:page-ready';

/** `html`, a page made for a card to frame, telling it when something is drawn ({@link CARD_PAGE_READY}). */
export function withCardPageReady(html: string): string {
  const script = `<script>(()=>{if(parent===window)return;const end=Date.now()+20000,look=()=>{const b=document.body;` +
    `if(document.readyState==='complete'&&b&&(b.innerText.trim()||document.querySelector('img,canvas,svg,iframe,video')))` +
    `setTimeout(()=>parent.postMessage({type:'${CARD_PAGE_READY}'},'*'),300);else if(Date.now()<end)setTimeout(look,150)};look()})()</script>`;
  const at = html.search(/<\/body>/i);
  return at < 0 ? html + script : html.slice(0, at) + script + html.slice(at);
}

/** A value inside a `<script>`. */
const inScript = (value: unknown): string => JSON.stringify(value).replaceAll('<', '\\u003c');

/**
 * The colours of every card: the host's when it names them, else ours; light or dark as the host says. A card shows no
 * scroll bar of its own (it still scrolls): a host that starts the frame short would keep it, since the bar narrows the
 * picture, the card says a height that only fits beside the bar, and the bar stays for good.
 */
export const CARD_THEME_CSS = `:root{color-scheme:light dark;scrollbar-width:none;
--ink:var(--color-text-primary,light-dark(#1f2328,#f0f6fc));--muted:var(--color-text-secondary,light-dark(#59636e,#9198a1));
--bg:var(--color-background-primary,light-dark(#fff,#151b23));--sub:var(--color-background-secondary,light-dark(#f6f8fa,#0d1117));
--edge:var(--color-border-primary,light-dark(#d1d9e0,#3d444d));
--accent:light-dark(#2f5bb7,#7f9fe6);--accent-ink:light-dark(#fff,#111);--negative:light-dark(#bc4c00,#ffa657);
--face:var(--font-sans,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,sans-serif)}`;

/** The box a card shows an address or a message in, for the person to copy. */
export const CARD_COPY_HTML = '<div id="copy" hidden><label><span id="copyText"></span><input id="address" readonly></label></div>';

/** The app icon, drawn in the accent colour. */
export const CARD_ICON_SVG =
  '<svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.51 17.57L8.46 17.58A2.75 2.75 0 0 1 5.27 15.35L3.89 7.47A2.75 2.75 0 0 1 6.12 4.29L11.04 3.42A2.75 2.75 0 0 1 14.23 5.65L14.41 6.71"/><path d="M12.71 6.47L17.67 7.16A2.75 2.75 0 0 1 20.01 10.27L18.89 18.19A2.75 2.75 0 0 1 15.79 20.53L10.83 19.84A2.75 2.75 0 0 1 8.49 16.73L9.61 8.81A2.75 2.75 0 0 1 12.71 6.47Z"/><circle cx="14.25" cy="13.5" r="1.5" fill="currentColor" stroke="none"/></svg>';

/**
 * The script every card starts with, for a card of this `version` whose comments go to `agent`. It takes messages from its host frame (`parent`) only, so another window can
 * neither hand it an artifact nor answer its requests.
 *
 * - `heard[method] = params => …`: a host message; a promise it returns is waited for before a request is answered.
 *   `heard.context`: the host's context came or changed (also before the host answered at all).
 * - `rpc(method, params, ms)`: a request. It fails on an error, on a result with `isError`, and after `ms`.
 * - `ask(…)`: the same, through ChatGPT's `window.openai` while its host has not answered `ui/initialize`.
 * - `toolData(result)`: what a tool answered, also when the host passed on its `content` alone.
 * - `connect(capabilities)`: `ui/initialize`, then the host's context and `ui/notifications/initialized`.
 * - `sendComments(data, refused, waiting)`: the message that asks the agent to read the comments. It says "Sent" only
 *   when the host took it; `refused` gets the text to copy when the host did not (`null` when it did). The host may ask
 *   the person first, so a slow answer is not a refusal. `waiting()`, when the card can ask, says how much there is to
 *   read: at 0 the button says so and no turn is spent; without an answer the message goes.
 * - `tellModel(text)`: what the person looks at, for the model's next turn, when the host takes it.
 * - `keepView(state)`: what the host keeps for the next time it draws this card, when it keeps any.
 */
export function cardKitJs(version: string, agent: string): string {
  return String.raw`'use strict';
const VERSION = ${inScript(version)}, AGENT = ${inScript(agent)};
const $ = id => document.getElementById(id);
const post = message => parent.postMessage({jsonrpc:'2.0', ...message}, '*');
const host = {ready:false, caps:null, info:null, context:{}};
const heard = {}, waiting = new Map();
let serial = 0;
function rpc(method, params, ms) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = ms ? setTimeout(() => { waiting.delete(id); reject({timeout:true}); }, ms) : 0;
    waiting.set(id, reply => {
      clearTimeout(timer);
      waiting.delete(id);
      if (reply.error || reply.result?.isError) reject(reply.error || reply.result);
      else resolve(reply.result);
    });
    post({id, method, params:params || {}});
  });
}
function ask(method, params, ms) {
  const chatgpt = !host.ready && window.openai;
  if (chatgpt) {
    if (method === 'tools/call' && chatgpt.callTool) return Promise.resolve(chatgpt.callTool(params.name, params.arguments)).then(reply => reply?.isError ? Promise.reject(reply) : reply);
    if (method === 'ui/message' && chatgpt.sendFollowUpMessage) return Promise.resolve(chatgpt.sendFollowUpMessage({prompt:params.content[0].text}));
    if (method === 'ui/open-link' && chatgpt.openExternal) return Promise.resolve(chatgpt.openExternal({href:params.url}));
  }
  return rpc(method, params, ms);
}
/* The words of a failed tool call: the server's own (its result is JSON text with an error), else none. */
function toolError(result) {
  const text = result?.content?.find?.(item => item.type === 'text')?.text;
  if (!text) return {message:result?.message || ''};
  try { return JSON.parse(text).error || {message:''}; }
  catch { return {message:String(text).slice(0,300)}; }
}
/* What a tool answered: its structuredContent or, when the host dropped that, the same from its content. */
function toolData(result) {
  if (result?.structuredContent) return result.structuredContent;
  const item = type => result?.content?.find?.(item => item.type === type), picture = item('image');
  try { return {...JSON.parse(item('text').text), ...(picture ? {image:'data:'+picture.mimeType+';base64,'+picture.data} : {})}; }
  catch { return undefined; }
}

let zh = false;
const tr = (en, cn) => zh ? cn : en;
function context(ctx) {
  Object.assign(host.context, ctx);
  const root = document.documentElement;
  if (ctx?.theme === 'dark' || ctx?.theme === 'light') {
    root.setAttribute('data-theme', ctx.theme);
    root.style.colorScheme = ctx.theme;
  }
  for (const [name, value] of Object.entries(ctx?.styles?.variables || {})) {
    if (/^--[a-z0-9-]+$/.test(name) && typeof value === 'string') root.style.setProperty(name, value);
  }
  zh = /^zh/i.test(host.context.locale || (typeof navigator === 'undefined' ? '' : navigator.language));
  root.lang = zh ? 'zh-CN' : 'en';
  heard.context?.(ctx || {});
}
let toldHeight = 0;
function sized() {
  if (!host.ready || (host.context.displayMode || 'inline') !== 'inline') return;
  const height = Math.ceil(document.body.getBoundingClientRect().height);
  if (height === toldHeight) return;
  toldHeight = height;
  post({method:'ui/notifications/size-changed', params:{height}});
}
function connect(appCapabilities) {
  context({});
  return rpc('ui/initialize', {appInfo:{name:'open-artifacts', version:VERSION}, appCapabilities, protocolVersion:'${CARD_PROTOCOL}'}).then(answer => {
    host.ready = true;
    host.caps = answer?.hostCapabilities || null;
    host.info = answer?.hostInfo || null;
    context(answer?.hostContext || {});
    post({method:'ui/notifications/initialized', params:{}});
    sized();
  });
}
addEventListener('message', event => {
  const m = event.data;
  if (event.source !== parent || m?.jsonrpc !== '2.0') return;
  if (m.method === undefined) return waiting.get(m.id)?.(m);
  if (m.method === 'ui/notifications/host-context-changed') context(m.params);
  const known = m.method !== 'context' && heard[m.method];
  const done = known ? known(m.params || {}) : undefined;
  if (m.id === undefined || m.id === null) return;
  if (known || m.method === 'ui/resource-teardown' || m.method === 'ping') {
    const answer = () => post({id:m.id, result:{}});
    if (done?.then) done.then(answer, answer); else answer();
  } else post({id:m.id, error:{code:-32601, message:'Method not found: ' + m.method}});
});

let sending = '';
function sendLabel() {
  const button = $('send');
  button.textContent = sending === 'busy' ? tr('Sending…','正在发送…') : sending === 'done' ? tr('Sent','已发送') : sending === 'none' ? tr('No comments yet','还没有评论') : tr('Send comments','发送评论');
  button.title = tr('Ask the agent to read the comments you left on the page','让 agent 阅读你在页面上留下的评论');
  button.disabled = !!sending;
}
async function sendComments(data, refused, waiting) {
  if (!data?.url || sending) return;
  const text = '[Artifact comments sent to ' + AGENT + '] Read the comments and requests on the artifact "' + (data.title || data.url) + '" (' + data.url + ') with ArtifactComments {action: "read", url: "' + data.url + '"}, handle them, and reply to each.';
  const settle = () => setTimeout(() => { sending = ''; sendLabel(); }, 4000);
  sending = 'busy';
  sendLabel();
  if (waiting && await waiting().catch(() => undefined) === 0) {
    sending = 'none';
    refused(null);
    sendLabel();
    return settle();
  }
  try {
    await ask('ui/message', {role:'user', content:[{type:'text', text}]}, 60000);
    sending = 'done';
    refused(null);
    settle();
  } catch {
    sending = '';
    refused(text);
  }
  sendLabel();
}
/* Shows text the person can copy: an address the host did not open, or a message it did not take. */
function offerCopy(label, text) {
  $('copy').hidden = text === null;
  if (text === null) return;
  $('copyText').textContent = label;
  $('address').value = text;
  $('address').select();
}
const messageRefused = text => offerCopy(tr('If the message does not show in the chat, copy it there','如果对话里没有出现这条消息，请复制到对话中发送'), text);
const linkRefused = url => offerCopy(tr('Copy this address into your browser','请复制此地址到浏览器打开'), url);

let toldModel = '', modelTimer = 0;
function tellModel(text) {
  clearTimeout(modelTimer);
  if (!host.caps?.updateModelContext) return;
  modelTimer = setTimeout(() => {
    if (text === toldModel) return;
    toldModel = text;
    rpc('ui/update-model-context', {content:[{type:'text', text}]}, 10000).catch(() => {});
  }, 800);
}
let keptView = '', viewTimer = 0, viewToKeep = null;
function saveView() {
  clearTimeout(viewTimer);
  const state = viewToKeep, text = JSON.stringify(state);
  viewToKeep = null;
  if (!state || text === keptView) return;
  keptView = text;
  return rpc('ui/set-view-state', {state}, 3000).catch(() => {});
}
function keepView(state) {
  if (!host.caps?.viewState || host.caps.viewState.readOnly) return;
  viewToKeep = state;
  clearTimeout(viewTimer);
  viewTimer = setTimeout(saveView, 400);
}
/* What was kept for this artifact (v: the shape written here), or nothing. */
function keptFor(url) {
  const state = host.context.viewState;
  return state && state.v === 1 && state.url === url ? state : null;
}
heard['ui/resource-teardown'] = () => saveView();
`;
}

/** `ShowArtifact`: a card in the conversation with an Open button and a button that sends the comments back. */
export function showArtifactTool(agent: string): Record<string, unknown> {
  return {
    name: 'ShowArtifact',
    title: 'Show artifact',
    description: `Show an Open Artifacts as a card in the conversation: a read-only look at its page, an Open button for the page itself and a button that sends the comments people left on it back to ${agent}. Call it once an artifact is filled and checked. Always include view_url in your reply too.`,
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The artifact: open-artifacts://artifact/<id>.' } },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: CARD_URI },
      'openai/outputTemplate': CARD_URI,
      'openai/widgetAccessible': true,
      'openai/toolInvocation/invoking': 'Showing the artifact…',
      'openai/toolInvocation/invoked': 'Artifact shown',
    },
  };
}

/** The card resource's `resources/list` entry. */
export const CARD_LISTING = { uri: CARD_URI, name: 'open-artifacts-card', title: 'Open Artifacts card', mimeType: CARD_MIME };

/**
 * The origins a card frames pages from, for a content origin template (`https://{id}.content.example`: one host name
 * per artifact). A content policy has a wildcard only for a whole first label, so `{id}-x.example` is `*.example`.
 */
export function cardFrameDomains(contentOrigin: string): string[] {
  return [contentOrigin.replace(/\/\/[^/.]*\{id\}[^/.]*/, '//*').replace(/\/+$/, '')];
}

/**
 * The card resource's `resources/read` contents; `agent` names who the comments go to, and `contentOrigin` where the
 * site serves artifacts' pages (none: the card frames nothing).
 */
export function cardContents(agent: string, contentOrigin?: string, version = '1'): Record<string, unknown> {
  const frames = contentOrigin ? cardFrameDomains(contentOrigin) : [];
  return {
    uri: CARD_URI,
    mimeType: CARD_MIME,
    text: artifactCardHtml(agent, version),
    _meta: {
      ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [], ...(frames.length ? { frameDomains: frames } : {}) } },
      'openai/widgetPrefersBorder': true,
      'openai/widgetDescription': `An Open Artifacts artifact: its title and type, a read-only look at its page, an Open button for it, and a button that sends its comments to ${agent}.`,
      'openai/widgetCSP': { connect_domains: [], resource_domains: [], ...(frames.length ? { frame_domains: frames } : {}) },
    },
  };
}

/**
 * The site's card: the artifact's title, Open and Send comments, over a read-only look at its page.
 *
 * The page comes with the tool's result ({@link CARD_PAGE_META}): an address that works for a few minutes. A card drawn
 * again later (a conversation opened again) asks `ShowArtifact` for a new one. A deck, a dashboard and a film are shown
 * at their inline view, with its pager; any other page is a picture that opens the artifact, so that scrolling the
 * conversation never moves a canvas in it. A host that frames no page, or no page at all, leaves the card as its title
 * and buttons.
 */
export function artifactCardHtml(agent: string, version = '1'): string {
  return String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${CARD_THEME_CSS}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 var(--face)}
.card{display:flex;gap:12px;align-items:center;padding:12px 14px;flex-wrap:wrap}
.mark{width:34px;height:34px;flex:none;color:var(--accent)}
.text{flex:1;min-width:150px}#title{font-weight:600;font-size:15px;overflow-wrap:anywhere}#meta{color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}
.actions{display:flex;gap:8px;flex-wrap:wrap}
button{font:inherit;font-weight:550;border-radius:8px;padding:6px 12px;cursor:pointer;border:1px solid var(--edge);background:transparent;color:var(--ink)}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
button:disabled{opacity:.55;cursor:default}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
#stage{position:relative;overflow:hidden;border-top:1px solid var(--edge);background:var(--sub)}
#stage p{position:absolute;inset:0;margin:0;display:flex;align-items:center;justify-content:center;color:var(--muted)}
#stage iframe{display:block;border:0;transform-origin:0 0;visibility:hidden}#stage.still{cursor:pointer}
#stage.ready iframe{visibility:visible}#stage.ready p{display:none}
#hint,#copy{color:var(--muted);font-size:12.5px;padding:0 14px 12px}
#stage:not([hidden])~#hint,#stage:not([hidden])~#copy{padding-top:10px}
#address{display:block;width:100%;margin-top:6px;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--edge);border-radius:7px;padding:5px 8px}
</style></head><body>
<div class="card">
${CARD_ICON_SVG}
<div class="text"><div id="title">Open Artifacts</div><div id="meta"></div></div>
<div class="actions"><button id="open" disabled></button><button id="send" class="primary" hidden></button></div>
</div>
<div id="stage" hidden><p id="wait"></p></div>
<div id="hint"></div>
${CARD_COPY_HTML}
<script>
${cardKitJs(version, agent)}
/* The page is drawn at this size and scaled to the card's width, as a picture of it would be. */
const WIDTH = 1100, HEIGHT = 680, LOAD_MS = 15000;
let data = null, problem = '', shownPage = '', loadTimer = 0;
function draw() {
  $('title').textContent = data?.title || (data ? tr('Untitled artifact','未命名作品') : 'Open Artifacts');
  $('meta').textContent = problem || (data ? (data.type ? data.type + ' · ' : '') + (data.view_url || data.url) : tr('Loading…','加载中…'));
  $('open').textContent = tr('Open','打开');
  $('open').disabled = !data?.view_url;
  $('send').hidden = !data;
  $('wait').textContent = tr('Loading the page…','正在加载页面…');
  $('hint').textContent = data ? tr('Open it to comment on the page, then press “Send comments”.','打开后在页面上写评论，再点“发送评论”。') : '';
  sendLabel();
  sized();
}
function scale() {
  const frame = $('page');
  if (!frame) return;
  const by = Math.min(1, $('stage').clientWidth / WIDTH) || 1;
  frame.style.width = (by < 1 ? WIDTH + 'px' : '100%');
  frame.style.height = HEIGHT + 'px';
  frame.style.transform = by < 1 ? 'scale(' + by + ')' : '';
  $('stage').style.height = Math.round(HEIGHT * by) + 'px';
  sized();
}
function dropPage() {
  clearTimeout(loadTimer);
  $('page')?.remove();
  $('stage').hidden = true;
  $('stage').classList.remove('ready', 'still');
  sized();
}
function framePage(page) {
  dropPage();
  if (typeof page?.url !== 'string' || !/^https?:\/\//.test(page.url)) return;
  shownPage = page.url;
  const frame = document.createElement('iframe');
  frame.id = 'page';
  frame.title = data.title || 'Open Artifacts';
  frame.referrerPolicy = 'no-referrer';
  const still = !page.url.endsWith('${INLINE_VIEW_FRAGMENT}');
  frame.inert = still;
  $('stage').classList.toggle('still', still);
  loadTimer = setTimeout(dropPage, LOAD_MS);
  frame.src = page.url;
  $('stage').append(frame);
  $('stage').hidden = false;
  scale();
}
/* An address that ran out (the conversation was opened again) is asked for anew, once per result. */
async function findPage(page) {
  const asked = data;
  if (page?.until > Date.now() + 5000) return framePage(page);
  if (!page || (host.ready && !host.caps?.serverTools)) return;
  try {
    const result = await ask('tools/call', {name:'ShowArtifact', arguments:{url:data.url}}, 20000);
    if (data === asked) framePage((result?._meta || {})['${CARD_PAGE_META}']);
  } catch {}
}
function show(result, meta) {
  if (!result?.url) return;
  if (data?.url === result.url && data.view_url === result.view_url) return;
  data = result;
  problem = '';
  draw();
  findPage((meta || {})['${CARD_PAGE_META}']);
}
addEventListener('message', event => {
  if (event.data?.type !== '${CARD_PAGE_READY}' || !event.source || event.source !== $('page')?.contentWindow) return;
  clearTimeout(loadTimer);
  $('stage').classList.add('ready');
});
heard.context = () => { draw(); scale(); };
heard['ui/notifications/tool-result'] = params => {
  if (params.isError) {
    problem = toolError(params).message || tr('The artifact could not be shown.','无法显示这个作品。');
    draw();
  } else show(params.structuredContent, params._meta);
};
heard['ui/notifications/tool-cancelled'] = () => {
  if (data) return;
  problem = tr('Showing the artifact was cancelled.','显示作品的操作已取消。');
  draw();
};
/* The host's content policy keeps the page out: the card stays its title and buttons. */
document.addEventListener?.('securitypolicyviolation', event => {
  if (/^(frame|child|default)-src/.test(event.effectiveDirective || event.violatedDirective || '')) dropPage();
});
const chatgptShows = () => { if (!host.ready && window.openai) show(window.openai.toolOutput, window.openai.toolResponseMetadata); };
addEventListener('openai:set_globals', chatgptShows);
addEventListener('resize', scale);
const openArtifact = () => {
  if (!data?.view_url) return;
  offerCopy('', null);
  ask('ui/open-link', {url:data.view_url}, 5000).catch(() => linkRefused(data.view_url));
};
$('open').onclick = openArtifact;
$('stage').onclick = () => { if ($('stage').classList.contains('still')) openArtifact(); };
$('send').onclick = () => sendComments(data, messageRefused);
$('address').onclick = () => $('address').select();
connect({}).catch(() => {});
chatgptShows();
</script></body></html>`;
}

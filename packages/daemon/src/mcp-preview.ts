/**
 * Some hosts cannot frame local HTTP pages. This MCP App uses only the host bridge: a title bar over the preview pane
 * (`mcp-pane.ts`). Its pictures and chart values arrive on demand, separately from the agent's ShowArtifact result.
 * ChatGPT on the web gets the same card through the connector (`chatgpt.ts`).
 */
import { CARD_COPY_HTML, CARD_THEME_CSS, cardKitJs } from '@openartifactsai/protocol';
import { MCP_APP_MIME, SHOW_TOOL } from './mcp-app.ts';
import { PANE_CSS, PANE_HTML, PANE_JS } from './mcp-pane.ts';

/** In every request of every session, so only what to do; how is in `quickstart`'s steps (`showStep` in the protocol). */
export const PREVIEW_NOTE = 'After making or changing an artifact, call ShowArtifact {url} (a read-only preview), open view_url in the built-in browser if any, and give it in your reply.';

/** Cards in existing Copilot conversations can still request the original address. */
export const LEGACY_COPILOT_URI = 'ui://open-artifacts/copilot.html';

export const PREVIEW_VIEW = {
  uri: 'ui://open-artifacts/preview.html',
  name: 'open-artifacts-preview',
  title: 'Open Artifacts',
  mimeType: MCP_APP_MIME,
  _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [], frameDomains: [] } } },
};

export const PREVIEW_SHOW = {
  ...SHOW_TOOL,
  description: 'Preview an artifact in chat, page by page (slides, artboards, sheets, scenes, screens of a page), with charts for saved Data tables and a button that sends you the comments people left. Omit url to offer the library. Editing and comments open in the browser. Include view_url in your reply.',
  _meta: { ui: { resourceUri: PREVIEW_VIEW.uri } },
};

/**
 * The cards' own tool: `since` is the stamp of what a card shows, answered `{ unchanged: true }` while it still holds;
 * `comments` asks only how much there is for the agent to read, answered `{ comments: <number> }`; `open`, the fragment
 * of the page shown (`''` for none), only opens the artifact there in this computer's browser, answered
 * `{ opened: <boolean> }`, for a host that cannot open the address itself.
 */
export const PREVIEW_TOOL = {
  name: 'ArtifactPreview',
  description: 'Load a read-only preview, or one page of it, for the Open Artifacts card.',
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string' }, page: { type: 'integer', minimum: 1 }, since: { type: 'string', maxLength: 64 }, comments: { type: 'boolean' }, open: { type: 'string', maxLength: 400 } },
    required: ['url'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: { ui: { visibility: ['app'] } },
};

/**
 * Where a `ShowArtifact` result carries its first picture, in `_meta`: an {@link PREVIEW_TOOL} answer for page 1. For a
 * host that decides on each of the card's calls ({@link PreviewCard.callsChecked}): a card in Claude Code waited 24
 * seconds for its first call to be allowed, with nothing to show. The model does not see a result's `_meta`.
 */
export const FIRST_PREVIEW_META = 'open-artifacts/preview';

/** How long a `ShowArtifact` result waits for its first picture. Without it the card asks by itself. */
export const FIRST_PREVIEW_MS = 8000;

export interface PreviewRequest {
  url: string;
  page: number;
  since?: string;
  comments?: true;
  open?: string;
}

/** A place on a page as its address has it; it reaches a command line on Windows, so nothing else gets through. */
const PLACE = /^(?:#[\w.~%:=/+!'()*-]{1,399})?$/;

/** The arguments of an `ArtifactPreview` call, or null when they are not ones a card sends. */
export function previewRequest(args: Record<string, unknown>): PreviewRequest | null {
  const { url, page = 1, since, comments = false, open, ...rest } = args;
  if (typeof url !== 'string' || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || Object.keys(rest).length) return null;
  if (since !== undefined && (typeof since !== 'string' || since.length > 64)) return null;
  if (typeof comments !== 'boolean') return null;
  if (open !== undefined && (typeof open !== 'string' || !PLACE.test(open))) return null;
  return { url, page, ...(since ? { since } : {}), ...(comments ? { comments } : {}), ...(open !== undefined ? { open } : {}) };
}

export interface PreviewCard {
  /** Who its comments go to. */
  agent?: string;
  /**
   * The host decides on each of the card's calls as on the agent's own (it asks the person, or a model): the card calls
   * only when the person does something, so no checks for changes and no count before Send comments. Its first picture
   * comes with the result ({@link FIRST_PREVIEW_META}).
   */
  callsChecked?: boolean;
}

/** The card. */
export function previewContents(version: string, { agent = 'agent', callsChecked = false }: PreviewCard = {}): Record<string, unknown> {
  const { uri, mimeType, _meta } = PREVIEW_VIEW;
  return { uri, mimeType, _meta, text: previewHtml(version, agent, callsChecked) };
}

const previewHtml = (version: string, agent: string, callsChecked: boolean): string => String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
${CARD_THEME_CSS}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;color:var(--ink);font:13px/1.45 var(--face)}
article{overflow:hidden;border:1px solid var(--edge);border-radius:12px;background:var(--bg)}
header{display:flex;align-items:center;gap:8px;padding:10px 12px}
h1{flex:1;min-width:0;margin:0;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header button,#address{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--edge);border-radius:7px;height:30px;padding:0 9px;min-width:0}
header button{display:flex;align-items:center;justify-content:center;gap:5px;font-weight:500;white-space:nowrap;cursor:pointer}
header svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.65}
#refresh{width:30px;padding:0;flex:none;border-color:transparent}
@media(prefers-reduced-motion:no-preference){
  #refresh:disabled svg{animation:turn 1s linear infinite}
  @keyframes turn{to{transform:rotate(1turn)}}
}
header button:hover:enabled{background:var(--sub);border-color:var(--muted)}
header button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
#open{color:var(--accent)}
#copy{padding:14px;text-align:center;color:var(--muted);border-top:1px solid var(--edge)}
#address{display:block;width:100%;margin-top:8px;color:var(--ink)}
${PANE_CSS}
@media(max-width:520px){header{flex-wrap:wrap}h1{flex-basis:calc(100% - 40px)}#open,#send{flex:1}}
@media(max-width:380px){header{padding:8px;gap:5px}#open{font-size:12px}#open svg{display:none}}
</style></head>
<body><article>
<header>
<h1 id="title">Open Artifacts</h1>
<button id="refresh" hidden><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M17 8a7.2 7.2 0 1 0-.4 5M17 3v5h-5"/></svg></button>
<button id="send" hidden></button>
<button id="open" hidden><span id="openText"></span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11 3h6v6M17 3l-9 9M7 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-3"/></svg></button>
</header>
${CARD_COPY_HTML}
${PANE_HTML}
</article>
<script>
${cardKitJs(version, agent)}
${PANE_JS}
let data = null;
const pane = previewPane({
  shown: () => { $('copy').hidden = true; },
  failed: () => {},
  busy: on => { $('refresh').disabled = on; },
  watches: ${!callsChecked},
});
heard.context = () => {
  $('refresh').title = tr('Refresh','刷新');
  $('refresh').setAttribute('aria-label',$('refresh').title);
  $('openText').textContent = tr('Open in browser','在浏览器打开');
  sendLabel();
  pane.relabel();
};
function show(result, first) {
  if (!result?.view_url) return pane.unavailable();
  if (data && data.view_url === result.view_url && data.url === result.url) return;
  data = result;
  $('title').textContent = $('title').title = data.title || 'Open Artifacts';
  $('open').hidden = !/^https?:\/\//i.test(data.view_url);
  $('refresh').hidden = $('send').hidden = !data.url;
  offerCopy('', null);
  if (data.url) pane.open(data, keptFor(data.url), first);
  else pane.close();
}
heard['ui/notifications/tool-result'] = params => {
  if (!params.isError) return show(toolData(params), params._meta?.['${FIRST_PREVIEW_META}']);
  if (!data) pane.status(toolError(params).message || tr('The artifact could not be shown.','无法显示这个作品。'));
};
heard['ui/notifications/tool-cancelled'] = () => {
  if (!data) pane.status(tr('Showing the artifact was cancelled.','显示作品的操作已取消。'));
};
$('refresh').onclick = pane.refresh;
/* How much there is for the agent to read; undefined when the daemon does not say. */
const waitingComments = async () => (await ask('tools/call',{name:'ArtifactPreview',arguments:{url:data.url,comments:true}},5000).then(toolData))?.comments;
$('send').onclick = () => sendComments(data, messageRefused, ${callsChecked ? 'null' : 'waitingComments'});
$('address').onclick = () => $('address').select();
/* ChatGPT opens https addresses only. It drops a page of this computer and says that it opened, so the daemon opens it. */
const drops = link => link.protocol === 'http:' && (host.ready ? host.info?.name === 'chatgpt' : !!window.openai);
async function openHere(link) {
  const reply = await ask('tools/call',{name:'ArtifactPreview',arguments:{url:data.url,open:link.hash}},5000).then(toolData, () => null);
  if (reply?.opened) return;
  linkRefused(link.href);
  ask('ui/open-link',{url:link.href},5000).catch(() => {});
}
$('open').onclick = () => {
  const link = new URL(data.view_url);
  if (pane.place()) link.hash = pane.place();
  offerCopy('', null);
  if (drops(link)) openHere(link);
  else ask('ui/open-link',{url:link.href},5000).catch(() => linkRefused(link.href));
};
/* ChatGPT gives an app its result here as well. */
const chatgptShows = () => { if (!host.ready && window.openai?.toolOutput) show(window.openai.toolOutput); };
addEventListener('openai:set_globals', chatgptShows);
const size = new ResizeObserver(sized);
const silent = setTimeout(() => { if (!data && !window.openai) pane.unavailable(); }, 10000);
connect({}).then(() => { clearTimeout(silent); size.observe(document.body); }, () => pane.unavailable());
chatgptShows();
</script></body></html>`;

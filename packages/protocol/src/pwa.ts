/**
 * Progressive Web App (PWA) contract shared by the local daemon, the self-hosted Node and Cloudflare hosts, and the
 * Shell / home pages:
 *
 * - {@link webAppManifest}: the site-wide / Library Web App Manifest at `/manifest.webmanifest`;
 * - {@link serviceWorkerScript}: the versioned Service Worker at `/sw.js`, which caches only public content-hashed
 *   Shell/home bundles and built-in PWA icons, strictly bypasses `/api/*`, `/auth/*`, `/s/*`, `/mcp`, `/plugins/*`,
 *   event streams and cross-origin requests, and serves a localized fallback page, which opens the page again by itself,
 *   only when a top-level page navigation fails on the network;
 * - {@link PWA_ICON_PATHS} and {@link PWA_THEME_COLORS}: the built-in icon addresses and light/dark theme colors
 *   matching the Shell's pre-boot palette.
 *
 * Platform neutral: no Node or DOM APIs.
 */

/** Where the Web App Manifest is served on the app origin and the local daemon. */
export const PWA_MANIFEST_PATH = '/manifest.webmanifest';

/** Where the Service Worker script is served on the app origin and the local daemon. */
export const PWA_SW_PATH = '/sw.js';

/** Built-in PNG icons emitted by the Shell build (`dist/daemon/shell/pwa/`). */
export const PWA_ICON_PATHS = {
  icon192: '/_open-artifacts/shell/pwa/icon-192.png',
  icon512: '/_open-artifacts/shell/pwa/icon-512.png',
  maskable512: '/_open-artifacts/shell/pwa/icon-maskable-512.png',
  appleTouch: '/_open-artifacts/shell/pwa/apple-touch-icon.png',
} as const;

/** Light and dark `<meta name="theme-color">` values matching the Shell pre-boot palette. */
export const PWA_THEME_COLORS = {
  light: '#f2f2f0',
  dark: '#1a1a19',
} as const;

/** CSP for `/sw.js`: the worker only fetches same-origin resources and loads nothing from elsewhere. */
export const PWA_SW_CSP = "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

/** Cache Storage name prefix managed by the Service Worker. */
export const PWA_STATIC_CACHE_PREFIX = 'open-artifacts-static-';

export interface WebAppManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

export interface WebAppManifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  icons: WebAppManifestIcon[];
}

const SVG_URL = /\.svg(?:$|[?#])/i;

/** True when `url` points at an SVG asset by path extension. */
export function isSvgIconUrl(url: string): boolean {
  return SVG_URL.test(url.trim());
}

/** Builds the Web App Manifest for a site or the local Library/Shell. */
export function webAppManifest(options: { name?: string; shortName?: string; siteIcon?: string } = {}): WebAppManifest {
  const name = options.name?.trim() || 'Open Artifacts';
  const shortName = options.shortName?.trim() || (name.length > 30 ? `${name.slice(0, 29).trimEnd()}…` : name);
  const icons: WebAppManifestIcon[] = [];
  const siteIcon = options.siteIcon?.trim();
  if (siteIcon && isSvgIconUrl(siteIcon)) {
    icons.push({ src: siteIcon, sizes: 'any', type: 'image/svg+xml', purpose: 'any' });
  }
  icons.push(
    { src: PWA_ICON_PATHS.icon192, sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: PWA_ICON_PATHS.icon512, sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: PWA_ICON_PATHS.maskable512, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  );
  return {
    id: '/',
    name,
    short_name: shortName,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: PWA_THEME_COLORS.light,
    theme_color: PWA_THEME_COLORS.light,
    icons,
  };
}

/** What the fallback page says, in one language: `[title, text]` for each reason, and its button. */
interface OfflineWords {
  /** The browser itself has no network. */
  offline: readonly [string, string];
  /** The network is there; the site does not answer. */
  site: readonly [string, string];
  /** This computer's own runtime is not running: it ends by itself after a while with no page open. */
  local: readonly [string, string];
  retry: string;
}

const OFFLINE_WORDS: Record<'en' | 'zh-CN' | 'pt-BR' | 'ko', OfflineWords> = {
  en: {
    offline: ['You’re offline', 'This page opens again by itself once you reconnect.'],
    site: ['Can’t reach this site', 'It isn’t answering right now. This page opens again by itself as soon as it does.'],
    local: ['Open Artifacts isn’t running', 'Start the Open Artifacts app, or ask your agent to open an artifact. This page then opens again by itself.'],
    retry: 'Try again',
  },
  'zh-CN': {
    offline: ['当前没有网络', '重新联网后，这个页面会自动打开。'],
    site: ['连不上这个站点', '它暂时没有响应。恢复后，这个页面会自动打开。'],
    local: ['Open Artifacts 没有在运行', '启动 Open Artifacts 应用，或者让你的 Agent 打开一个作品，这个页面就会自动打开。'],
    retry: '重试',
  },
  'pt-BR': {
    offline: ['Você está offline', 'Esta página abre de novo sozinha quando você se reconectar.'],
    site: ['Não foi possível acessar este site', 'Ele não está respondendo agora. Esta página abre de novo sozinha assim que ele responder.'],
    local: ['O Open Artifacts não está em execução', 'Abra o aplicativo Open Artifacts ou peça ao seu agente para abrir um artefato. Esta página então abre de novo sozinha.'],
    retry: 'Tentar de novo',
  },
  ko: {
    offline: ['오프라인 상태입니다', '다시 연결되면 이 페이지가 자동으로 열립니다.'],
    site: ['사이트에 연결할 수 없습니다', '지금 응답하지 않습니다. 응답이 돌아오면 이 페이지가 자동으로 열립니다.'],
    local: ['Open Artifacts가 실행 중이 아닙니다', 'Open Artifacts 앱을 실행하거나 에이전트에게 아티팩트를 열어 달라고 요청하세요. 그러면 이 페이지가 자동으로 열립니다.'],
    retry: '다시 시도',
  },
};

/**
 * The self-contained page the Service Worker answers a top-level navigation with when the network fails, in the Shell's
 * pre-boot colors. It says which of the three it is (see {@link OfflineWords}), in the language the person chose on a
 * site (`LANGUAGE_KEY` of the Shell's `lib/language.ts`) or the browser's, and opens the page again by itself: the
 * browser's `online` event tells of its own network only, so while the page is in view it also asks for `/sw.js`, which
 * both servers answer without a sign-in and the worker never touches. An answer of 500 or more is a proxy's, for a
 * server that is still away. A page that came back here within a minute of opening again asks at the slowest pace.
 */
const offlineHtml = (local: boolean): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${PWA_THEME_COLORS.light}">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${PWA_THEME_COLORS.dark}">
<title>${OFFLINE_WORDS.en[local ? 'local' : 'site'][0]}</title>
<style>
:root{--bg:${PWA_THEME_COLORS.light};--surface:#fff;--line:rgb(0 0 0/.1);--fg:#1c1c1a;--muted:#5c5c57}
@media (prefers-color-scheme:dark){:root{--bg:${PWA_THEME_COLORS.dark};--surface:#242423;--line:rgb(255 255 255/.1);--fg:#ededeb;--muted:#a8a8a3}}
*{box-sizing:border-box}
html,body{height:100%;margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 "Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;text-align:center}
h1{margin:0;font-size:17px;font-weight:600}
p{margin:0;max-width:360px;color:var(--muted)}
button{margin-top:4px;font:inherit;font-weight:500;padding:7px 16px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--fg);cursor:pointer}
</style>
</head>
<body>
<main id="oa-offline" role="alert">
<h1 id="t">${OFFLINE_WORDS.en[local ? 'local' : 'site'][0]}</h1>
<p id="d">${OFFLINE_WORDS.en[local ? 'local' : 'site'][1]}</p>
<button id="r" type="button">${OFFLINE_WORDS.en.retry}</button>
</main>
<script>
(function(){
var LOCAL=${local},SLOWEST=LOCAL?3000:30000,AGAIN='oa:offline-reload';
var words=${JSON.stringify(OFFLINE_WORDS)};
var chosen=null;try{chosen=localStorage.getItem('open-artifacts:language');}catch(e){}
var l=(words[chosen]?chosen:navigator.language||'en').toLowerCase();
var lang=/^zh\\b/.test(l)?'zh-CN':/^pt\\b/.test(l)?'pt-BR':/^ko\\b/.test(l)?'ko':'en';
var el=function(id){return document.getElementById(id);};
function say(){var why=words[lang][LOCAL?'local':navigator.onLine===false?'offline':'site'];document.title=why[0];el('t').textContent=why[0];el('d').textContent=why[1];}
document.documentElement.lang=lang;el('r').textContent=words[lang].retry;say();
var wait=1000,timer=0,asking=false;
try{if(Date.now()-Number(sessionStorage.getItem(AGAIN))<60000)wait=SLOWEST;}catch(e){}
function open(){try{sessionStorage.setItem(AGAIN,String(Date.now()));}catch(e){}location.reload();}
function later(){clearTimeout(timer);if(!document.hidden){timer=setTimeout(ask,wait);wait=Math.min(wait*2,SLOWEST);}}
function ask(){
if(asking)return;asking=true;
fetch('${PWA_SW_PATH}',{method:'HEAD',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout?AbortSignal.timeout(8000):undefined}).then(function(r){return r.status<500;},function(){return false;}).then(function(up){asking=false;if(up)open();else later();});
}
el('r').onclick=function(){location.reload();};
window.addEventListener('online',function(){say();ask();});
window.addEventListener('offline',say);
document.addEventListener('visibilitychange',function(){if(!document.hidden)ask();});
later();
})();
</script>
</body>
</html>`;

/**
 * Generates `/sw.js` stamped with `version`. Changing `version` updates the script bytes so browsers install the new
 * Service Worker and evict older `open-artifacts-static-*` caches on activation. `local`: the daemon's, on the person's
 * own computer, whose fallback page says that Open Artifacts is not running rather than that a site is away.
 */
export function serviceWorkerScript(version: string, options: { local?: boolean } = {}): string {
  const safeVersion = (version || '0').replace(/[^A-Za-z0-9._+-]/g, '_');
  return `// Open Artifacts Service Worker (${safeVersion})
'use strict';

const CACHE_PREFIX = ${JSON.stringify(PWA_STATIC_CACHE_PREFIX)};
const STATIC_CACHE = CACHE_PREFIX + ${JSON.stringify(safeVersion)};
const STATIC_ASSET = /^\\/_open-artifacts\\/(?:shell|home)\\/(?:assets\\/.+|pwa\\/[^/]+\\.png)$/;
const BYPASS_PREFIXES = ['/api/', '/auth/', '/s/', '/.well-known/', '/plugins/', '/__open-artifacts/'];
const OFFLINE_HTML = ${JSON.stringify(offlineHtml(options.local === true))};

function isBypassed(pathname) {
  if (pathname === ${JSON.stringify(PWA_SW_PATH)} || pathname === ${JSON.stringify(PWA_MANIFEST_PATH)}) return true;
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) return true;
  for (let i = 0; i < BYPASS_PREFIXES.length; i++) {
    if (pathname.startsWith(BYPASS_PREFIXES[i])) return true;
  }
  return false;
}

function isAppNavigation(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname.startsWith('/a/') || pathname.startsWith('/f/') || pathname.startsWith('/t/');
}

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

// Cache first. The cache is only a help: when it cannot be opened, read or written (a full or damaged disk), the file
// comes from the network as if there were no worker.
async function staticAsset(event) {
  const req = event.request;
  let cache = null;
  try {
    cache = await caches.open(STATIC_CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
  } catch {
    cache = null;
  }
  const res = await fetch(req);
  if (cache && res.ok && res.type === 'basic' && !(res.headers.get('cache-control') || '').toLowerCase().includes('no-store')) {
    event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
  }
  return res;
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && typeof event.data === 'object' ? event.data.type : null;
  if (type === 'oa:skip-waiting') {
    self.skipWaiting();
  } else if (type === 'oa:clear-caches') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX)).map((k) => caches.delete(k)))),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isBypassed(url.pathname)) return;
  const accept = req.headers.get('accept') || '';
  if (accept.includes('text/event-stream') || req.headers.has('range')) return;

  if (STATIC_ASSET.test(url.pathname)) {
    event.respondWith(staticAsset(event));
    return;
  }

  if (req.mode === 'navigate' && req.destination === 'document' && isAppNavigation(url.pathname)) {
    event.respondWith(fetch(req).catch(() => offlineResponse()));
  }
});
`;
}

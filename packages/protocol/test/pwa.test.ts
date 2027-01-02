import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSvgIconUrl,
  PWA_ICON_PATHS,
  PWA_MANIFEST_PATH,
  PWA_STATIC_CACHE_PREFIX,
  PWA_SW_CSP,
  PWA_SW_PATH,
  PWA_THEME_COLORS,
  serviceWorkerScript,
  webAppManifest,
} from '../src/pwa.ts';

interface FakeCache {
  entries: Map<string, Response>;
  match(req: Request): Promise<Response | undefined>;
  put(req: Request, res: Response): Promise<void>;
}

/** Runs the generated `/sw.js` inside a minimal in-memory Service Worker harness. */
function runSw(version: string, network: (req: Request) => Promise<Response>, broken?: 'open' | 'match' | 'put') {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const stores = new Map<string, Map<string, Response>>();
  let skipWaitingCalls = 0;
  let claimCalls = 0;

  const caches = {
    async open(name: string): Promise<FakeCache> {
      if (broken === 'open') throw new Error('Unexpected internal error.');
      let entries = stores.get(name);
      if (!entries) stores.set(name, (entries = new Map()));
      return {
        entries,
        async match(req: Request) {
          if (broken === 'match') throw new Error('Unexpected internal error.');
          return entries!.get(req.url);
        },
        async put(req: Request, res: Response) {
          if (broken === 'put') throw new Error('Quota exceeded.');
          entries!.set(req.url, res);
        },
      };
    },
    async keys(): Promise<string[]> {
      return [...stores.keys()];
    },
    async delete(name: string): Promise<boolean> {
      return stores.delete(name);
    },
  };

  const selfObj = {
    location: { origin: 'https://artifacts.example.com' },
    addEventListener(type: string, fn: (event: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    skipWaiting() {
      skipWaitingCalls++;
    },
    clients: {
      async claim() {
        claimCalls++;
      },
    },
  };

  const script = serviceWorkerScript(version);
  const fn = new Function('self', 'caches', 'fetch', 'Response', 'URL', script);
  fn(selfObj, caches, network, Response, URL);

  async function dispatchLifecycle(type: 'install' | 'activate') {
    const waits: Promise<unknown>[] = [];
    for (const handler of listeners.get(type) ?? []) {
      handler({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    await Promise.all(waits);
  }

  async function dispatchMessage(data: unknown) {
    const waits: Promise<unknown>[] = [];
    for (const handler of listeners.get('message') ?? []) {
      handler({ data, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    await Promise.all(waits);
  }

  async function dispatchFetch(
    url: string,
    options: { method?: string; headers?: Record<string, string>; mode?: RequestMode; destination?: RequestDestination } = {},
  ): Promise<{ intercepted: boolean; response?: Response }> {
    const req = {
      url,
      method: options.method ?? 'GET',
      headers: new Headers(options.headers),
      mode: options.mode ?? 'cors',
      destination: options.destination ?? '',
    } as unknown as Request;
    let promised: Promise<Response> | null = null;
    const waits: Promise<unknown>[] = [];
    for (const handler of listeners.get('fetch') ?? []) {
      handler({
        request: req,
        respondWith(p: Promise<Response> | Response) {
          promised = Promise.resolve(p);
        },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
    }
    if (!promised) return { intercepted: false };
    const response = await promised;
    await Promise.all(waits);
    return { intercepted: true, response };
  }

  return {
    stores,
    dispatchLifecycle,
    dispatchMessage,
    dispatchFetch,
    skipWaitingCalls: () => skipWaitingCalls,
    claimCalls: () => claimCalls,
  };
}

/** The script of the fallback page in `/sw.js`, run in a page that is `online`, with `answers` to its questions. */
function runOffline(options: { local?: boolean; online?: boolean; language?: string; chosen?: string; answers?: Array<number | 'fails'>; reloadedAt?: number }) {
  const html = JSON.parse(/const OFFLINE_HTML = (".*");/.exec(serviceWorkerScript('0.36.0', { local: options.local }))![1]!) as string;
  const nodes = new Map<string, { textContent: string; onclick?: () => void }>(['t', 'd', 'r'].map((id) => [id, { textContent: '' }]));
  const document = { title: '', hidden: false, documentElement: { lang: 'en' }, getElementById: (id: string) => nodes.get(id), on: new Map<string, () => void>(), addEventListener: (type: string, fn: () => void) => void document.on.set(type, fn) };
  const listeners = new Map<string, () => void>();
  const navigator = { onLine: options.online ?? true, language: options.language ?? 'en-US' };
  const kept = new Map<string, string>(options.reloadedAt === undefined ? [] : [['oa:offline-reload', String(options.reloadedAt)]]);
  const answers = [...(options.answers ?? [])];
  const asked: string[] = [];
  const delays: number[] = [];
  let next: (() => void) | null = null;
  let reloads = 0;
  new Function('document', 'window', 'navigator', 'localStorage', 'sessionStorage', 'location', 'fetch', 'setTimeout', 'clearTimeout', /<script>([\s\S]*)<\/script>/.exec(html)![1]!)(
    document,
    { addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn) },
    navigator,
    { getItem: () => options.chosen ?? null },
    { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
    { reload: () => void reloads++ },
    async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url}`);
      const answer = answers.shift() ?? 'fails';
      if (answer === 'fails') throw new TypeError('Failed to fetch');
      return { status: answer };
    },
    (fn: () => void, ms: number) => (delays.push(ms), (next = fn), delays.length),
    () => void (next = null),
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    html,
    document,
    navigator,
    asked,
    delays,
    says: () => [nodes.get('t')!.textContent, nodes.get('r')!.textContent, document.documentElement.lang],
    reloads: () => reloads,
    waits: () => next !== null,
    /** The timer the page set goes off. */
    async tick() {
      const run = next;
      next = null;
      run?.();
      await settle();
    },
    async event(type: string) {
      (listeners.get(type) ?? document.on.get(type))!();
      await settle();
    },
  };
}

function basicResponse(body: string, init: ResponseInit = {}): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
  return res;
}

describe('webAppManifest', () => {
  it('builds a standalone manifest with built-in 192, 512 and maskable PNG icons by default', () => {
    const manifest = webAppManifest();
    assert.equal(manifest.id, '/');
    assert.equal(manifest.name, 'Open Artifacts');
    assert.equal(manifest.short_name, 'Open Artifacts');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.background_color, PWA_THEME_COLORS.light);
    assert.equal(manifest.theme_color, PWA_THEME_COLORS.light);
    assert.deepEqual(manifest.icons, [
      { src: PWA_ICON_PATHS.icon192, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: PWA_ICON_PATHS.icon512, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: PWA_ICON_PATHS.maskable512, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });

  it('uses the site name, truncates long short_names, and prepends an SVG siteIcon while keeping PNG fallbacks', () => {
    const longName = 'Acme Engineering Design & Knowledge Hub';
    const manifest = webAppManifest({ name: longName, siteIcon: 'https://cdn.example.com/brand.svg?v=2' });
    assert.equal(manifest.name, longName);
    assert.ok(manifest.short_name.length <= 30 && manifest.short_name.endsWith('…'));
    assert.deepEqual(manifest.icons[0], { src: 'https://cdn.example.com/brand.svg?v=2', sizes: 'any', type: 'image/svg+xml', purpose: 'any' });
    assert.equal(manifest.icons.length, 4);
    assert.equal(isSvgIconUrl('https://cdn.example.com/icon.png'), false);
    assert.equal(isSvgIconUrl('https://cdn.example.com/icon.SVG#mark'), true);
    // Non-SVG external site icons keep the reliably sized PNG icons so installability never warns on unknown dimensions.
    const pngIcon = webAppManifest({ name: 'Acme', siteIcon: 'https://cdn.example.com/icon.png' });
    assert.equal(pngIcon.icons.length, 3);
  });
});

describe('serviceWorkerScript', () => {
  it('exposes expected paths and strict CSP', () => {
    assert.equal(PWA_MANIFEST_PATH, '/manifest.webmanifest');
    assert.equal(PWA_SW_PATH, '/sw.js');
    assert.equal(PWA_SW_CSP, "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  });

  it('caches public Shell/home hashed assets and PWA icons cache-first, and skips no-store responses', async () => {
    let calls = 0;
    const sw = runSw('0.36.0', async (req) => {
      calls++;
      if (req.url.includes('nostore')) {
        return basicResponse('secret', { headers: { 'cache-control': 'no-store' } });
      }
      return basicResponse(`body-${calls}`, { headers: { 'cache-control': 'public, max-age=31536000, immutable' } });
    });

    const asset = 'https://artifacts.example.com/_open-artifacts/shell/assets/index-D0pklYLq.js';
    const first = await sw.dispatchFetch(asset);
    assert.equal(first.intercepted, true);
    assert.equal(await first.response!.text(), 'body-1');
    assert.equal(calls, 1);

    const second = await sw.dispatchFetch(asset);
    assert.equal(second.intercepted, true);
    assert.equal(await second.response!.text(), 'body-1');
    assert.equal(calls, 1, 'served from cache without hitting the network again');

    const icon = await sw.dispatchFetch('https://artifacts.example.com/_open-artifacts/shell/pwa/icon-192.png');
    assert.equal(icon.intercepted, true);
    assert.equal(calls, 2);
    assert.equal(sw.stores.get(`${PWA_STATIC_CACHE_PREFIX}0.36.0`)?.size, 2);

    const noStore = await sw.dispatchFetch('https://artifacts.example.com/_open-artifacts/home/assets/nostore-12345678.js');
    assert.equal(noStore.intercepted, true);
    assert.equal(await noStore.response!.text(), 'secret');
    assert.equal(sw.stores.get(`${PWA_STATIC_CACHE_PREFIX}0.36.0`)?.size, 2, 'no-store responses are never cached');
  });

  it('strictly bypasses API, auth, share, MCP, plugin, SSE, range, non-GET and cross-origin requests', async () => {
    let calls = 0;
    const sw = runSw('0.36.0', async () => {
      calls++;
      return basicResponse('ok');
    });
    const bypassed: Array<[string, Parameters<typeof sw.dispatchFetch>[1]?]> = [
      ['https://artifacts.example.com/api/open-artifacts.artifacts.list'],
      ['https://artifacts.example.com/auth/sign-in', { mode: 'navigate', destination: 'document' }],
      ['https://artifacts.example.com/auth/sign-out', { method: 'POST' }],
      ['https://artifacts.example.com/s/invite-token', { mode: 'navigate', destination: 'document' }],
      ['https://artifacts.example.com/mcp'],
      ['https://artifacts.example.com/mcp/events'],
      ['https://artifacts.example.com/.well-known/open-artifacts'],
      ['https://artifacts.example.com/plugins/acme/hook'],
      ['https://artifacts.example.com/__open-artifacts/health'],
      ['https://artifacts.example.com/sw.js'],
      ['https://artifacts.example.com/manifest.webmanifest'],
      ['https://artifacts.example.com/_open-artifacts/shell/assets/index-12345678.js', { method: 'POST' }],
      ['https://artifacts.example.com/_open-artifacts/shell/assets/index-12345678.js', { headers: { accept: 'text/event-stream' } }],
      ['https://artifacts.example.com/_open-artifacts/shell/assets/index-12345678.js', { headers: { range: 'bytes=0-10' } }],
      ['https://art-1.content.example.com/_open-artifacts/editors/design/assets/index-12345678.js'],
      ['https://artifacts.example.com/a/art_1', { mode: 'navigate', destination: 'iframe' }],
    ];
    for (const [url, opts] of bypassed) {
      const result = await sw.dispatchFetch(url, opts);
      assert.equal(result.intercepted, false, `${opts?.method ?? 'GET'} ${url}`);
    }
    assert.equal(calls, 0);
  });

  it('serves live HTML from the network on navigation and returns a 503 offline page only when the network fails', async () => {
    let fail = false;
    const sw = runSw('0.36.0', async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return basicResponse('<html>live</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    });

    const online = await sw.dispatchFetch('https://artifacts.example.com/a/art_1', { mode: 'navigate', destination: 'document' });
    assert.equal(online.intercepted, true);
    assert.equal(online.response!.status, 200);
    assert.equal(await online.response!.text(), '<html>live</html>');
    assert.equal(sw.stores.size, 0, 'HTML documents are never stored in Cache Storage');

    fail = true;
    const offline = await sw.dispatchFetch('https://artifacts.example.com/a/art_1', { mode: 'navigate', destination: 'document' });
    assert.equal(offline.intercepted, true);
    assert.equal(offline.response!.status, 503);
    assert.equal(offline.response!.headers.get('cache-control'), 'no-store');
    const html = await offline.response!.text();
    assert.match(html, /id="oa-offline"/);
    assert.match(html, /#f2f2f0/);
    assert.match(html, /#1a1a19/);
    // The page asks the server whether it is back, which its own policy has to allow.
    assert.match(offline.response!.headers.get('content-security-policy') ?? '', /connect-src 'self'/);
  });

  it('takes an asset from the network when the cache cannot be opened, read or written', async () => {
    for (const broken of ['open', 'match', 'put'] as const) {
      const sw = runSw('0.36.0', async () => basicResponse('from the network'), broken);
      const asset = await sw.dispatchFetch('https://artifacts.example.com/_open-artifacts/shell/assets/index-D0pklYLq.js');
      assert.equal(asset.intercepted, true, broken);
      assert.equal(await asset.response!.text(), 'from the network', broken);
    }
  });

  it('the fallback page says why it is there, in the language chosen on the site, else the browser’s', async () => {
    assert.deepEqual(runOffline({ online: false }).says(), ['You’re offline', 'Try again', 'en']);
    assert.deepEqual(runOffline({ online: true }).says(), ['Can’t reach this site', 'Try again', 'en']);
    // This computer's own runtime: the network has no part in it.
    for (const online of [true, false]) assert.deepEqual(runOffline({ local: true, online }).says(), ['Open Artifacts isn’t running', 'Try again', 'en']);
    assert.deepEqual(runOffline({ online: false, language: 'zh-Hans-CN' }).says(), ['当前没有网络', '重试', 'zh-CN']);
    assert.deepEqual(runOffline({ local: true, language: 'zh' }).says(), ['Open Artifacts 没有在运行', '重试', 'zh-CN']);
    assert.deepEqual(runOffline({ online: false, language: 'pt-PT' }).says(), ['Você está offline', 'Tentar de novo', 'pt-BR']);
    assert.deepEqual(runOffline({ online: false, language: 'en-US', chosen: 'ko' }).says(), ['오프라인 상태입니다', '다시 시도', 'ko']);
    assert.deepEqual(runOffline({ online: false, language: 'fr', chosen: 'nope' }).says(), ['You’re offline', 'Try again', 'en']);
    // Without its script too.
    assert.match(runOffline({ local: true }).html, /<h1 id="t">Open Artifacts isn’t running<\/h1>/);
    assert.match(runOffline({}).html, /<h1 id="t">Can’t reach this site<\/h1>/);
    // The network goes and comes while the page is there.
    const page = runOffline({ online: true, answers: ['fails'] });
    page.navigator.onLine = false;
    await page.event('offline');
    assert.equal(page.says()[0], 'You’re offline');
    page.navigator.onLine = true;
    await page.event('online');
    assert.equal(page.says()[0], 'Can’t reach this site');
  });

  it('the fallback page opens the page again once the server answers, with no event from the browser', async () => {
    const page = runOffline({ local: true, answers: ['fails', 'fails', 502, 200] });
    for (let i = 0; i < 3; i++) await page.tick();
    assert.equal(page.reloads(), 0, 'a proxy’s 502 is not the server');
    await page.tick();
    assert.equal(page.reloads(), 1);
    assert.equal(page.waits(), false, 'it stops asking');
    assert.deepEqual(new Set(page.asked), new Set([`HEAD ${PWA_SW_PATH}`]));
    assert.deepEqual(page.delays, [1000, 2000, 3000, 3000], 'this computer is asked every 3 s');

    const site = runOffline({});
    for (let i = 0; i < 7; i++) await site.tick();
    assert.deepEqual(site.delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000], 'a site less and less often');
    // Out of view it asks nothing, and at once when it is looked at again.
    const asked = site.asked.length;
    site.document.hidden = true;
    await site.tick();
    assert.equal(site.waits(), false);
    site.document.hidden = false;
    await site.event('visibilitychange');
    assert.equal(site.asked.length, asked + 2);
    // Back here right after it opened the page again: no quick loop of reloads.
    assert.deepEqual(runOffline({ reloadedAt: Date.now() - 5000 }).delays, [30000]);
    assert.deepEqual(runOffline({ reloadedAt: Date.now() - 120_000 }).delays, [1000]);
  });

  it('evicts old versioned caches on activate and clears all managed caches on oa:clear-caches', async () => {
    const sw = runSw('0.37.0', async () => basicResponse('ok'));
    sw.stores.set(`${PWA_STATIC_CACHE_PREFIX}0.36.0`, new Map());
    sw.stores.set(`${PWA_STATIC_CACHE_PREFIX}0.37.0`, new Map());
    sw.stores.set('unrelated-cache', new Map());

    await sw.dispatchLifecycle('install');
    assert.equal(sw.skipWaitingCalls(), 1);

    await sw.dispatchLifecycle('activate');
    assert.equal(sw.claimCalls(), 1);
    assert.equal(sw.stores.has(`${PWA_STATIC_CACHE_PREFIX}0.36.0`), false, 'older version cache deleted');
    assert.equal(sw.stores.has(`${PWA_STATIC_CACHE_PREFIX}0.37.0`), true, 'current version cache kept');
    assert.equal(sw.stores.has('unrelated-cache'), true, 'unrelated cache left alone');

    await sw.dispatchMessage({ type: 'oa:clear-caches' });
    assert.equal(sw.stores.has(`${PWA_STATIC_CACHE_PREFIX}0.37.0`), false);
    assert.equal(sw.stores.has('unrelated-cache'), true);
  });
});

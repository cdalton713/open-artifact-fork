import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PWA_ICON_PATHS, PWA_MANIFEST_PATH, PWA_SW_CSP, PWA_SW_PATH, PWA_THEME_COLORS } from '@openartifactsai/protocol';
import { answerManifest, answerServiceWorker, withSiteIcon } from '../src/core/site-identity.ts';
import { cookiesSet, makeApp } from './app-fixture.ts';

describe('host PWA routes and site identity', () => {
  it('withSiteIcon updates apple-touch-icon for raster icons only and keeps SVG untouched', () => {
    const html =
      '<html><head><link rel="icon" href="data:," /><link rel="apple-touch-icon" sizes="180x180" href="/_open-artifacts/shell/pwa/apple-touch-icon.png" /></head></html>';
    const png = withSiteIcon(html, 'https://cdn.example.com/acme.png');
    assert.ok(png.includes('<link rel="icon" href="https://cdn.example.com/acme.png">'));
    assert.ok(png.includes('<link rel="apple-touch-icon" href="https://cdn.example.com/acme.png">'));

    const svg = withSiteIcon(html, 'https://cdn.example.com/acme.svg');
    assert.ok(svg.includes('<link rel="icon" href="https://cdn.example.com/acme.svg">'));
    assert.ok(svg.includes('href="/_open-artifacts/shell/pwa/apple-touch-icon.png"'), 'SVG keeps built-in PNG touch icon');
  });

  it('answerManifest and answerServiceWorker handle GET and HEAD only', async () => {
    const req = (path: string, method = 'GET') => new Request(`https://artifacts.example.com${path}`, { method });
    assert.equal(answerManifest(req(PWA_MANIFEST_PATH, 'POST'), { config: { appOrigin: 'https://artifacts.example.com', contentOrigin: 'https://{id}.content.example.com' } as never }), null);
    assert.equal(answerServiceWorker(req(PWA_SW_PATH, 'POST'), '0.36.0'), null);

    const headManifest = answerManifest(req(PWA_MANIFEST_PATH, 'HEAD'), { config: { siteName: 'Acme' } as never })!;
    assert.equal(headManifest.status, 200);
    assert.equal(await headManifest.text(), '');
    assert.equal(headManifest.headers.get('content-type'), 'application/manifest+json; charset=utf-8');

    const headSw = answerServiceWorker(req(PWA_SW_PATH, 'HEAD'), '0.36.0')!;
    assert.equal(headSw.status, 200);
    assert.equal(await headSw.text(), '');
    assert.equal(headSw.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(headSw.headers.get('cache-control'), 'no-cache');
    assert.equal(headSw.headers.get('service-worker-allowed'), '/');
    assert.equal(headSw.headers.get('content-security-policy'), PWA_SW_CSP);
  });

  it('serves /manifest.webmanifest and /sw.js publicly and cookie-free ahead of auth and plugins', async () => {
    let authRan = 0;
    const app = await makeApp({
      env: { OA_SITE_NAME: 'Acme Artifacts', OA_SITE_ICON: 'https://cdn.example.com/brand.svg' },
      plugins: [
        {
          plugin: {
            id: 'gate',
            apiVersion: 1,
            authenticate: () => {
              authRan++;
              return { kind: 'refuse', reason: 'not_allowed', message: 'Denied' };
            },
          },
        },
      ],
    });
    try {
      const mRes = await app.fetch(PWA_MANIFEST_PATH);
      assert.equal(mRes.status, 200);
      assert.equal(mRes.headers.get('set-cookie'), null);
      assert.equal(mRes.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
      assert.equal(mRes.headers.get('cache-control'), 'public, max-age=300');
      const manifest = (await mRes.json()) as { name: string; display: string; start_url: string; scope: string; icons: Array<{ src: string; purpose?: string }> };
      assert.equal(manifest.name, 'Acme Artifacts');
      assert.equal(manifest.display, 'standalone');
      assert.equal(manifest.start_url, '/');
      assert.equal(manifest.scope, '/');
      assert.equal(manifest.icons[0]!.src, 'https://cdn.example.com/brand.svg');
      assert.ok(manifest.icons.some((icon) => icon.src === PWA_ICON_PATHS.icon192));
      assert.ok(manifest.icons.some((icon) => icon.src === PWA_ICON_PATHS.maskable512 && icon.purpose === 'maskable'));

      const swRes = await app.fetch(PWA_SW_PATH);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get('set-cookie'), null);
      assert.equal(swRes.headers.get('cache-control'), 'no-cache');
      assert.equal(swRes.headers.get('service-worker-allowed'), '/');
      assert.equal(swRes.headers.get('content-security-policy'), PWA_SW_CSP);
      const swBody = await swRes.text();
      assert.match(swBody, /open-artifacts-static-/);
      assert.match(swBody, /<h1 id=\\"t\\">Can’t reach this site/);
      assert.equal(authRan, 0, 'public PWA endpoints bypass auth plugins');

      const signIn = await (await app.fetch('/auth/sign-in')).text();
      assert.ok(signIn.includes('<meta name="theme-color" media="(prefers-color-scheme: light)"'));
      assert.ok(signIn.includes('<meta name="theme-color" media="(prefers-color-scheme: dark)"'));
      assert.doesNotMatch(signIn, /apple-touch-icon/, 'iOS draws no SVG icon');
    } finally {
      await app.close();
    }
  });

  it('gives guest folder listing pages theme-color and a touch icon, and no manifest: it would open a sign-in page', async () => {
    const icon = 'https://cdn.example.com/acme.png';
    const app = await makeApp({ env: { OA_SITE_ICON: icon } });
    try {
      const ada = await app.person('Ada');
      const created = (await (await app.fetch('/api/open-artifacts.folders.create', { cookie: ada.cookie, body: { name: 'Guides' } })).json()) as { folder: { id: string } };
      const shared = (await (
        await app.fetch('/api/open-artifacts.folder.share', {
          cookie: ada.cookie,
          body: { id: created.folder.id, access: 'link', link: { role: 'viewer', on: true } },
        })
      ).json()) as { links: { viewer?: { url?: string } } };
      const url = shared.links.viewer?.url ?? '';
      const token = url.slice(url.lastIndexOf('/') + 1);
      const joined = await app.fetch(`/s/${token}`, {
        body: new URLSearchParams({ name: 'Guest' }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      const cookie = Object.entries(cookiesSet(joined))
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      const res = await app.fetch(`/f/${created.folder.id}`, { cookie });
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${PWA_THEME_COLORS.light}">`));
      assert.ok(html.includes(`<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${PWA_THEME_COLORS.dark}">`));
      assert.doesNotMatch(html, /rel="manifest"/);
      assert.ok(html.includes(`<link rel="apple-touch-icon" href="${icon}">`));
      // The host's own small pages declare the site's picture too.
      assert.ok((await (await app.fetch('/auth/sign-in')).text()).includes(`<link rel="apple-touch-icon" href="${icon}">`));
      assert.match(res.headers.get('content-security-policy') ?? '', /; manifest-src 'self';/);
    } finally {
      await app.close();
    }
  });
});

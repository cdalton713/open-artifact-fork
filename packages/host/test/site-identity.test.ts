/**
 * The site's own name and icon on its pages (`OA_SITE_NAME`, `OA_SITE_ICON`, `core/site-identity.ts`), so a browser
 * tab of the site reads as that site:
 *
 * - neither set: every page keeps its title and declares no icon of the site's, `/favicon.ico` finds none;
 * - the name: the home page's title and boot, the host's own pages and a type's page followed by it, an artifact's
 *   page keeping its own title; a plugin's brand name first; the Shell's top bar (`cloud.site`) unchanged;
 * - the icon: declared by every page of the app origin (in place of the Shell's blank one, its scripts' hashes in the
 *   CSP unchanged), and `/favicon.ico` sending there ahead of the plugins and the sign-in check.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HomeBoot, ShellBoot } from '@openartifactsai/protocol';
import { siteTypeRoutes, appRouter } from '../src/core/app/index.ts';
import { inlineScripts } from '../src/core/app/security.ts';
import { scriptHash } from '../src/core/auth/pages.ts';
import { SiteTypes } from '../src/core/catalog/site-types.ts';
import type { SiteTypeServices } from '../src/core/link/services.ts';
import { answerFavicon, withSiteIcon, withTitle } from '../src/core/site-identity.ts';
import { bootOf, makeApp, SHELL_HTML, type TestApp } from './app-fixture.ts';

const ICON = 'https://cdn.example.com/acme-icon.png';
const NAMED = { OA_SITE_NAME: 'Acme Artifacts', OA_SITE_ICON: ICON };
const NAV = { accept: 'text/html', 'sec-fetch-mode': 'navigate' };
const plugin = (id: string, hooks: Record<string, unknown>) => ({ plugin: { id, apiVersion: 1, ...hooks } });

const titleOf = (html: string): string | undefined => /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
const iconsOf = (html: string): string[] => [...html.matchAll(/<link\b[^>]*\brel="icon"[^>]*\bhref="([^"]*)"/g)].map((m) => m[1]!);

/** The app's routes with the published types' ones, and one type published to the site. */
async function withType(env: Record<string, string>): Promise<TestApp> {
  const router = appRouter();
  siteTypeRoutes(router);
  const app = await makeApp({ router, env: { OA_TYPES_PUBLISH: 'members', ...env } });
  app.ctx.siteTypes = { skill: async () => '# Poll kit' } as unknown as SiteTypeServices;
  return app;
}

async function publishType(app: TestApp, by: { id: string; siteRole: 'admin' | 'member' }): Promise<void> {
  const types = new SiteTypes(app.catalog.driver);
  const candidate = { id: 'poll-kit', uid: 'uid-poll', name: 'Poll kit', version: '1.0.0', description: 'Polls', sha256: 'a'.repeat(64), bytes: 7, capabilities: [], network: [] };
  await types.save(candidate, by, await types.plan(candidate, by), 'site');
}

describe('the pieces', () => {
  it('withSiteIcon: replaces the icon a page declares, else adds one at the end of its head, escaped', () => {
    assert.equal(withSiteIcon(SHELL_HTML, undefined), SHELL_HTML);
    const shell = withSiteIcon(SHELL_HTML, ICON);
    assert.deepEqual(iconsOf(shell), [ICON]);
    assert.equal(shell.replace(`<link rel="icon" href="${ICON}">`, '<link rel="icon" href="data:," />'), SHELL_HTML, 'only the icon changed');
    assert.equal(
      withSiteIcon('<head><link rel="shortcut icon" href="/x.ico"><title>T</title></head>', 'https://e.example/a"b.png'),
      '<head><link rel="icon" href="https://e.example/a&quot;b.png"><title>T</title></head>',
    );
    assert.equal(withSiteIcon('<html><head><title>T</title></head><body></body></html>', ICON), `<html><head><title>T</title><link rel="icon" href="${ICON}"></head><body></body></html>`);
  });

  it('withTitle: the first <title>, as text', () => {
    assert.equal(withTitle('<head><title>Open Artifacts</title></head>', 'A <b> & "c"'), '<head><title>A &lt;b&gt; &amp; &quot;c&quot;</title></head>');
  });

  it('answerFavicon: GET and HEAD of /favicon.ico only; to the icon, else a 404, either kept a few minutes', () => {
    const at = (path: string, method = 'GET') => new Request(`https://artifacts.example.com${path}`, { method });
    assert.equal(answerFavicon(at('/favicon.ico', 'POST'), { siteIcon: ICON }), null);
    assert.equal(answerFavicon(at('/favicon.png'), { siteIcon: ICON }), null);
    for (const method of ['GET', 'HEAD']) {
      const to = answerFavicon(at('/favicon.ico', method), { siteIcon: ICON })!;
      assert.equal(to.status, 302);
      assert.equal(to.headers.get('location'), ICON);
      assert.equal(to.headers.get('cache-control'), 'public, max-age=300');
    }
    const none = answerFavicon(at('/favicon.ico'), {})!;
    assert.equal(none.status, 404);
    assert.equal(none.headers.get('cache-control'), 'public, max-age=300');
  });
});

describe('a site without a name or an icon', () => {
  it('keeps every page as it was', async () => {
    const app = await makeApp();
    try {
      const ada = await app.person('Ada');
      const home = await (await app.fetch('/', { cookie: ada.cookie })).text();
      assert.equal(titleOf(home), 'Open Artifacts');
      assert.deepEqual(iconsOf(home), []);
      assert.equal((bootOf(home, '__OPEN_ARTIFACTS_HOME__') as HomeBoot).cloud?.siteName, undefined);
      const board = await app.artifact(ada.user);
      const shell = await (await app.fetch(`/a/${board.id}`, { cookie: ada.cookie })).text();
      assert.deepEqual(iconsOf(shell), ['data:,']);
      assert.equal((bootOf(shell) as ShellBoot).cloud?.siteName, undefined);
      const signIn = await (await app.fetch('/auth/sign-in')).text();
      assert.equal(titleOf(signIn), 'Sign in');
      assert.match(signIn, /<h1>Sign in<\/h1>/);
      assert.deepEqual(iconsOf(signIn), []);
      const noAccess = await (await app.fetch('/a/art_ffffffffffffffffffffffffff', { cookie: ada.cookie, headers: NAV })).text();
      assert.equal(titleOf(noAccess), 'No access');
      const favicon = await app.fetch('/favicon.ico');
      assert.equal(favicon.status, 404);
      assert.equal(favicon.headers.get('set-cookie'), null);
    } finally {
      await app.close();
    }
  });
});

describe('a site with OA_SITE_NAME and OA_SITE_ICON', () => {
  it('titles the home page with its name and leaves the top bar alone', async () => {
    const app = await makeApp({ env: NAMED });
    try {
      const ada = await app.person('Ada');
      const home = await (await app.fetch('/', { cookie: ada.cookie })).text();
      assert.equal(titleOf(home), 'Acme Artifacts');
      assert.deepEqual(iconsOf(home), [ICON]);
      const boot = bootOf(home, '__OPEN_ARTIFACTS_HOME__') as HomeBoot;
      assert.equal(boot.cloud?.siteName, 'Acme Artifacts');
      assert.equal(boot.cloud?.site, undefined, 'no brand: the Shell shows no site mark in its top bar');
    } finally {
      await app.close();
    }
  });

  it("keeps an artifact's page as its own, with the site's icon in place of the blank one and its scripts allowed", async () => {
    const app = await makeApp({ env: NAMED });
    try {
      const ada = await app.person('Ada');
      const board = await app.artifact(ada.user, { title: 'Quarterly report' });
      const answer = await app.fetch(`/a/${board.id}`, { cookie: ada.cookie });
      const shell = await answer.text();
      assert.equal(titleOf(shell), 'Artifact', 'the Shell titles the tab with the artifact (an untitled one: the site)');
      assert.deepEqual(iconsOf(shell), [ICON]);
      const boot = bootOf(shell) as ShellBoot;
      assert.equal(boot.title, 'Quarterly report');
      assert.equal(boot.cloud?.siteName, 'Acme Artifacts');
      assert.equal(boot.cloud?.site, undefined);
      // Every inline script the page holds is allowed by its hash: the icon went in beside them, not into one.
      const csp = answer.headers.get('content-security-policy') ?? '';
      const scripts = inlineScripts(shell);
      assert.equal(scripts.length, 1);
      for (const script of scripts) assert.ok(csp.includes(await scriptHash(script)), csp);
    } finally {
      await app.close();
    }
  });

  it("follows the host's own pages' titles with the name and gives them the icon", async () => {
    const app = await makeApp({ env: NAMED });
    try {
      const ada = await app.person('Ada');
      const signIn = await (await app.fetch('/auth/sign-in')).text();
      assert.equal(titleOf(signIn), 'Sign in · Acme Artifacts');
      assert.match(signIn, /<h1>Sign in · Acme Artifacts<\/h1>/);
      assert.deepEqual(iconsOf(signIn), [ICON]);
      const noAccess = await (await app.fetch('/a/art_ffffffffffffffffffffffffff', { cookie: ada.cookie, headers: NAV })).text();
      assert.equal(titleOf(noAccess), 'No access · Acme Artifacts');
      assert.deepEqual(iconsOf(noAccess), [ICON]);
      const zh = await (await app.fetch('/a/art_ffffffffffffffffffffffffff', { cookie: ada.cookie, headers: { ...NAV, 'accept-language': 'zh-CN' } })).text();
      assert.equal(titleOf(zh), '无权访问 · Acme Artifacts');
      const gone = await (await app.fetch('/s/nope', { headers: NAV })).text();
      assert.match(titleOf(gone)!, / · Acme Artifacts$/);
      // A JSON error a browser navigated to becomes the error page.
      const error = await app.fetch('/t/nope-kit', { cookie: ada.cookie, headers: NAV });
      assert.equal(error.status, 404);
      const text = await error.text();
      assert.equal(titleOf(text), 'Not found · Acme Artifacts');
      assert.deepEqual(iconsOf(text), [ICON]);
    } finally {
      await app.close();
    }
  });

  it("follows a type's page's title with the name", async () => {
    const app = await withType(NAMED);
    try {
      const ada = await app.person('Ada');
      await publishType(app, { id: ada.user.id, siteRole: 'member' });
      const page = await (await app.fetch('/t/poll-kit', { cookie: ada.cookie, headers: NAV })).text();
      assert.equal(titleOf(page), 'Poll kit · Acme Artifacts');
      assert.deepEqual(iconsOf(page), [ICON]);
    } finally {
      await app.close();
    }
    const plain = await withType({});
    try {
      const ada = await plain.person('Ada');
      await publishType(plain, { id: ada.user.id, siteRole: 'member' });
      assert.equal(titleOf(await (await plain.fetch('/t/poll-kit', { cookie: ada.cookie, headers: NAV })).text()), 'Open Artifacts', 'its script titles it');
    } finally {
      await plain.close();
    }
  });

  it('sends /favicon.ico to the icon ahead of the plugins and the sign-in check', async () => {
    let asked = 0;
    const app = await makeApp({
      env: NAMED,
      plugins: [
        plugin('gate', {
          auth: {
            authenticate: async () => {
              asked += 1;
              return null;
            },
          },
        }),
      ],
    });
    try {
      for (const method of ['GET', 'HEAD']) {
        const answer = await app.fetch('/favicon.ico', { method, cookie: 'oa_session=whatever' });
        assert.equal(answer.status, 302);
        assert.equal(answer.headers.get('location'), ICON);
        assert.equal(answer.headers.get('set-cookie'), null);
        assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
      }
      assert.equal(asked, 0, 'no plugin was asked who this is');
      assert.notEqual((await app.fetch('/favicon.ico', { method: 'POST', body: '' })).status, 302);
    } finally {
      await app.close();
    }
  });
});

describe('a plugin brand and OA_SITE_NAME', () => {
  it("names the pages with the brand's name first", async () => {
    const app = await makeApp({ env: NAMED, plugins: [plugin('brand', { ui: { brand: { name: 'Acme Brand' } } })] });
    try {
      const ada = await app.person('Ada');
      const home = await (await app.fetch('/', { cookie: ada.cookie })).text();
      assert.equal(titleOf(home), 'Acme Brand');
      const boot = bootOf(home, '__OPEN_ARTIFACTS_HOME__') as HomeBoot;
      assert.equal(boot.cloud?.siteName, 'Acme Brand');
      assert.deepEqual(boot.cloud?.site, { brand: { name: 'Acme Brand' } });
      assert.equal(titleOf(await (await app.fetch('/auth/sign-in')).text()), 'Sign in · Acme Brand');
    } finally {
      await app.close();
    }
  });

  it('a brand alone names the pages as before, with no icon', async () => {
    const app = await makeApp({ plugins: [plugin('brand', { ui: { brand: { name: 'Acme Brand' } } })] });
    try {
      const signIn = await (await app.fetch('/auth/sign-in')).text();
      assert.equal(titleOf(signIn), 'Sign in · Acme Brand');
      assert.deepEqual(iconsOf(signIn), []);
      assert.equal((await app.fetch('/favicon.ico')).status, 404);
    } finally {
      await app.close();
    }
  });
});

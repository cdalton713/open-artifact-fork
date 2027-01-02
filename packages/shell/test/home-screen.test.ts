import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ShareView, ShellBoot } from '@openartifactsai/protocol';
import { appManifest, HOME_SCREEN_ATTRIBUTE, homeScreen, homeScreenInvitation, homeScreenStart } from '../src/shell/home-screen.ts';

type Tag = Record<string, string> & { tag: string };

/** A window at `href` with the head the Shell's page has, and what was added to it. */
function fakeWindow(href: string, framed = false, vendor = 'Google Inc.') {
  const url = new URL(href);
  const viewport = { content: 'width=device-width, initial-scale=1' };
  const added: Tag[] = [];
  const attributes = new Set<string>();
  const win = {
    location: { href, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash },
    navigator: { vendor },
    document: {
      documentElement: { setAttribute: (name: string) => void attributes.add(name), hasAttribute: (name: string) => attributes.has(name) },
      head: { append: (tag: Tag) => void added.push(tag) },
      createElement: (tag: string) => ({ tag }) as Tag,
      querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? viewport : null),
    },
  } as Record<string, unknown>;
  win.parent = framed ? {} : win;
  const manifest = (): Record<string, unknown> => {
    const href = added.find((t) => t.rel === 'manifest')?.href ?? '';
    assert.match(href, /^data:application\/manifest\+json,/);
    return JSON.parse(decodeURIComponent(href.slice(href.indexOf(',') + 1))) as Record<string, unknown>;
  };
  const meta = (name: string): string | undefined => added.find((t) => t.tag === 'meta' && t.name === name)?.content;
  return { win: win as unknown as Window, added, attributes, viewport, manifest, meta };
}

const SITE = 'https://site.example';
const boot = { id: 'art_1', type: 'design', title: 'Checkout', cloud: { role: 'viewer' } } as unknown as ShellBoot;

describe('homeScreen', () => {
  it('makes a preview on a site an app of its own on a phone’s home screen', () => {
    const f = fakeWindow(`${SITE}/a/art_1#preview-phone`);
    homeScreen(f.win, boot);
    assert.equal(f.viewport.content, 'width=device-width, initial-scale=1, viewport-fit=cover');
    assert.equal(f.meta('apple-mobile-web-app-capable'), 'yes');
    assert.equal(f.meta('apple-mobile-web-app-status-bar-style'), 'black-translucent');
    assert.ok(f.attributes.has(HOME_SCREEN_ATTRIBUTE));
    // Safari keeps the first manifest it reads: none until the page knows where its icon opens.
    assert.equal(f.added.some((t) => t.rel === 'manifest'), false);
    homeScreenStart(f.win, 'Checkout', null);
    // The whole site is its scope: an invitation (/s/…) leads to /a/….
    assert.deepEqual(f.manifest(), { name: 'Checkout', display: 'standalone', scope: `${SITE}/`, start_url: `${SITE}/a/art_1#preview-phone` });
  });

  it('leaves every other page as it is', () => {
    const others: Array<[string, unknown, boolean?]> = [
      [`${SITE}/a/art_1`, boot],
      [`${SITE}/a/art_1#play-phone`, boot],
      [`${SITE}/a/art_1#page=flows`, boot],
      // A type whose pages have no previews, a preview another page frames, and one that is not on a site.
      [`${SITE}/a/art_1#preview-phone`, { ...boot, type: 'slides' }],
      [`${SITE}/a/art_1#preview-phone`, boot, true],
      ['http://127.0.0.1:4800/a/art_1#preview-phone', { ...boot, cloud: undefined }],
      [`${SITE}/a/art_1#preview-phone`, null],
    ];
    for (const [href, of, framed] of others) {
      const f = fakeWindow(href, framed);
      homeScreen(f.win, of as ShellBoot | null);
      homeScreenStart(f.win, 'Checkout', `${SITE}/s/token`);
      assert.deepEqual([f.added, f.attributes.size, f.viewport.content], [[], 0, 'width=device-width, initial-scale=1'], href);
    }
  });

  it('opens at the invitation, or at the artifact’s own address when there is none', () => {
    for (const [invitation, start] of [
      [`${SITE}/s/token`, `${SITE}/s/token#preview-phone`],
      [null, `${SITE}/a/art_1?lang=zh#preview-phone`],
    ] as const) {
      const f = fakeWindow(`${SITE}/a/art_1?lang=zh#preview-phone`);
      homeScreen(f.win, boot);
      homeScreenStart(f.win, 'Checkout', invitation);
      assert.equal(f.manifest().start_url, start);
    }
  });
});

describe('homeScreenInvitation', () => {
  const view = (access: string, links: ShareView['links']): ShareView => ({ links, cloud: { access } }) as unknown as ShareView;
  const link = (role: string, on = true): { on: boolean; url: string } => ({ on, url: `${SITE}/s/${role}` });

  it('is the narrowest invitation the viewer may pass on, as a preview is for viewing', () => {
    assert.equal(homeScreenInvitation(view('link', { editor: link('editor'), commenter: link('commenter'), viewer: link('viewer') })), `${SITE}/s/viewer`);
    assert.equal(homeScreenInvitation(view('link', { commenter: link('commenter'), viewer: link('viewer', false) })), `${SITE}/s/commenter`);
    assert.equal(homeScreenInvitation(view('link', { viewer: { on: true } })), null, 'told it is on, not given its address');
  });

  it('is none where the artifact’s own address does: open to everyone, or to nobody by link', () => {
    assert.equal(homeScreenInvitation(view('public', { viewer: link('viewer') })), null);
    assert.equal(homeScreenInvitation(view('restricted', { viewer: link('viewer') })), null);
    assert.equal(homeScreenInvitation({ links: { viewer: link('viewer') } } as unknown as ShareView), null);
  });
});

it('the page is as tall as the screen on the home screen only', () => {
  const html = readFileSync(new URL('../src/shell/index.html', import.meta.url), 'utf8');
  assert.match(html, new RegExp(`@media \\(display-mode: standalone\\) \\{\\s*:root\\[${HOME_SCREEN_ATTRIBUTE}\\] \\{\\s*height: 100vh;`));
});

describe('appManifest', () => {
  it('links /manifest.webmanifest on top-level hosted and local Shell pages', () => {
    for (const [href, of] of [
      [`${SITE}/a/art_1`, boot],
      ['http://127.0.0.1:4800/a/art_1', { id: 'art_1', type: 'slides', title: 'Deck' }],
    ] as const) {
      const f = fakeWindow(href);
      homeScreen(f.win, of as ShellBoot);
      appManifest(f.win, of as ShellBoot);
      const link = f.added.find((t) => t.rel === 'manifest');
      assert.deepEqual(link, { tag: 'link', rel: 'manifest', href: '/manifest.webmanifest', crossOrigin: 'use-credentials' }, href);
    }
  });

  it('is left out in WebKit, where an icon made at an artifact would open the library instead of the artifact', () => {
    const f = fakeWindow(`${SITE}/a/art_1`, false, 'Apple Computer, Inc.');
    homeScreen(f.win, boot);
    appManifest(f.win, boot);
    assert.equal(f.added.length, 0);
  });

  it('leaves #preview- pages, framed Shells and standalone type servers without /manifest.webmanifest', () => {
    // Design #preview- keeps only its own data: manifest (#212: Safari keeps the first manifest it reads).
    const preview = fakeWindow(`${SITE}/a/art_1#preview-phone`);
    homeScreen(preview.win, boot);
    appManifest(preview.win, boot);
    assert.equal(preview.added.some((t) => t.rel === 'manifest'), false);
    homeScreenStart(preview.win, 'Checkout', null);
    assert.equal(preview.added.filter((t) => t.rel === 'manifest').length, 1);
    assert.equal(preview.manifest().name, 'Checkout');

    // Framed Shell (embed) and standalone type-server Shell skip /manifest.webmanifest.
    const framed = fakeWindow(`${SITE}/a/art_1`, true);
    appManifest(framed.win, boot);
    assert.equal(framed.added.length, 0);

    const standalone = fakeWindow('http://127.0.0.1:4810/design/tok/');
    appManifest(standalone.win, { ...boot, cloud: undefined, typeServer: { role: 'owner' } } as unknown as ShellBoot);
    assert.equal(standalone.added.length, 0);
  });
});

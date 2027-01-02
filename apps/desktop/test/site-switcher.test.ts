/**
 * The site switcher in the library's heading, as logic (`renderer/src/site-switcher.ts`): what its button says (the
 * default site, or only this computer), its dot (signed out, not reachable), and its rows (the sites that are on, in
 * the daemon's order; the default checked; what a click does; which have Open).
 */
import type { SitesView, SiteView } from '@openartifactsai/protocol';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buttonWords, defaultSiteOf, dotOf, switcherButton, switcherRows } from '../renderer/src/site-switcher.ts';
import { wordsFor } from '../renderer/src/words.ts';

const LIVE = { live: { access: ['link' as const], roles: ['viewer' as const, 'editor' as const] } };
const SNAPSHOT = { snapshot: { access: ['link' as const], roles: ['viewer' as const] } };

const site = (id: string, over: Partial<SiteView> = {}): SiteView => ({
  id,
  name: id === 'local' ? 'This network' : id === 'official' ? 'Open Artifacts' : id,
  url: id === 'local' ? null : id === 'official' ? 'https://open-artifacts.ai' : `https://${id}.example.com`,
  builtin: id === 'local' || id === 'official',
  isDefault: false,
  enabled: true,
  account: null,
  state: id === 'local' ? 'ready' : 'signed_out',
  caps: id === 'local' ? LIVE : SNAPSHOT,
  signedIn: [],
  shared: 0,
  ...over,
});

const ready = { state: 'ready' as const, account: { name: 'Ann' }, signedIn: ['snapshot' as const] };

const view = (defaultSite: string | null, sites: SiteView[]): SitesView => ({ enabled: true, sites, defaultSite, autoShare: 'manual' });

const en = wordsFor('en');
const zh = wordsFor('zh');

describe('the switcher button', () => {
  it('names the default site; none, or this network, is only this computer', () => {
    const sites = [site('local'), site('official', ready), site('work', { ...ready, caps: LIVE })];
    assert.equal(switcherButton(null), null);
    assert.deepEqual(buttonWords(null, en), { text: 'Sites', label: 'Sites' });

    const work = switcherButton(view('work', sites));
    assert.equal(work?.site?.id, 'work');
    assert.equal(work?.dot, null);
    assert.deepEqual(buttonWords(work, en), { text: 'work', label: 'New shares go to: work' });

    for (const none of [null, 'local', 'gone']) {
      const button = switcherButton(view(none, sites));
      assert.equal(button?.site, null, String(none));
      assert.equal(buttonWords(button, en).text, 'Only on this computer');
      assert.equal(buttonWords(button, zh).text, '只在本机');
    }
    // A default that is turned off is no default.
    assert.equal(defaultSiteOf(view('work', [site('local'), site('work', { ...ready, enabled: false })])), null);
  });

  it('has a dot for a default site that is signed out or cannot be reached, and says so', () => {
    const signedOut = switcherButton(view('official', [site('local'), site('official')]));
    assert.equal(signedOut?.dot, 'signed_out');
    assert.equal(buttonWords(signedOut, en).label, 'New shares go to: Open Artifacts · Not signed in');
    const offline = switcherButton(view('official', [site('local'), site('official', { ...ready, state: 'offline' })]));
    assert.equal(offline?.dot, 'offline');
    assert.match(buttonWords(offline, en).label, /Could not be reached$/);
    assert.equal(dotOf(site('local')), null);
    assert.equal(dotOf(site('official', ready)), null);
  });
});

describe('the switcher rows', () => {
  const sites = [
    site('local'),
    site('official', { ...ready, caps: { ...SNAPSHOT, ...LIVE } }),
    site('work', { caps: LIVE }),
    site('old', { ...ready, enabled: false }),
    site('broken', { state: 'unsupported', caps: {} }),
  ];

  it('lists the sites that are on, in the daemon order, with what each offers', () => {
    const rows = switcherRows(view('official', sites));
    assert.deepEqual(
      rows.map((r) => r.site.id),
      ['local', 'official', 'work', 'broken'],
    );
    assert.deepEqual(
      rows.map((r) => r.offers),
      [null, 'live', 'live', null],
    );
    assert.deepEqual(
      rows.map((r) => r.host),
      ['', 'open-artifacts.ai', 'work.example.com', 'broken.example.com'],
    );
    assert.equal(switcherRows(view(null, [site('local'), site('snap', ready)]))[1]?.offers, 'snapshot');
  });

  it('checks the default; this network when there is none', () => {
    assert.deepEqual(
      switcherRows(view('official', sites)).map((r) => r.checked),
      [false, true, false, false],
    );
    assert.deepEqual(
      switcherRows(view(null, sites)).map((r) => r.checked),
      [true, false, false, false],
    );
  });

  it('a click clears the default (this network), makes a site the default, or signs in first; never on the default or a site of no use', () => {
    assert.deepEqual(
      switcherRows(view('official', sites)).map((r) => r.pick),
      ['none', null, 'signin', null],
    );
    assert.deepEqual(
      switcherRows(view(null, sites)).map((r) => r.pick),
      [null, 'default', 'signin', null],
    );
  });

  it('has Open on every site but this network, and a dot on those that are not ready', () => {
    const rows = switcherRows(view('official', sites));
    assert.deepEqual(
      rows.map((r) => r.open),
      [false, true, true, true],
    );
    assert.deepEqual(
      rows.map((r) => r.dot),
      [null, null, 'signed_out', 'unsupported'],
    );
  });
});

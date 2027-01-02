/**
 * The add-site dialog, without a DOM: what its review says of an address (a new site, one this computer has, the
 * official site's live address, an address on the official site's host), and whether "Make this the default site"
 * starts checked.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SitesView, SiteView } from '@openartifactsai/protocol';
import { addSiteCase, defaultOnAdd, onSubdomainOf } from '../src/settings/logic/index.ts';

const LIVE = { live: { access: ['link' as const], roles: ['viewer' as const, 'editor' as const] } };

const site = (id: string, over: Partial<SiteView> = {}): SiteView => ({
  id,
  name: id === 'local' ? 'This network' : id === 'official' ? 'Open Artifacts' : id,
  url: id === 'local' ? null : id === 'official' ? 'https://open-artifacts.ai' : `https://${id}.example.com`,
  builtin: id === 'local' || id === 'official',
  isDefault: false,
  enabled: true,
  account: null,
  state: 'signed_out',
  caps: { snapshot: { access: ['link'], roles: ['viewer'] } },
  signedIn: [],
  shared: 0,
  ...over,
});

const sites = (official: Partial<SiteView> = {}, defaultSite: string | null = 'official'): SitesView => ({
  enabled: true,
  sites: [site('local'), site('official', official), site('work')],
  defaultSite,
  autoShare: 'manual',
});

const OFFICIAL_LIVE = 'https://app.open-artifacts.ai';

describe('onSubdomainOf', () => {
  it('compares host names, ports and paths aside', () => {
    assert.equal(onSubdomainOf('https://app.open-artifacts.ai', 'https://open-artifacts.ai'), true);
    assert.equal(onSubdomainOf('https://a.b.open-artifacts.ai:8443/x', 'https://open-artifacts.ai'), true);
    assert.equal(onSubdomainOf('https://open-artifacts.ai', 'https://open-artifacts.ai'), false, 'the host itself is not a subdomain');
    assert.equal(onSubdomainOf('https://evil-open-artifacts.ai', 'https://open-artifacts.ai'), false);
    assert.equal(onSubdomainOf('https://open-artifacts.ai.example.com', 'https://open-artifacts.ai'), false);
    assert.equal(onSubdomainOf('https://App.Open-Artifacts.AI', 'https://open-artifacts.ai'), true);
    assert.equal(onSubdomainOf('not an address', 'https://open-artifacts.ai'), false);
    assert.equal(onSubdomainOf('https://app.open-artifacts.ai', null), false);
  });
});

describe("the add dialog's review", () => {
  it('a new address is a new site', () => {
    assert.deepEqual(addSiteCase({ url: 'https://artifacts.acme.com' }, sites()), { kind: 'new' });
    assert.deepEqual(addSiteCase({ url: 'https://artifacts.acme.com' }, null), { kind: 'new' });
  });

  it("the official site's live address, signed in for live or not", () => {
    const view = sites({ liveUrl: OFFICIAL_LIVE, caps: LIVE });
    const out = addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, view);
    assert.equal(out.kind, 'officialLive');
    assert.equal(out.kind === 'officialLive' && out.signedIn, false);
    assert.equal(out.kind === 'officialLive' && out.official.id, 'official');

    const signed = addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, sites({ liveUrl: OFFICIAL_LIVE, caps: LIVE, signedIn: ['live'], account: { name: 'Ann' } }));
    assert.equal(signed.kind === 'officialLive' && signed.signedIn, true);
    // Signed in for snapshots only: live is still to sign in.
    const snapshotOnly = addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, sites({ liveUrl: OFFICIAL_LIVE, caps: LIVE, signedIn: ['snapshot'], account: { name: 'Ann' } }));
    assert.equal(snapshotOnly.kind === 'officialLive' && snapshotOnly.signedIn, false);
  });

  it('the official site at its own address, or turned off, or with no live address of its own, is a site this computer has', () => {
    assert.deepEqual(addSiteCase({ url: 'https://open-artifacts.ai', known: 'official' }, sites({ liveUrl: OFFICIAL_LIVE })), { kind: 'known', name: 'official' });
    assert.deepEqual(addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, sites({ liveUrl: OFFICIAL_LIVE, enabled: false })), { kind: 'known', name: 'official' });
    assert.deepEqual(addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, sites({ liveUrl: OFFICIAL_LIVE, state: 'unsupported' })), { kind: 'known', name: 'official' });
    assert.deepEqual(addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, sites()), { kind: 'known', name: 'official' });
    assert.deepEqual(addSiteCase({ url: OFFICIAL_LIVE, known: 'official' }, null), { kind: 'known', name: 'official' });
    assert.deepEqual(addSiteCase({ url: 'https://work.example.com', known: 'work' }, sites()), { kind: 'known', name: 'work' });
  });

  it("an address on the official site's host that this computer does not have is added as a site of its own, with a note", () => {
    const out = addSiteCase({ url: OFFICIAL_LIVE }, sites());
    assert.equal(out.kind, 'officialHost');
    assert.equal(out.kind === 'officialHost' && out.official.name, 'Open Artifacts');
    // Without the list there is no official site to compare with: a new site, no note.
    assert.deepEqual(addSiteCase({ url: OFFICIAL_LIVE }, null), { kind: 'new' });
    // Another site's subdomain is nothing special.
    assert.deepEqual(addSiteCase({ url: 'https://live.work.example.com' }, sites()), { kind: 'new' });
  });
});

describe('"Make this the default site"', () => {
  it('starts checked when there is no default site, or it is this network; else not', () => {
    assert.equal(defaultOnAdd(sites({}, null)), true);
    assert.equal(defaultOnAdd(sites({}, 'local')), true);
    assert.equal(defaultOnAdd(sites({}, 'official')), false);
    assert.equal(defaultOnAdd(sites({}, 'work')), false);
    assert.equal(defaultOnAdd(null), false, 'the sites could not be read');
  });
});

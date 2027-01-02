/**
 * The sites contract (`sites.ts`): reading a site's discovery document (and refusing what a hostile one sends), an
 * account's capabilities over a site's, what each option's standing is, the settings with the keys they replaced read,
 * and a new site's name.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FALLBACK_LIVE_CAPS,
  FALLBACK_SNAPSHOT_CAPS,
  OFFICIAL_SITE,
  OFFICIAL_SITE_URL,
  SITE_DISCOVERY_VERSION,
  accessStanding,
  accountLiveApi,
  buildSiteDiscovery,
  readSiteDiscovery,
  roleStanding,
  sharingOf,
  siteCapsOf,
  siteNameFor,
  siteOrigin,
  syncModesOf,
  syncStanding,
  withAccountCaps,
  type SiteCaps,
} from '../src/index.ts';

const SITE = 'https://share.example.com';

const good = (): Record<string, unknown> => ({
  open_artifacts: SITE_DISCOVERY_VERSION,
  site: { name: 'Example', icon: `${SITE}/icon.png`, account_url: `${SITE}/account`, terms_url: 'https://legal.example.org/terms', privacy_url: `${SITE}/privacy` },
  snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'], copy: true },
  live: { protocol: 1, api: `${SITE}/link`, access: ['restricted', 'link'], roles: ['viewer', 'commenter'], people: ['email'] },
  upcoming: { roles: ['editor'], live: true },
  auth: { device: `${SITE}/device` },
});

test('siteOrigin: https anywhere, plain http on this computer only, never with credentials', () => {
  assert.equal(siteOrigin('https://share.example.com/some/path?q=1'), SITE);
  assert.equal(siteOrigin('http://127.0.0.1:4800/x'), 'http://127.0.0.1:4800');
  assert.equal(siteOrigin('http://localhost:9'), 'http://localhost:9');
  assert.equal(siteOrigin('http://share.example.com'), null);
  assert.equal(siteOrigin('http://192.168.1.4'), null);
  assert.equal(siteOrigin('https://user:pw@share.example.com'), null);
  assert.equal(siteOrigin('ftp://share.example.com'), null);
  assert.equal(siteOrigin('javascript:alert(1)'), null);
  assert.equal(siteOrigin(''), null);
  assert.equal(siteOrigin(42), null);
});

test('readSiteDiscovery: a good document is read whole, and siteCapsOf draws what a client shows', () => {
  const read = readSiteDiscovery(good(), SITE);
  assert.ok('discovery' in read, JSON.stringify(read));
  const { discovery } = read;
  assert.equal(discovery.site.name, 'Example');
  assert.equal(discovery.site.icon, `${SITE}/icon.png`);
  assert.equal(discovery.site.account_url, `${SITE}/account`);
  assert.equal(discovery.site.terms_url, 'https://legal.example.org/terms');
  assert.equal(discovery.auth?.device, `${SITE}/device`);
  assert.deepEqual(discovery.snapshot, { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'], copy: true });
  const caps = siteCapsOf(discovery);
  assert.deepEqual(caps.snapshot, { access: ['link'], roles: ['viewer'], copy: true });
  assert.deepEqual(caps.live, { access: ['restricted', 'link'], roles: ['viewer', 'commenter'], people: ['email'] });
  assert.deepEqual(caps.upcoming, { roles: ['editor'], live: true });
  assert.deepEqual(syncModesOf(caps), ['live', 'snapshot']);
});

test('readSiteDiscovery: the site\'s own addresses are its origin or a subdomain of its host, and nothing else', () => {
  const at = (api: string, site = SITE) => {
    const read = readSiteDiscovery({ open_artifacts: 1, site: { name: 'S' }, live: { protocol: 1, api, access: ['link'], roles: ['viewer'], guests: false } }, site);
    return 'discovery' in read ? read.discovery.live : null;
  };
  const host = new URL(SITE).hostname;
  // A subdomain of the site's host, over https: the site's own.
  assert.equal(at(`https://app.${host}/api/open-artifacts.link.`)?.api, `https://app.${host}/api/open-artifacts.link.`);
  assert.equal(at(`https://a.b.${host}/x`)?.api, `https://a.b.${host}/x`);
  // `guests: false` is kept; anything else is absent.
  assert.equal(at(`${SITE}/x`)?.guests, false);
  // Not its own: a host that only ends with the same letters, the parent, a sibling, plain http, credentials, a port.
  for (const api of [`https://evil${host}/x`, `https://${host}.evil.example/x`, `https://${host.split('.').slice(1).join('.')}/x`, `http://app.${host}/x`, `https://u:p@app.${host}/x`]) {
    assert.equal(at(api), null, api);
  }
  // A site read from a subdomain does not get its parent or a sibling.
  assert.equal(at(`https://${host}/x`, `https://app.${host}`), null);
  assert.equal(at(`https://other.${host}/x`, `https://app.${host}`), null);
  // A site on this computer (plain http, while developing): another port of it, or a subdomain of it, and no other host.
  assert.equal(at('http://localhost:4901/x', 'http://localhost:4900')?.api, 'http://localhost:4901/x');
  assert.equal(at('http://app.localhost:4901/x', 'http://localhost:4900')?.api, 'http://app.localhost:4901/x');
  for (const api of ['http://localhost.example.com:4900/x', 'http://192.168.1.5:4900/x', 'http://nas.lan:4900/x']) assert.equal(at(api, 'http://localhost:4900'), null, api);
  assert.equal(at('http://localhost:4900/x', 'http://app.localhost:4900'), null);
});

test('readSiteDiscovery: hostile and broken documents are refused or cut down to what is safe', () => {
  // Not a document.
  for (const value of [null, 'text', 42, [], [good()]]) assert.ok('problem' in readSiteDiscovery(value, SITE), JSON.stringify(value));
  // Another version.
  assert.ok('problem' in readSiteDiscovery({ ...good(), open_artifacts: 2 }, SITE));
  // A site address that is not https.
  assert.ok('problem' in readSiteDiscovery(good(), 'http://share.example.com'));
  // An API on another origin: that line is dropped; with both gone, it offers nothing.
  const elsewhere = { ...good(), snapshot: { protocol: 1, api: 'https://evil.example/api', access: ['link'], roles: ['viewer'] }, live: { protocol: 1, api: 'http://share.example.com/link', access: ['link'], roles: ['viewer'] } };
  const read = readSiteDiscovery(elsewhere, SITE);
  assert.ok('problem' in read && /neither/.test(read.problem));
  // Unknown roles, access and people are dropped; a line left with none is gone.
  const odd = readSiteDiscovery(
    {
      ...good(),
      snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link', 'everyone', { a: 1 }], roles: ['viewer', 'owner', 'admin'], people: ['robots'], copy: 'yes' },
      live: { protocol: 1, api: `${SITE}/link`, access: ['nobody'], roles: ['viewer'] },
    },
    SITE,
  );
  assert.ok('discovery' in odd);
  assert.deepEqual(odd.discovery.snapshot, { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'] });
  assert.equal(odd.discovery.live, undefined);
  // A protocol that is not a positive integer.
  for (const protocol of [0, -1, 1.5, 'one', null]) {
    const r = readSiteDiscovery({ ...good(), live: undefined, snapshot: { protocol, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'] } }, SITE);
    assert.ok('problem' in r, String(protocol));
  }
  // Addresses: javascript:, plain http and another origin where the site's own is needed are dropped.
  const links = readSiteDiscovery(
    {
      ...good(),
      site: { name: 'A\u0000B\u001b[31m'.padEnd(200, 'x'), icon: 'javascript:alert(1)', account_url: 'https://evil.example/account', terms_url: 'http://plain.example/terms', privacy_url: 'data:text/html,hi' },
      auth: { device: 'https://evil.example/device' },
    },
    SITE,
  );
  assert.ok('discovery' in links);
  const site = links.discovery.site;
  assert.equal(site.icon, undefined);
  assert.equal(site.account_url, undefined);
  assert.equal(site.terms_url, undefined);
  assert.equal(site.privacy_url, undefined);
  assert.equal(links.discovery.auth, undefined);
  // Control characters gone, and at most 80 characters.
  assert.ok(!/[\u0000-\u001f]/.test(site.name));
  assert.ok(site.name.length <= 80);
  // No name: its host.
  const unnamed = readSiteDiscovery({ ...good(), site: 'nope' }, SITE);
  assert.ok('discovery' in unnamed);
  assert.equal(unnamed.discovery.site.name, 'share.example.com');
  // Keys that are not the contract's are not kept.
  const extra = readSiteDiscovery({ ...good(), __proto__: { polluted: true }, script: '<script>' }, SITE);
  assert.ok('discovery' in extra);
  assert.equal((extra.discovery as unknown as Record<string, unknown>).script, undefined);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('buildSiteDiscovery refuses what a client would refuse', () => {
  const doc = buildSiteDiscovery(SITE, { site: { name: 'Mine' }, snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'] } });
  assert.equal(doc.open_artifacts, SITE_DISCOVERY_VERSION);
  assert.throws(() => buildSiteDiscovery(SITE, { site: { name: 'Mine' } }), /neither/);
  assert.throws(
    () => buildSiteDiscovery(SITE, { site: { name: 'Mine' }, snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'] }, live: { protocol: 1, api: 'https://other.example/link', access: ['link'], roles: ['viewer'] } }),
    /live is not valid/,
  );
});

test('withAccountCaps: what the account has replaces what the site offers, per protocol; nothing sent changes nothing', () => {
  const site: SiteCaps = { snapshot: { access: ['link'], roles: ['viewer'] }, live: { access: ['restricted', 'link'], roles: ['viewer'] } };
  assert.deepEqual(withAccountCaps(site, undefined, SITE), site);
  assert.deepEqual(withAccountCaps(site, null, SITE), site);
  assert.deepEqual(withAccountCaps(site, 'pro', SITE), site);
  assert.deepEqual(withAccountCaps(site, {}, SITE), site);
  // More for this account.
  const more = withAccountCaps(site, { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'] } }, SITE);
  assert.deepEqual(more.live?.roles, ['viewer', 'commenter', 'editor']);
  assert.deepEqual(more.snapshot, site.snapshot);
  // `null`, or nothing usable: not for this account.
  const less = withAccountCaps(site, { snapshot: null, live: { access: ['bogus'], roles: [] } }, SITE);
  assert.equal(less.snapshot, undefined);
  assert.equal(less.live, undefined);
  // An upgrade only on the site's own origin.
  const upgrade = withAccountCaps(site, { upgrade: { roles: ['editor'], url: `${SITE}/plans` } }, SITE);
  assert.deepEqual(upgrade.upgrade, { roles: ['editor'], url: `${SITE}/plans` });
  const phishing = withAccountCaps(site, { upgrade: { roles: ['editor'], url: 'https://evil.example/plans' } }, SITE);
  assert.equal(phishing.upgrade, undefined);
  // The input is not changed.
  assert.deepEqual(site.live?.roles, ['viewer']);
});

test('accountLiveApi: an account\'s own live address, by the discovery document\'s rule; a bad one is ignored, the caps still read', () => {
  const host = new URL(SITE).hostname;
  const caps = { access: ['restricted', 'link'], roles: ['viewer', 'commenter', 'editor'], people: ['email'] };
  const account = (live: Record<string, unknown> | null | undefined): Record<string, unknown> => ({ snapshot: { access: ['link'], roles: ['viewer'] }, live });
  // On a subdomain of the site's host, or its own origin.
  assert.deepEqual(accountLiveApi(account({ ...caps, protocol: 1, api: `https://app.${host}/api/open-artifacts.link.` }), SITE), { protocol: 1, api: `https://app.${host}/api/open-artifacts.link.` });
  assert.deepEqual(accountLiveApi(account({ ...caps, protocol: 2, api: `${SITE}/link` }), SITE), { protocol: 2, api: `${SITE}/link` });
  // On this computer while developing: another port of it.
  assert.deepEqual(accountLiveApi(account({ ...caps, protocol: 1, api: 'http://localhost:4901/x' }), 'http://localhost:4900'), { protocol: 1, api: 'http://localhost:4901/x' });
  // Hostile or broken: another origin, a look-alike host, the parent, plain http, credentials, a bad protocol, no caps.
  const bad: Array<Record<string, unknown> | null | undefined> = [
    { ...caps, protocol: 1, api: 'https://evil.example/link' },
    { ...caps, protocol: 1, api: `https://evil${host}/link` },
    { ...caps, protocol: 1, api: `https://${host}.evil.example/link` },
    { ...caps, protocol: 1, api: `http://app.${host}/link` },
    { ...caps, protocol: 1, api: `https://u:p@app.${host}/link` },
    // The site's host in the path or as credentials, a look-alike suffix, another port of the same host.
    { ...caps, protocol: 1, api: `https://evil.example.com/${host}` },
    { ...caps, protocol: 1, api: `https://${host}@evil.example.com/link` },
    { ...caps, protocol: 1, api: `https://app.${host}@evil.example.com/link` },
    { ...caps, protocol: 1, api: `https://app.${host}.evil.example.com/link` },
    { ...caps, protocol: 1, api: `https://evil-${host}/link` },
    { ...caps, protocol: 1, api: `https://${host}:8443/link` },
    { ...caps, protocol: 1, api: 'http://localhost:4901/link' },
    { ...caps, protocol: 1, api: 'javascript:alert(1)' },
    { ...caps, protocol: 0, api: `https://app.${host}/link` },
    { ...caps, protocol: 1.5, api: `https://app.${host}/link` },
    { ...caps, protocol: 'one', api: `https://app.${host}/link` },
    { ...caps, api: `https://app.${host}/link` },
    { ...caps },
    { protocol: 1, api: `https://app.${host}/link`, access: ['bogus'], roles: [] },
    null,
    undefined,
  ];
  for (const live of bad) {
    assert.equal(accountLiveApi(account(live), SITE), null, JSON.stringify(live));
  }
  for (const value of [null, undefined, 'live', 42, []]) assert.equal(accountLiveApi(value, SITE), null);
  // A site on this computer: another loopback name, or a name elsewhere, is not its own.
  for (const api of ['http://127.0.0.1:4901/x', 'http://evil.example:4901/x', 'https://evil.example/x']) {
    assert.equal(accountLiveApi(account({ ...caps, protocol: 1, api }), 'http://localhost:4900'), null, api);
  }
  // A site address that is not one a client talks to.
  assert.equal(accountLiveApi(account({ ...caps, protocol: 1, api: `https://app.${host}/x` }), 'http://share.example.com'), null);
  // The caps of an account whose address is refused still count, without the address.
  const hostile = withAccountCaps({ snapshot: { access: ['link'], roles: ['viewer'] } }, account({ ...caps, protocol: 1, api: 'https://evil.example/link' }), SITE);
  assert.deepEqual(hostile.live, caps);
  assert.equal((hostile.live as unknown as Record<string, unknown>).api, undefined);
  assert.equal((hostile.live as unknown as Record<string, unknown>).protocol, undefined);
});

test('the standing of a role, an access and a way of sharing', () => {
  const caps: SiteCaps = {
    snapshot: { access: ['link'], roles: ['viewer'] },
    live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter'] },
    upcoming: { access: ['public'] },
    upgrade: { roles: ['editor'], url: `${SITE}/plans` },
  };
  assert.equal(roleStanding(caps, 'live', 'commenter'), 'available');
  assert.equal(roleStanding(caps, 'snapshot', 'commenter'), 'other_sync');
  assert.equal(roleStanding(caps, 'live', 'editor'), 'upgrade');
  assert.equal(accessStanding(caps, 'snapshot', 'link'), 'available');
  assert.equal(accessStanding(caps, 'snapshot', 'restricted'), 'other_sync');
  assert.equal(accessStanding(caps, 'live', 'public'), 'upcoming');
  assert.equal(accessStanding({ snapshot: FALLBACK_SNAPSHOT_CAPS }, 'snapshot', 'public'), 'unavailable');
  assert.equal(syncStanding(caps, 'live'), 'available');
  assert.equal(syncStanding({ snapshot: FALLBACK_SNAPSHOT_CAPS }, 'live'), 'unavailable');
  assert.equal(syncStanding({ snapshot: FALLBACK_SNAPSHOT_CAPS, upcoming: { live: true } }, 'live'), 'upcoming');
  assert.deepEqual(syncModesOf({ snapshot: FALLBACK_SNAPSHOT_CAPS }), ['snapshot']);
  assert.deepEqual(syncModesOf({ live: FALLBACK_LIVE_CAPS, snapshot: FALLBACK_SNAPSHOT_CAPS }), ['live', 'snapshot']);
  assert.deepEqual(syncModesOf({}), []);
});

test('sharingOf: the older keys alone', () => {
  const r = sharingOf({
    share: { enabled: false, endpoint: 'https://share.example.com' },
    cloud: { default: 'work', publish: 'auto' },
    remotes: { work: { agentMayPublish: true }, local: { agentMayPublish: true }, 'bad name': {} } as never,
  });
  assert.equal(r.enabled, false);
  assert.equal(r.defaultSite, 'work');
  assert.equal(r.autoShare, 'auto');
  assert.deepEqual(r.sites[OFFICIAL_SITE], {});
  assert.deepEqual(r.sites.work, { agentMayPublish: true });
  // `share.endpoint` (not the official address) is a site of its own.
  assert.deepEqual(r.sites.share, { url: SITE });
  // Reserved and bad names are not sites.
  assert.equal(r.sites.local, undefined);
  assert.equal(r.sites['bad name'], undefined);
  // Without cloud.default, the share.endpoint site is the default.
  assert.equal(sharingOf({ share: { endpoint: SITE } }).defaultSite, 'share');
  // The official address is the official site, no site of its own.
  const official = sharingOf({ share: { endpoint: OFFICIAL_SITE_URL } });
  assert.deepEqual(Object.keys(official.sites), [OFFICIAL_SITE]);
  assert.equal(official.defaultSite, null);
  // Nothing at all.
  const none = sharingOf({});
  assert.equal(none.enabled, true);
  assert.equal(none.defaultSite, null);
  assert.equal(none.autoShare, 'manual');
});

test('sharingOf: the new keys alone', () => {
  const r = sharingOf({
    sharing: {
      enabled: false,
      defaultSite: 'team',
      autoShare: 'auto',
      sites: {
        team: { url: 'https://team.example.com/path', enabled: false, agentMayPublish: true, addedAt: '2026-12-01T00:00:00.000Z' },
        official: { url: 'https://evil.example', enabled: false },
        local: { url: 'https://x.example' },
        plain: { url: 'http://plain.example.com' },
        broken: 'yes' as never,
      },
    },
  });
  assert.equal(r.enabled, false);
  assert.equal(r.defaultSite, 'team');
  assert.equal(r.autoShare, 'auto');
  assert.deepEqual(r.sites.team, { url: 'https://team.example.com', enabled: false, agentMayPublish: true, addedAt: '2026-12-01T00:00:00.000Z' });
  // The official site's address is not a setting.
  assert.deepEqual(r.sites.official, { enabled: false });
  assert.equal(r.sites.local, undefined);
  assert.deepEqual(r.sites.plain, {});
  assert.equal(r.sites.broken, undefined);
});

test('sharingOf: mixed keys, the new ones win; an empty defaultSite is "none chosen"', () => {
  const r = sharingOf({
    share: { enabled: false, endpoint: SITE },
    cloud: { default: 'work', publish: 'auto' },
    remotes: { work: { agentMayPublish: true } } as never,
    sharing: { enabled: true, autoShare: 'manual', sites: { work: { agentMayPublish: false } } },
  });
  assert.equal(r.enabled, true);
  assert.equal(r.autoShare, 'manual');
  assert.equal(r.defaultSite, 'work');
  assert.equal(r.sites.work?.agentMayPublish, false);
  assert.equal(r.sites.share?.url, SITE);
  // Cleared: the older cloud.default and share.endpoint do not come back.
  assert.equal(sharingOf({ cloud: { default: 'work' }, share: { endpoint: SITE }, sharing: { defaultSite: '' } }).defaultSite, null);
  assert.equal(sharingOf({ cloud: { default: 'work' }, sharing: { defaultSite: 'official' } }).defaultSite, 'official');
});

test('siteNameFor: the host\'s first label, then numbered; never a reserved name', () => {
  assert.equal(siteNameFor('https://www.share.example.com', []), 'share');
  assert.equal(siteNameFor('https://share.example.com', ['share']), 'share-2');
  assert.equal(siteNameFor('https://share.example.com', ['Share', 'share-2']), 'share-3');
  assert.equal(siteNameFor('https://local.example.com', []), 'local-2');
  assert.equal(siteNameFor('https://official.example.com', []), 'official-2');
  assert.equal(siteNameFor('http://127.0.0.1:4800', []), '127');
  assert.equal(siteNameFor('not an address', []), 'site');
  assert.equal(siteNameFor('https://--weird--.example', []), 'weird--');
  assert.match(siteNameFor(`https://${'a'.repeat(60)}.example`, []), /^a{24}$/);
});

test('siteNameFor: the site\'s own name first, when it has letters or digits of its own', () => {
  assert.equal(siteNameFor('https://app.open-artifacts.ai', [], 'Open Artifacts'), 'open-artifacts');
  assert.equal(siteNameFor('https://app.open-artifacts.ai', ['open-artifacts'], 'Open Artifacts'), 'open-artifacts-2');
  assert.equal(siteNameFor('https://share.example.com', [], 'Acme Team · Shares!'), 'acme-team-shares');
  // No usable letters or digits, a single one, or none given: the host's first label.
  assert.equal(siteNameFor('https://share.example.com', [], '团队站点'), 'share');
  assert.equal(siteNameFor('https://share.example.com', [], 'X'), 'share');
  assert.equal(siteNameFor('https://share.example.com', [], null), 'share');
  // A reserved name is numbered, as from a host.
  assert.equal(siteNameFor('https://share.example.com', [], 'Official'), 'official-2');
  assert.match(siteNameFor('https://share.example.com', [], 'a'.repeat(60)), /^a{24}$/);
});

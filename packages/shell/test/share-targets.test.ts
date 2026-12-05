/**
 * The Share panel's site cards as data (`lib/share-targets.ts`): what each card draws from a site's caps and its
 * share, for every standing of an option, both ways of sharing, a site with both, sites turned off, shares left on
 * them, and where a live share's access is changed.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShareSiteView, SharesView, ShareTarget, ShareView, SiteCaps, SiteView } from '@openartifactsai/protocol';
import {
  accessChoices,
  blocksOf,
  cardSummary,
  cardSync,
  currentAccess,
  editableView,
  linkLines,
  lingeringLines,
  liveSync,
  manageMode,
  openCards,
  sharePlaces,
  sharesRouteMissing,
  standingReason,
  switchAsks,
  syncOptions,
} from '../src/lib/share-targets.ts';

const site = (id: string, patch: Partial<SiteView> = {}): SiteView => ({
  id,
  name: id === 'local' ? 'This network' : id === 'official' ? 'Open Artifacts' : id,
  url: id === 'local' ? null : `https://${id}.example`,
  builtin: id === 'local' || id === 'official',
  isDefault: false,
  enabled: true,
  account: null,
  state: 'signed_out',
  caps: {},
  signedIn: [],
  shared: 0,
  ...patch,
} as SiteView);

const snapshotCaps: SiteCaps = { snapshot: { access: ['link'], roles: ['viewer'], copy: true } };
const liveCaps: SiteCaps = { live: { access: ['restricted', 'link', 'public'], roles: ['editor', 'commenter', 'viewer'] } };
const bothCaps: SiteCaps = { ...snapshotCaps, ...liveCaps };

const card = (s: SiteView, patch: Partial<ShareSiteView> = {}): ShareSiteView => ({ site: s, target: null, offers: [], ...patch });

const snapshotTarget = (siteId: string, patch: Partial<ShareTarget> = {}): ShareTarget => ({
  site: siteId,
  sync: 'snapshot',
  url: `https://${siteId}.example/s/abc`,
  access: 'link',
  role: 'viewer',
  updated_at: '2026-12-01T00:00:00Z',
  auto: false,
  allow_copy: true,
  state: 'on',
  ...patch,
});

const liveTarget = (siteId: string, patch: Partial<ShareTarget> = {}): ShareTarget => ({
  site: siteId,
  sync: 'live',
  url: `https://${siteId}.example/a/board`,
  access: 'restricted',
  state: 'on',
  ...patch,
});

const network = (patch: Partial<ShareView> = {}): ShareView => ({
  id: 'board',
  lan: false,
  links: {
    editor: { on: false, url: 'http://10.0.0.2:4800/s/e' },
    commenter: { on: false, url: 'http://10.0.0.2:4800/s/c' },
    viewer: { on: true, url: 'http://10.0.0.2:4800/s/v' },
  },
  guests: [],
  ...patch,
} as ShareView);

describe('the way a card shares', () => {
  it('this network is always live; a share keeps its way; before one, the pick, else the first offered', () => {
    assert.equal(cardSync(card(site('local'), { offers: ['live'] })), 'live');
    const both = site('team', { caps: bothCaps });
    assert.equal(cardSync(card(both, { target: snapshotTarget('team'), offers: ['snapshot', 'live'] }), 'live'), 'snapshot');
    assert.equal(cardSync(card(both, { offers: ['live', 'snapshot'] })), 'live');
    assert.equal(cardSync(card(both, { offers: ['live', 'snapshot'] }), 'snapshot'), 'snapshot');
    // Offers nothing now (signed out): the first the site has at all.
    assert.equal(cardSync(card(site('official', { caps: snapshotCaps }))), 'snapshot');
    assert.equal(cardSync(card(site('empty'))), null);
  });

  it('a site with both ways gets the choice, snapshot first; one with one way does not', () => {
    const options = syncOptions(card(site('team', { caps: bothCaps })));
    assert.deepEqual(options?.map((o) => [o.sync, o.usable]), [['snapshot', true], ['live', true]]);
    assert.equal(syncOptions(card(site('official', { caps: snapshotCaps }))), null);
    assert.equal(syncOptions(card(site('local'))), null);
  });

  it('a way that is coming or paid shows in the choice, greyed with why', () => {
    const soon = syncOptions(card(site('official', { caps: { ...snapshotCaps, upcoming: { live: true } } })));
    assert.deepEqual(soon?.map((o) => [o.sync, o.standing, o.reason]), [['snapshot', 'available', null], ['live', 'upcoming', 'shareSoon']]);
    const paid = syncOptions(card(site('official', { caps: { ...snapshotCaps, upgrade: { live: true, url: 'https://official.example/plans' } } })));
    assert.deepEqual(paid?.map((o) => [o.sync, o.standing, o.upgradeUrl]), [['snapshot', 'available', null], ['live', 'upgrade', 'https://official.example/plans']]);
  });

  it('switching a snapshot to live asks first; the other way and a first share do not', () => {
    assert.equal(switchAsks('snapshot', 'live'), true);
    assert.equal(switchAsks('live', 'snapshot'), false);
    assert.equal(switchAsks(null, 'live'), false);
  });
});

describe('why an option is greyed', () => {
  it('names each standing', () => {
    assert.equal(standingReason('available', 'snapshot'), null);
    assert.equal(standingReason('upcoming', 'snapshot'), 'shareSoon');
    assert.equal(standingReason('upgrade', 'snapshot'), 'sharePaid');
    assert.equal(standingReason('other_sync', 'snapshot'), 'shareNeedsLive');
    assert.equal(standingReason('other_sync', 'live'), 'shareNeedsSnapshot');
    assert.equal(standingReason('unavailable', 'live'), 'shareNotOffered');
  });
});

describe('general access', () => {
  it('offers exactly the levels the site has for the way it shares, in a fixed order', () => {
    const both = card(site('team', { caps: bothCaps }));
    assert.deepEqual(accessChoices(both, 'snapshot'), ['link']);
    assert.deepEqual(accessChoices(both, 'live'), ['restricted', 'link', 'public']);
    assert.deepEqual(accessChoices(both, null), []);
  });

  it('this network: open to it or this computer only; a site: its share’s, or the site’s state where managed here', () => {
    assert.equal(currentAccess(card(site('local'), { local: network({ lan: true }) })), 'link');
    assert.equal(currentAccess(card(site('local'), { local: network() })), 'restricted');
    assert.equal(currentAccess(card(site('team', { caps: liveCaps }), { target: liveTarget('team') })), 'restricted');
    const sharing = network({ cloud: { access: 'public' } as ShareView['cloud'] });
    assert.equal(currentAccess(card(site('team', { caps: liveCaps }), { target: liveTarget('team'), manage: 'here', sharing })), 'public');
    assert.equal(currentAccess(card(site('official', { caps: snapshotCaps }))), 'link');
  });
});

describe('links', () => {
  it('a snapshot has its one link; the roles it does not give are greyed as not offered', () => {
    const c = card(site('official', { caps: snapshotCaps, signedIn: ['snapshot'], state: 'ready' }), { target: snapshotTarget('official') });
    const lines = linkLines(c, 'snapshot');
    assert.deepEqual(lines.map((l) => [l.role, l.standing, l.on, l.copy]), [
      ['editor', 'unavailable', false, false],
      ['commenter', 'unavailable', false, false],
      ['viewer', 'available', true, true],
    ]);
    assert.equal(lines[2]!.url, 'https://official.example/s/abc');
    assert.equal(lines[0]!.reason, 'shareNotOffered');
    assert.equal(lines.some((l) => l.toggle), false);
  });

  it('roles coming soon and paid ones say so, the paid one with its upgrade page', () => {
    const caps: SiteCaps = { ...snapshotCaps, upcoming: { roles: ['commenter'] }, upgrade: { roles: ['editor'], url: 'https://official.example/plans' } };
    const lines = linkLines(card(site('official', { caps })), 'snapshot');
    assert.deepEqual(lines.map((l) => [l.role, l.reason, l.upgradeUrl]), [
      ['editor', 'sharePaid', 'https://official.example/plans'],
      ['commenter', 'shareSoon', null],
      ['viewer', null, null],
    ]);
    // Not shared yet: the usable one's link comes with the share.
    assert.equal(lines[2]!.later, true);
  });

  it('a role only the other way gives says to switch', () => {
    const caps: SiteCaps = { snapshot: { access: ['link'], roles: ['viewer'] }, live: { access: ['link'], roles: ['editor', 'commenter', 'viewer'] } };
    const lines = linkLines(card(site('team', { caps }), { target: snapshotTarget('team') }), 'snapshot');
    assert.deepEqual(lines.map((l) => l.reason), ['shareNeedsLive', 'shareNeedsLive', null]);
  });

  it('this network: every role can be copied, turned on or off and reset', () => {
    const lines = linkLines(card(site('local'), { local: network({ lan: true }) }), 'live');
    assert.deepEqual(lines.map((l) => [l.role, l.on, l.copy, l.toggle, l.reset]), [
      ['editor', false, false, true, true],
      ['commenter', false, false, true, true],
      ['viewer', true, true, true, true],
    ]);
  });

  it('a live share managed on the site: its links as the daemon said them, to copy', () => {
    const target = liveTarget('team', { access: 'link', links: { commenter: { on: true, url: 'https://team.example/s/c' } } });
    const lines = linkLines(card(site('team', { caps: liveCaps }), { target, manage: 'site' }), 'live');
    assert.deepEqual(lines.map((l) => [l.role, l.on, l.copy, l.toggle, l.later]), [
      ['editor', false, false, false, true],
      ['commenter', true, true, false, false],
      ['viewer', false, false, false, true],
    ]);
  });

  it('a live share managed here: the site’s own links, with every change', () => {
    const sharing = network({ cloud: { access: 'link' } as ShareView['cloud'] });
    const lines = linkLines(card(site('team', { caps: liveCaps }), { target: liveTarget('team'), manage: 'here', sharing }), 'live');
    assert.deepEqual(lines.map((l) => [l.role, l.toggle, l.copy]), [['editor', true, false], ['commenter', true, false], ['viewer', true, true]]);
  });
});

describe('live shares: where access is changed', () => {
  const live = site('team', { caps: liveCaps, signedIn: ['live'], state: 'ready' });
  it('here (with the site’s state), reconnect, or on the site; nothing for the rest', () => {
    const sharing = network({ cloud: { access: 'link' } as ShareView['cloud'] });
    assert.equal(manageMode(card(live, { target: liveTarget('team'), manage: 'here', sharing })), 'here');
    // `here` without the state to draw: on the site.
    assert.equal(manageMode(card(live, { target: liveTarget('team'), manage: 'here' })), 'site');
    assert.equal(manageMode(card(live, { target: liveTarget('team'), manage: 'reconnect' })), 'reconnect');
    assert.equal(manageMode(card(live, { target: liveTarget('team'), manage: 'site' })), 'site');
    // An older daemon says nothing: on the site.
    assert.equal(manageMode(card(live, { target: liveTarget('team') })), 'site');
    assert.equal(manageMode(card(live)), null);
    assert.equal(manageMode(card(site('official', { caps: snapshotCaps }), { target: snapshotTarget('official') })), null);
    assert.equal(manageMode(card(site('local'), { target: liveTarget('local'), local: network({ lan: true }) })), null);
  });

  it('blocks: editable here; read-only with a reconnect line; Manage on the site otherwise', () => {
    const sharing = network({ cloud: { access: 'link' } as ShareView['cloud'] });
    const here = blocksOf(card(live, { target: liveTarget('team'), manage: 'here', sharing }));
    assert.deepEqual([here.people, here.access, here.editable, here.reconnect, here.manageOnSite, here.content], [true, true, true, false, false, 'live']);
    assert.ok(editableView(card(live, { target: liveTarget('team'), manage: 'here', sharing })));
    const reconnect = blocksOf(card(live, { target: liveTarget('team'), manage: 'reconnect' }));
    assert.deepEqual([reconnect.people, reconnect.access, reconnect.editable, reconnect.reconnect, reconnect.manageOnSite], [false, true, false, true, false]);
    const onSite = blocksOf(card(live, { target: liveTarget('team'), manage: 'site' }));
    assert.deepEqual([onSite.people, onSite.access, onSite.editable, onSite.reconnect, onSite.manageOnSite], [false, false, false, false, true]);
  });
});

describe('the blocks of a card', () => {
  it('signed out: sign in first; signed in: Share…; shared: its content and Stop', () => {
    const out = blocksOf(card(site('official', { caps: snapshotCaps }), { offers: [], refusal: { code: 'unauthorized', message: 'Sign in first.' } }));
    assert.deepEqual([out.sync, out.signIn, out.start, out.refusal], ['snapshot', true, false, null]);
    const ready = site('official', { caps: snapshotCaps, signedIn: ['snapshot'], state: 'ready' });
    const unshared = blocksOf(card(ready, { offers: ['snapshot'] }));
    assert.deepEqual([unshared.signIn, unshared.start, unshared.access, unshared.links, unshared.content, unshared.stop], [false, true, true, true, null, false]);
    const shared = blocksOf(card(ready, { offers: ['snapshot'], target: snapshotTarget('official') }));
    assert.deepEqual([shared.start, shared.access, shared.links, shared.content, shared.stop], [false, true, true, 'snapshot', true]);
  });

  it('a site that refuses says why (and draws no access)', () => {
    const ready = site('official', { caps: snapshotCaps, signedIn: ['snapshot'], state: 'ready' });
    const b = blocksOf(card(ready, { refusal: { code: 'conflict', message: 'Its snapshot is on team already.' } }));
    assert.equal(b.refusal?.code, 'conflict');
    assert.equal(b.start, false);
    assert.equal(b.access, false);
  });

  it('the dual-mode site draws the picked way before it is shared', () => {
    const both = site('team', { caps: bothCaps, signedIn: ['snapshot', 'live'], state: 'ready' });
    assert.equal(blocksOf(card(both, { offers: ['live', 'snapshot'] }), 'snapshot').sync, 'snapshot');
    assert.equal(blocksOf(card(both, { offers: ['live', 'snapshot'] }), 'live').sync, 'live');
    // Signed in for one way only: the other asks to sign in.
    const half = site('team', { caps: bothCaps, signedIn: ['snapshot'], state: 'ready' });
    assert.equal(blocksOf(card(half, { offers: ['snapshot'] }), 'live').signIn, true);
    assert.equal(blocksOf(card(half, { offers: ['snapshot'] }), 'snapshot').signIn, false);
  });

  it('this network: its blocks while the type can share there, Stop while it is open to the network', () => {
    const open = blocksOf(card(site('local'), { local: network({ lan: true }), target: liveTarget('local'), offers: ['live'] }));
    assert.deepEqual([open.people, open.access, open.links, open.editable, open.stop, open.signIn], [true, true, true, true, true, false]);
    const closed = blocksOf(card(site('local'), { local: network(), offers: ['live'] }));
    assert.equal(closed.stop, false);
    const cannot = blocksOf(card(site('local'), { refusal: { code: 'unsupported', message: 'No page to share.' } }));
    assert.deepEqual([cannot.people, cannot.access, cannot.refusal?.code], [false, false, 'unsupported']);
  });
});

describe('a collapsed card’s line', () => {
  it('says each state', () => {
    assert.equal(cardSummary(card(site('local'), { local: network() })).key, 'onlyThisComputer');
    assert.deepEqual(cardSummary(card(site('local'), { local: network({ lan: true }) })), { key: 'shareCardLinksOne', vars: { count: 1 } });
    const joined = network({ lan: true, guests: [{ id: 'g', name: 'Gus' }] as ShareView['guests'] });
    assert.equal(cardSummary(card(site('local'), { local: joined })).key, 'shareCardJoinedOne');
    assert.equal(cardSummary(card(site('local'), { refusal: { code: 'unsupported', message: '' } })).key, 'shareCardCannot');
    assert.equal(cardSummary(card(site('official'), { target: snapshotTarget('official') })).key, 'shareCardSnapshot');
    assert.equal(cardSummary(card(site('official'), { target: snapshotTarget('official', { state: 'working' }) })).key, 'shareCardWorking');
    assert.equal(cardSummary(card(site('official'), { target: snapshotTarget('official', { state: 'failed' }) })).key, 'shareCardFailed');
    assert.equal(cardSummary(card(site('team'), { target: liveTarget('team') })).key, 'shareCardLive');
    assert.equal(cardSummary(card(site('team', { state: 'offline' }))).key, 'shareCardOffline');
    assert.equal(cardSummary(card(site('team', { state: 'unsupported' }))).key, 'shareCardUnsupported');
    assert.equal(cardSummary(card(site('team', { state: 'signed_out' }))).key, 'shareCardSignedOut');
    assert.equal(cardSummary(card(site('team', { state: 'ready' }))).key, 'shareCardNotShared');
  });
});

describe('which cards are open', () => {
  const sites = (...cards: ShareSiteView[]): Pick<SharesView, 'sites'> => ({ sites: cards });
  it('first: the shared ones; none shared: the default site’s and this network’s', () => {
    const view = sites(card(site('local'), { local: network() }), card(site('official', { isDefault: true })), card(site('team')));
    assert.deepEqual(openCards(null, view), { local: true, official: true });
    const shared = sites(card(site('local'), { local: network() }), card(site('official', { isDefault: true })), card(site('team'), { target: liveTarget('team') }));
    assert.deepEqual(openCards(null, shared), { team: true });
  });

  it('later: a card that becomes shared opens; nothing closes by itself', () => {
    const before = { official: true, local: false };
    const after = openCards(before, sites(card(site('local'), { local: network({ lan: true }), target: liveTarget('local') }), card(site('official')), card(site('team'), { target: liveTarget('team') })));
    // The person closed this network's card: it stays closed. The new share opens.
    assert.deepEqual(after, { official: true, local: false, team: true });
  });
});

describe('sites turned off', () => {
  it('a share on one is a line under the cards; the site has no card', () => {
    const view: Pick<SharesView, 'lingering'> = {
      lingering: [card(site('official', { enabled: false }), { target: snapshotTarget('official') }), card(site('gone', { enabled: false }))],
    };
    assert.deepEqual(lingeringLines(view), [{ site: 'official', name: 'Open Artifacts', url: 'https://official.example/s/abc', sync: 'snapshot' }]);
  });

  it('the Share button counts the cards shared and the lingering ones, in order', () => {
    const view = {
      sites: [card(site('local'), { target: liveTarget('local') }), card(site('team'), { target: liveTarget('team') }), card(site('other'))],
      lingering: [card(site('official', { enabled: false }), { target: snapshotTarget('official') })],
    };
    assert.deepEqual(sharePlaces({ view }).map((p) => [p.site, p.name, p.url]), [
      ['local', '', null],
      ['team', 'team', 'https://team.example/a/board'],
      ['official', 'Open Artifacts', 'https://official.example/s/abc'],
    ]);
    // Before the panel reads them: the library's summaries, else the older marks.
    assert.deepEqual(sharePlaces({ summaries: [{ site: 'local', sync: 'live', url: null, access: 'link', state: 'on' }] }).map((p) => p.site), ['local']);
    assert.deepEqual(sharePlaces({ network: true, webShareUrl: 'https://open-artifacts.ai/s/x' }).map((p) => p.site), ['local', 'official']);
  });
});

describe('a live share’s sync', () => {
  const detail = { view_url: 'https://team.example/a/board', syncedAt: '2026-12-01T00:00:00Z', lastSyncAt: '2026-12-02T00:00:00Z', pending: [], lastError: null, code: null, dataPublish: null };
  const ready = site('team', { caps: liveCaps, signedIn: ['live'], state: 'ready' });
  it('up to date, waiting, failed, offline, signed out', () => {
    assert.deepEqual(liveSync(ready, detail), { kind: 'in_sync', at: '2026-12-02T00:00:00Z' });
    assert.deepEqual(liveSync(ready, { ...detail, pending: ['a.json'] }), { kind: 'waiting', count: 1 });
    assert.deepEqual(liveSync(ready, { ...detail, lastError: 'boom', code: 'error' }), { kind: 'failed', error: 'boom', count: 0 });
    assert.equal(liveSync(ready, { ...detail, lastError: 'gone', code: 'unreachable' }).kind, 'offline');
    assert.equal(liveSync({ ...ready, state: 'offline' }, detail).kind, 'offline');
    assert.equal(liveSync({ ...ready, signedIn: [] }, detail).kind, 'signed_out');
  });
});

describe('an older daemon', () => {
  it('a 404 for the route itself, not for an unknown artifact', () => {
    assert.equal(sharesRouteMissing({ code: 'not_found', status: 404, message: 'No /api/open-artifacts.shares.' }), true);
    assert.equal(sharesRouteMissing({ code: 'not_found', status: 404, message: 'No artifact board.' }), false);
    assert.equal(sharesRouteMissing({ code: 'error', status: 500, message: 'No /api/open-artifacts.shares.' }), false);
  });
});

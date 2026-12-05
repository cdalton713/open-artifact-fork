/**
 * The Collections tab's logic, with no DOM: grouping by section, the moves as the daemon's request bodies, sections,
 * the library's marks, the sharing cards and their state, share places, the words, and the page's place in the hash.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CollectionItemView, CollectionShareFacts, CollectionShareView, CollectionView, SiteView } from '@openartifactsai/protocol';
import {
  accessKey,
  addedNote,
  behindText,
  choiceLabel,
  failureLines,
  linkRoleChange,
  linkRoleOf,
  liveAccessChoices,
  liveRoleChoices,
  parseEmails,
  canStep,
  cleanSection,
  collectionSiteCards,
  collectionsByArtifact,
  countText,
  coverOf,
  groupBySection,
  itemsBody,
  leftOutReason,
  moveItem,
  moveSection,
  moveStep,
  placeOf,
  placesOf,
  removeSection,
  renameSection,
  sectionProblem,
  setHidden,
  shareCardState,
  sizeText,
  toSection,
  uploadBytes,
} from '../src/collections/logic.ts';
import { COLLECTIONS_EN, COLLECTIONS_ZH } from '../src/collections/words.ts';
import { fallbackTranslate as t } from '../src/i18n.ts';
import { hashOfPlace, placeOfHash, syncPageHash, type PageAddress, type PagePlace, type PagePlaceStore } from '../src/library/index.ts';
import type { PageApi } from '../src/api.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const item = (artifact: string, more: Partial<CollectionItemView> = {}): CollectionItemView => ({
  artifact,
  added_at: '2026-12-01T00:00:00.000Z',
  summary: { id: artifact, title: artifact.toUpperCase(), type: 'docs', updatedAt: '2026-12-01T00:00:00.000Z', shares: [] },
  ...more,
});

const collection = (more: Partial<CollectionView> = {}): CollectionView =>
  ({
    id: 'c1',
    title: 'Talks',
    items: [],
    suggested: [],
    shares: {},
    follow: 'suggest',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...more,
  }) as CollectionView;

const ids = (list: readonly { artifact: string }[]) => list.map((i) => i.artifact);

describe('collections: grouping and moving', () => {
  const sections = ['Intro', 'Deep'];
  const items = [item('a'), item('b', { section: 'Deep' }), item('c'), item('d', { section: 'Intro' }), item('e', { section: 'Gone' })];

  it('groups no section first, then each section in order (empty ones too); an unknown section counts as none', () => {
    const groups = groupBySection(items, sections);
    assert.deepEqual(
      groups.map((g) => [g.section, ids(g.items)]),
      [
        [null, ['a', 'c', 'e']],
        ['Intro', ['d']],
        ['Deep', ['b']],
      ],
    );
    assert.deepEqual(
      groupBySection([item('x')], ['Empty']).map((g) => g.section),
      [null, 'Empty'],
    );
  });

  it('sends the whole list in shown order, with only artifact, section and hidden', () => {
    assert.deepEqual(itemsBody(setHidden(items, 'c', true), sections), [
      { artifact: 'a' },
      { artifact: 'c', hidden: true },
      { artifact: 'e' },
      { artifact: 'd', section: 'Intro' },
      { artifact: 'b', section: 'Deep' },
    ]);
    assert.deepEqual(itemsBody(setHidden(setHidden(items, 'c', true), 'c', false), sections)[1], { artifact: 'c' });
  });

  it('moves within a group and across groups (drag and drop)', () => {
    assert.deepEqual(ids(moveItem(items, sections, 'e', null, 0)), ['e', 'a', 'c', 'd', 'b']);
    const across = moveItem(items, sections, 'a', 'Deep', 0);
    assert.deepEqual(itemsBody(across, sections), [{ artifact: 'c' }, { artifact: 'e' }, { artifact: 'd', section: 'Intro' }, { artifact: 'a', section: 'Deep' }, { artifact: 'b', section: 'Deep' }]);
    assert.deepEqual(ids(moveItem(items, sections, 'b', null, 99)), ['a', 'c', 'e', 'b', 'd']);
    assert.deepEqual(ids(moveItem(items, sections, 'zz', null, 0)), ['a', 'c', 'e', 'd', 'b'], 'unknown artifact: as it was');
    assert.deepEqual(ids(moveItem(items, sections, 'a', 'Nope', 0)), ['a', 'c', 'e', 'd', 'b'], 'unknown section: as it was');
    assert.deepEqual(placeOf(items, sections, 'b'), { section: 'Deep', index: 0 });
    assert.equal(placeOf(items, sections, 'zz'), null);
  });

  it('moves one place up and down with the keyboard, across section edges and into empty sections', () => {
    const list = [item('a'), item('b'), item('c', { section: 'Deep' })];
    const three = ['Intro', 'Deep'];
    assert.deepEqual(itemsBody(moveStep(list, three, 'b', 1)!, three), [{ artifact: 'a' }, { artifact: 'b', section: 'Intro' }, { artifact: 'c', section: 'Deep' }]);
    assert.deepEqual(itemsBody(moveStep(list, three, 'c', -1)!, three), [{ artifact: 'a' }, { artifact: 'b' }, { artifact: 'c', section: 'Intro' }]);
    assert.deepEqual(ids(moveStep(list, three, 'b', -1)!), ['b', 'a', 'c']);
    assert.equal(moveStep(list, three, 'a', -1), null);
    assert.equal(moveStep(list, three, 'c', 1), null);
    assert.deepEqual(canStep(list, three, 'a'), { up: false, down: true });
    assert.deepEqual(canStep(list, three, 'c'), { up: true, down: false });
    assert.deepEqual(canStep([item('only')], [], 'only'), { up: false, down: false });
  });

  it('moves to the end of a section, or out of every section', () => {
    assert.deepEqual(itemsBody(toSection(items, sections, 'a', 'Intro'), sections).slice(2, 4), [
      { artifact: 'd', section: 'Intro' },
      { artifact: 'a', section: 'Intro' },
    ]);
    assert.deepEqual(itemsBody(toSection(items, sections, 'b', null), sections)[3], { artifact: 'b' });
  });
});

describe('collections: sections', () => {
  it('cleans names and says why one cannot be used', () => {
    assert.equal(cleanSection('  Part\none  '), 'Part one');
    assert.equal(cleanSection('x'.repeat(300)).length, 200);
    assert.equal(sectionProblem('   ', ['A']), 'empty');
    assert.equal(sectionProblem(' A ', ['A']), 'taken');
    assert.equal(sectionProblem('A', ['A'], 'A'), null, 'its own name while renaming');
    assert.equal(sectionProblem('B', ['A']), null);
  });

  it('moves a section, renames it (sections, then the list) and removes it (its items go to no section, in order)', () => {
    assert.deepEqual(moveSection(['A', 'B', 'C'], 'C', -1), ['A', 'C', 'B']);
    assert.equal(moveSection(['A', 'B'], 'A', -1), null);
    assert.equal(moveSection(['A', 'B'], 'B', 1), null);
    assert.equal(moveSection(['A'], 'Z', 1), null);
    const items = [item('a', { section: 'A' }), item('b'), item('c', { section: 'A' })];
    const renamed = renameSection(items, ['A', 'B'], 'A', ' First ');
    assert.deepEqual(renamed.sections, ['First', 'B']);
    assert.deepEqual(itemsBody(renamed.items, renamed.sections), [{ artifact: 'b' }, { artifact: 'a', section: 'First' }, { artifact: 'c', section: 'First' }]);
    const removed = removeSection(items, ['A', 'B'], 'A');
    assert.deepEqual(removed.sections, ['B']);
    assert.deepEqual(itemsBody(removed.items, removed.sections), [{ artifact: 'a' }, { artifact: 'b' }, { artifact: 'c' }]);
  });
});

describe('collections: the library and the grid', () => {
  it('maps each artifact to the collections it is in', () => {
    const map = collectionsByArtifact([collection({ id: 'c1', title: 'One', items: [item('a'), item('b')] }), collection({ id: 'c2', title: 'Two', items: [item('a')] })]);
    assert.deepEqual(map.get('a'), [
      { id: 'c1', title: 'One' },
      { id: 'c2', title: 'Two' },
    ]);
    assert.deepEqual(map.get('b'), [{ id: 'c1', title: 'One' }]);
    assert.equal(map.get('z'), undefined);
  });

  it('takes the cover, else the first artifact shown that is there', () => {
    const items = [item('gone', { summary: null }), item('b', { section: 'S' }), item('c')];
    assert.equal(coverOf({ items, sections: ['S'], cover: 'b' }), 'b');
    assert.equal(coverOf({ items, sections: ['S'], cover: 'gone' }), 'c', 'a cover that is gone does not count');
    assert.equal(coverOf({ items, sections: ['S'] }), 'c');
    assert.equal(coverOf({ items: [], sections: [] }), null);
    assert.equal(coverOf({ items: [item('h', { hidden: true }), item('v')], sections: [] }), 'v', 'not a hidden one');
    assert.equal(coverOf({ items: [item('h', { hidden: true })], sections: [] }), 'h', 'a hidden one when all are');
  });

  it('counts and notes in words', () => {
    assert.equal(countText(t, 1), '1 artifact');
    assert.equal(countText(t, 3), '3 artifacts');
    assert.equal(addedNote(t, [], (s) => s), '');
    assert.match(addedNote(t, ['official', 'b'], (s) => s.toUpperCase()), /OFFICIAL, B/);
  });
});

describe('collections: sharing', () => {
  const site = (id: string, more: Record<string, unknown> = {}): SiteView =>
    ({ id, name: id, enabled: true, state: 'ready', caps: { snapshot: { collections: true } }, ...more }) as unknown as SiteView;

  it('has a card for each site turned on that offers collections, and for any it is shared on or ended on; never this network', () => {
    const sites = [
      site('local'),
      site('official'),
      site('off', { enabled: false }),
      site('old', { caps: {} }),
      site('liveonly', { caps: { live: { collections: true } } }),
      site('broken', { state: 'unsupported' }),
      site('ended', { caps: {} }),
    ];
    const cards = collectionSiteCards({ sites }, { shares: { old: {} as never }, ended: { ended: {} as never } });
    assert.deepEqual(
      cards.map((c) => [c.site.id, c.ask]),
      [
        ['official', false],
        ['old', false],
        ['liveonly', true],
        ['ended', false],
      ],
    );
  });

  const share = { id: 's1', url: 'https://x/c/s1', endpoint: 'https://x', auto: false, allow_copy: false, updated_at: '2026-12-02T00:00:00.000Z', members: {} };
  const answer = (more: Partial<CollectionView>, progress: CollectionShareView['progress'] = {}): CollectionShareView => ({ collection: collection(more), progress }) as CollectionShareView;

  it('says how a card stands: off, ended, working, on with counts, left out, waiting and behind', () => {
    assert.deepEqual(shareCardState(answer({}), 'official'), { kind: 'off' });
    const ended = { status: 'removed', url: 'u', at: '2026-12-03T00:00:00.000Z' };
    assert.equal(shareCardState(answer({ ended: { official: ended } as never }), 'official').kind, 'ended');
    const working = shareCardState(answer({}, { official: { phase: 'uploading', artifacts_done: 1, artifacts_total: 3 } as never }), 'official');
    assert.equal(working.kind, 'working');

    const items = [
      item('a', { shared: { official: { state: 'on' } } }),
      item('b', { hidden: true, shared: { official: { state: 'left_out', reason: { code: 'hidden', message: 'Hidden.' } } } }),
      item('c', { shared: { official: { state: 'waiting' } } }),
    ];
    const on = shareCardState(answer({ items, shares: { official: share } as never, updatedAt: '2026-12-01T00:00:00.000Z' }), 'official');
    assert.equal(on.kind, 'on');
    if (on.kind !== 'on') return;
    assert.equal(on.on, 1);
    assert.equal(on.total, 3);
    assert.equal(on.waiting, 1);
    assert.deepEqual(on.leftOut, [{ artifact: 'b', title: 'B', code: 'hidden', message: 'Hidden.' }]);
    assert.equal(on.behind, true, 'one waits');
    assert.equal(on.failed, null);

    const current = shareCardState(answer({ items: [items[0]!], shares: { official: share } as never, updatedAt: '2026-12-01T00:00:00.000Z' }), 'official');
    assert.equal(current.kind === 'on' && current.behind, false);
    const listChanged = shareCardState(answer({ items: [items[0]!], shares: { official: share } as never, updatedAt: '2026-12-04T00:00:00.000Z' }), 'official');
    assert.equal(listChanged.kind === 'on' && listChanged.behind, true, 'the list changed after the last send');
    const memberChanged = shareCardState(answer({ items: [item('a', { shared: { official: { state: 'on', behind: true } } })], shares: { official: share } as never }), 'official');
    assert.equal(memberChanged.kind === 'on' && memberChanged.behind, true);
    const failed = shareCardState(answer({ items: [items[0]!], shares: { official: share } as never }, { official: { phase: 'failed', error: 'no' } as never }), 'official');
    assert.equal(failed.kind === 'on' && failed.failed?.error, 'no');
  });

  it("takes the daemon's behind and what is behind over the page's guess", () => {
    const items = [item('a', { shared: { official: { state: 'on' } } })];
    const said = shareCardState(answer({ items, shares: { official: { ...share, behind: true, behindBy: { list: true, members: ['a', 'b'] } } } as never, updatedAt: '2026-12-01T00:00:00.000Z' }), 'official');
    assert.equal(said.kind === 'on' && said.behind, true);
    assert.deepEqual(said.kind === 'on' && said.behindBy, { list: true, members: 2 });
    assert.equal(behindText(t, said.kind === 'on' ? said.behindBy : null), 'Not on the site yet: the list and 2 artifacts.');
    // The daemon says it is not behind: the timestamps are not looked at.
    const not = shareCardState(answer({ items, shares: { official: { ...share, behind: false } } as never, updatedAt: '2026-12-09T00:00:00.000Z' }), 'official');
    assert.equal(not.kind === 'on' && not.behind, false);
    assert.equal(not.kind === 'on' && not.behindBy, null);
    assert.equal(behindText(t, null), '');
    assert.equal(behindText(t, { list: false, members: 1 }), 'Not on the site yet: one artifact.');
  });

  it("a live collection's sharing: the choices with their standing, the link's role, emails, failures", () => {
    const live = { caps: { live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter'], people: ['email'], guests: false }, upgrade: { access: ['public'], roles: ['editor'], url: 'https://x/upgrade' } } } as unknown as SiteView;
    assert.deepEqual(liveAccessChoices(live), [
      { value: 'restricted', standing: 'available' },
      { value: 'link', standing: 'available' },
      { value: 'public', standing: 'upgrade' },
    ]);
    assert.deepEqual(liveRoleChoices(live).map((c) => [c.value, c.standing]), [
      ['viewer', 'available'],
      ['commenter', 'available'],
      ['editor', 'upgrade'],
    ]);
    assert.equal(t(accessKey('link', live)), 'Anyone signed in with the link');
    assert.equal(t(accessKey('link', { caps: { live: { access: ['link'], roles: ['viewer'] } } } as unknown as SiteView)), 'Anyone with the link');
    assert.equal(choiceLabel(t, 'Public', 'upgrade'), 'Public · Paid feature · Upgrade');
    assert.equal(choiceLabel(t, 'Public', 'upcoming'), 'Public · Coming soon');
    assert.equal(linkRoleOf({ links: { viewer: { on: true }, commenter: { on: true } } }), 'commenter');
    assert.equal(linkRoleOf(null), 'viewer');
    assert.deepEqual(linkRoleChange(live, 'commenter'), { links: { commenter: true, viewer: false } });
    assert.deepEqual(parseEmails('Ann@Example.com, bob@example.org; @example.com ann@example.com'), { emails: ['ann@example.com', 'bob@example.org'], invalid: ['@example.com'] });
    const titleOf = (id: string) => id.toUpperCase();
    assert.deepEqual(failureLines(t, { failures: [{ artifact: 'a', code: 'too_large', message: 'Too big.' }, { artifact: 'b', title: 'Bee', message: 'Odd.' }], error: 'Too big.', code: 'too_large' }, titleOf), [
      { artifact: 'a', text: `A — ${t('col.reason.tooLarge')}` },
      { artifact: 'b', text: 'Bee — Odd.' },
    ]);
    assert.deepEqual(failureLines(t, { error: 'The list did not go.', code: null }, titleOf), [{ artifact: '', text: 'The list did not go.' }]);
    assert.deepEqual(failureLines(t, null, titleOf), []);
  });

  it('the note under an added artifact: in a moment where the share updates by itself', () => {
    assert.equal(addedNote(t, ['a'], (s) => s.toUpperCase(), () => true), 'What you add is shared on A in a moment.');
    assert.equal(addedNote(t, ['a', 'b'], (s) => s.toUpperCase(), (s) => s === 'a'), 'What you add is shared on A in a moment. What you add is shared on B at the next update.');
  });

  it('works out share places and sizes', () => {
    assert.deepEqual(placesOf({ places: { needed: 3, left: 5 } } as Pick<CollectionShareFacts, 'places'>), { needed: 3, left: 5, fits: true, after: 2 });
    assert.deepEqual(placesOf({ places: { needed: 6, left: 5 } } as Pick<CollectionShareFacts, 'places'>), { needed: 6, left: 5, fits: false, after: 0 });
    assert.deepEqual(placesOf({ places: { needed: 2, left: null } } as Pick<CollectionShareFacts, 'places'>), { needed: 2, left: null, fits: true, after: null });
    assert.equal(uploadBytes({ uploads: [{ artifact: 'a', files: 1, bytes: 1000 }, { artifact: 'b', files: 2, bytes: 24 }, { artifact: 'c', files: 0, bytes: Number.NaN }] }), 1024);
    assert.equal(sizeText(512, 'en'), '512 B');
    assert.equal(sizeText(1536, 'en'), '1.5 KB');
    assert.equal(sizeText(20 * 1024 * 1024, 'en'), '20 MB');
    assert.equal(sizeText(1024, 'not a language!'), '1 KB');
  });

  it("words why an artifact is left out, by the daemon's code, else the daemon's sentence", () => {
    for (const code of ['hidden', 'missing', 'conflict', 'unsupported_type', 'unsupported', 'too_large', 'viewer_too_new', 'connect_failed']) {
      const words = leftOutReason(t, code, 'daemon words');
      assert.notEqual(words, 'daemon words', code);
      assert.ok(words.length > 3, code);
    }
    assert.equal(leftOutReason(t, 'something_new', 'The daemon says so.'), 'The daemon says so.');
    assert.equal(leftOutReason(t, 'something_new', ''), 'something_new');
  });
});

describe('collections: words', () => {
  it('has every word in English and Chinese, with the same placeholders', () => {
    assert.deepEqual(Object.keys(COLLECTIONS_EN).sort(), Object.keys(COLLECTIONS_ZH).sort());
    const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, en] of Object.entries(COLLECTIONS_EN)) {
      assert.ok(en.trim(), key);
      assert.deepEqual(holes(COLLECTIONS_ZH[key as keyof typeof COLLECTIONS_ZH]), holes(en), key);
    }
    assert.equal(COLLECTIONS_ZH['tab.collections'], '合集');
  });
});

describe('collections: the page store', () => {
  const api = { list: async () => ({ artifacts: [], types: [] }) } as unknown as PageApi;
  const host = { canCreate: () => false, away: () => false, pendingWindow: () => null, visible: () => true } as unknown as PageHost;

  it('opens the grid or one collection, leaving the settings; the settings leave the collections', () => {
    const store = createPageStore({ api, host, t, eventDelayMs: 0 });
    store.getState().openSettings('types');
    store.getState().openCollections();
    assert.equal(store.getState().collection, '');
    assert.equal(store.getState().settings, null);
    store.getState().openCollections('c1');
    assert.equal(store.getState().collection, 'c1');
    store.getState().openSettings();
    assert.equal(store.getState().collection, null);
    store.getState().openCollections('c1');
    store.getState().closeCollections();
    assert.equal(store.getState().collection, null);
  });

  it('keeps the list, keeps the last list on a failure, and counts asks', () => {
    const store = createPageStore({ api, host, t, eventDelayMs: 0 });
    assert.equal(store.getState().collectionList, null);
    store.getState().setCollectionList([collection()]);
    store.getState().setCollectionList(null, 'down');
    assert.equal(store.getState().collectionList?.length, 1);
    assert.equal(store.getState().collectionsError, 'down');
    const before = store.getState().collectionsAsked;
    store.getState().askCollections();
    assert.equal(store.getState().collectionsAsked, before + 1);
  });
});

describe('collections: the place in the address', () => {
  it('reads and writes #collections and #collections/<id> beside the settings', () => {
    assert.deepEqual(placeOfHash('#collections'), { settings: null, collection: '' });
    assert.deepEqual(placeOfHash('#collections/a%20b'), { settings: null, collection: 'a b' });
    assert.deepEqual(placeOfHash('#collections/%E0%A4%A'), { settings: null, collection: '' });
    assert.deepEqual(placeOfHash('#settings/types'), { settings: 'types', collection: null });
    assert.deepEqual(placeOfHash('#models'), { settings: 'models', collection: null });
    for (const hash of ['', '#', '#collectionsx', '#top']) assert.deepEqual(placeOfHash(hash), { settings: null, collection: null }, hash);
    assert.equal(hashOfPlace({ settings: null, collection: '' }), '#collections');
    assert.equal(hashOfPlace({ settings: null, collection: 'x/y' }), '#collections/x%2Fy');
    assert.equal(hashOfPlace({ settings: 'a', collection: 'c' }), '#settings/a');
    assert.equal(hashOfPlace({ settings: null, collection: null }), '');
  });

  /** A store with the page's place; `normalize` stands for the settings view naming its first section. */
  function fakeStore() {
    let state: PagePlace = { settings: null, collection: null };
    const listeners = new Set<(next: PagePlace, previous: PagePlace) => void>();
    const set = (next: PagePlace) => {
      const previous = state;
      state = next;
      for (const listener of listeners) listener(state, previous);
    };
    const store: PagePlaceStore = {
      getState: () => ({
        ...state,
        openSettings: (section?: string) => set({ settings: section ?? '', collection: null }),
        closeSettings: () => set({ ...state, settings: null }),
        openCollections: (id?: string) => set({ settings: null, collection: id ?? '' }),
        closeCollections: () => set({ ...state, collection: null }),
      }),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    };
    return { store, place: () => state };
  }

  /** One page's history: entries with the page's mark; the browser's Back comes later, as an event. */
  function fakeHistory(hash = '') {
    const entries = [{ hash, pushed: false }];
    let index = 0;
    let changed: (() => void) | null = null;
    let pendingBack = false;
    const address: PageAddress = {
      hash: () => entries[index]!.hash,
      pushed: () => entries[index]!.pushed,
      push: (next) => {
        entries.splice(index + 1, entries.length, { hash: next, pushed: true });
        index += 1;
      },
      replace: (next) => {
        entries[index] = { ...entries[index]!, hash: next };
      },
      back: () => {
        pendingBack = true;
      },
      listen: (on) => ((changed = on), () => (changed = null)),
    };
    return {
      address,
      entries: () => entries.map((e) => e.hash),
      at: () => entries[index]!.hash,
      goBack() {
        pendingBack = false;
        index -= 1;
        changed?.();
      },
      settleBack() {
        if (pendingBack) this.goBack();
      },
      type(next: string) {
        entries.splice(index + 1, entries.length, { hash: next, pushed: false });
        index += 1;
        changed?.();
      },
    };
  }

  it('opens the collection an address names', () => {
    const page = fakeStore();
    const browser = fakeHistory('#collections/c1');
    syncPageHash(page.store, browser.address);
    assert.deepEqual(page.place(), { settings: null, collection: 'c1' });
    assert.deepEqual(browser.entries(), ['#collections/c1']);
  });

  it('from the library: one entry for the tabs; moving between collections, the grid and the settings stays in it; Back returns', () => {
    const page = fakeStore();
    const browser = fakeHistory();
    syncPageHash(page.store, browser.address);
    page.store.getState().openCollections();
    assert.deepEqual(browser.entries(), ['', '#collections']);
    page.store.getState().openCollections('c1');
    page.store.getState().openSettings('types');
    page.store.getState().openCollections('c2');
    assert.deepEqual(browser.entries(), ['', '#collections/c2']);
    page.store.getState().closeCollections();
    browser.settleBack();
    assert.equal(browser.at(), '');
    assert.deepEqual(page.place(), { settings: null, collection: null });
  });

  it("the browser's Back and a typed hash move the page", () => {
    const page = fakeStore();
    const browser = fakeHistory();
    syncPageHash(page.store, browser.address);
    page.store.getState().openCollections('c1');
    browser.goBack();
    assert.deepEqual(page.place(), { settings: null, collection: null });
    browser.type('#collections/c9');
    assert.deepEqual(page.place(), { settings: null, collection: 'c9' });
    browser.type('#settings/access');
    assert.deepEqual(page.place(), { settings: 'access', collection: null });
    browser.type('#models');
    assert.equal(browser.at(), '#settings/models');
  });

  it('closing on an address that opened the page drops the hash', () => {
    const page = fakeStore();
    const browser = fakeHistory('#collections');
    syncPageHash(page.store, browser.address);
    page.store.getState().closeCollections();
    assert.equal(browser.at(), '');
    assert.equal(browser.entries().length, 1);
  });
});

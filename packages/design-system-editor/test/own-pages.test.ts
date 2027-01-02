import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listComponents, type ComponentInfo } from '@openartifactsai/design-system-core';
import {
  OWN_PAGE_HEIGHT,
  describeOwnPage,
  findOwnPages,
  listsComponents,
  pageAssetsStamp,
  readPageBatch,
  readUntilAllArrive,
  readOwnPageCard,
  sectionPagePath,
  sortOwnPages,
  titleFromPath,
  unpagedComponents,
} from '../src/own-pages/own-page-rules.ts';
import { anchorId, focusTarget } from '../src/app/view.ts';

const component = (name: string, extra: Partial<ComponentInfo> = {}): ComponentInfo => ({ name, hasPreview: true, hasReadme: false, marker: null, ...extra });

describe('own pages', () => {
  it('are the published HTML files, without assets, previews, archived files or the shell', () => {
    const files = new Map(['index.html', 'welcome.html', 'guides/voice.HTM', 'assets/a.html', 'archived/old.html', 'components/Button/preview.html', 'components/Button/demo.html', 'README.md'].map((path) => [path, '']));
    assert.deepEqual(findOwnPages(files, []).map((page) => page.path), ['welcome.html', 'guides/voice.HTM', 'components/Button/demo.html']);
  });

  it('include components written as pages, unless the preview is only a comment', () => {
    const files = new Map([
      ['components/Shell/preview.html', '<!-- @dsCard page -->\n<p>Shell</p>'],
      ['components/Empty/preview.html', '  <!-- @dsCard page -->  '],
      ['components/Button/preview.html', '<button></button>'],
    ]);
    const found = findOwnPages(files, [component('Shell', { page: true }), component('Empty', { page: true }), component('Button'), component('Gone', { page: true })]);
    assert.deepEqual(found.map((page) => [page.path, page.component?.name]), [['components/Shell/preview.html', 'Shell']]);
  });

  it('recognize the first card after a doctype and keep bundle exports under Components', () => {
    const files = new Map([
      ['components/bundle.js', '/* @ds-bundle: {"components":[{"name":"Field"}]} */'],
      ['components/Field/preview.html', '<!-- @dsCard page -->\n<input>'],
      ['components/Space/preview.html', '\uFEFF<!DOCTYPE html>\n<!-- @dsCard page -->\n<p>A room</p>'],
      ['components/Map/preview.html', '<div></div>\n<!-- @dsCard page -->'],
    ]);
    const components = listComponents(files);
    assert.deepEqual(components.filter((item) => item.page).map((item) => item.name), ['Space']);
    const pages = findOwnPages(files, components);
    assert.deepEqual(pages.map((page) => page.component?.name), ['Space']);
    assert.deepEqual(unpagedComponents(components, pages).map((item) => item.name), ['Field', 'Map']);
  });

  it('read a name and a viewport from the card comment, and the card overrides the viewport', () => {
    assert.deepEqual(readOwnPageCard('<!doctype html>\n<!-- @dsCard name="Voice" viewport="1280x720" group="Guides" subtitle="How we write" -->'), {
      name: 'Voice', width: 1280, height: 720, group: 'Guides', subtitle: 'How we write',
    });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard viewport="1280x720" width=900 height=300 -->'), { width: 900, height: 300 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard group="A" -->'), { group: 'A' });
    assert.deepEqual(readOwnPageCard('<p>No card</p>'), {});
    assert.deepEqual(readOwnPageCard('<!-- @dsCard name="Split"\n  group="A" -->'), {});
    assert.deepEqual(readOwnPageCard(`${' '.repeat(2048)}<!-- @dsCard name="Late" -->`), {});
  });

  it('take a viewport only within its bounds', () => {
    for (const viewport of ['99x400', '012x400', '10000x400', '800x5', '800x10000', '800']) {
      assert.deepEqual(readOwnPageCard(`<!-- @dsCard viewport="${viewport}" -->`), {}, viewport);
    }
    assert.deepEqual(readOwnPageCard('<!-- @dsCard viewport="100x10" -->'), { width: 100, height: 10 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard viewport="9999x9999" -->'), { width: 9999, height: 9999 });
  });

  it('bound and round explicit sizes while leaving an invalid size unset', () => {
    assert.deepEqual(readOwnPageCard('<!-- @dsCard width=10 height=2 -->'), { width: 240, height: 40 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard width=5000 height=8000 -->'), { width: 4000, height: 4000 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard width=360.4 height=91.7 -->'), { width: 360, height: 92 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard width=auto height=auto -->'), {});
    assert.deepEqual(readOwnPageCard('<!-- @dsCard viewport="800x600" height=auto -->'), { width: 800, height: 600 });
    assert.deepEqual(readOwnPageCard('<!-- @dsCard group="  News " subtitle="  width=9   " -->'), { group: 'News', subtitle: 'width=9' });
  });

  it('set a desktop width only for tall component pages without a width or a mobile size', () => {
    const width = (attrs: string, name = 'Store') => describeOwnPage(
      { path: 'components/' + name + '/preview.html', component: component(name, { page: true }) },
      '<!-- @dsCard page ' + attrs + ' -->',
    ).width;
    assert.equal(width('height=700'), 1280);
    assert.equal(width('height=699'), undefined);
    assert.equal(width('height=844'), undefined);
    assert.equal(width('height=901', 'StorePhone'), undefined);
    assert.equal(width('height=901 group="Components"'), undefined);
    assert.equal(width('height=901 subtitle="Tablet"'), undefined);
    assert.equal(width('height=901 width=700'), 700);
    assert.equal(describeOwnPage({ path: 'store.html' }, '<!-- @dsCard height=901 -->').width, undefined);
  });

  it('title a page from its path', () => {
    assert.equal(titleFromPath('pages/brand-voice_notes.html'), 'Brand voice notes');
    assert.equal(titleFromPath('pages/heroBanner.htm'), 'Hero Banner');
    assert.equal(titleFromPath('guides/motion/index.html'), 'Motion');
    assert.equal(titleFromPath('guides/type/preview.html'), 'Type');
    assert.equal(titleFromPath('guides/color/index.htm'), 'Color');
    assert.equal(titleFromPath('pages/landing.dc.html'), 'Landing');
  });

  it('name and group a page from its card, its component, then its path', () => {
    const plain = describeOwnPage({ path: 'guides/voice.html' }, '<p></p>');
    assert.deepEqual([plain.title, plain.group, plain.height, plain.width], ['Voice', 'Guides', OWN_PAGE_HEIGHT, undefined]);
    const root = describeOwnPage({ path: 'welcome.html' }, null);
    assert.deepEqual([root.title, root.group, root.html], ['Welcome', undefined, null]);
    const shell = component('AppShell', { page: true, group: 'Layout', marker: { height: 120, width: 1200, subtitle: 'The frame', page: true } });
    const page = describeOwnPage({ path: 'components/AppShell/preview.html', component: shell }, '<!-- @dsCard page -->');
    assert.deepEqual([page.title, page.group, page.subtitle, page.width, page.height], ['App Shell', 'Layout', 'The frame', 1200, OWN_PAGE_HEIGHT]);
  });

  it('sort by group, no group first, then by path with numbers in order', () => {
    const pages = ['b/page10.html', 'b/page2.html', 'a/x.html', 'z.html'].map((path) => describeOwnPage({ path }, '<p></p>'));
    assert.deepEqual(sortOwnPages(pages).map((page) => page.path), ['z.html', 'a/x.html', 'b/page2.html', 'b/page10.html']);
  });

  it('start frames again for a script or style change, not for pages, prose, the index or the manifest', () => {
    const listing = (hash: string, other: string) => ({
      'components/bundle.css': { hash: other },
      'README.md': { hash },
      'welcome.html': { hash },
      'design-system.json': { hash },
      'manifest.json': { hash },
    });
    assert.equal(pageAssetsStamp(listing('1', 'a')), pageAssetsStamp(listing('2', 'a')));
    assert.notEqual(pageAssetsStamp(listing('1', 'a')), pageAssetsStamp(listing('1', 'b')));
  });

  it('know which sections are pages', () => {
    assert.equal(sectionPagePath('own:guides/voice.html'), 'guides/voice.html');
    assert.equal(sectionPagePath('components'), null);
  });
});

describe('reading own pages', () => {
  const wanted = (names: string[], version = '1') => names.map((path) => ({ path, version }));

  it('reads at most six at once, and only what changed', async () => {
    let open = 0;
    let most = 0;
    const asked: string[] = [];
    const reads: Record<string, unknown> = {};
    const complete = await readPageBatch({
      wanted: wanted(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']),
      have: { a: { version: '1', html: 'kept' } },
      read: async (path) => {
        asked.push(path);
        most = Math.max(most, ++open);
        await new Promise((resolve) => setImmediate(resolve));
        open--;
        return path;
      },
      publish: (arrived) => Object.assign(reads, arrived),
      signal: new AbortController().signal,
    });
    assert.deepEqual([complete, most, asked.length, Object.keys(reads).length, asked.includes('a')], [true, 6, 8, 8, false]);
  });

  it('keeps what a page had when a new read fails, and marks a page never read', async () => {
    const published: unknown[] = [];
    const complete = await readPageBatch({
      wanted: wanted(['old', 'new'], '2'),
      have: { old: { version: '1', html: 'kept' } },
      read: async () => {
        throw new Error('offline');
      },
      publish: (arrived) => published.push(arrived),
      signal: new AbortController().signal,
    });
    assert.equal(complete, false);
    assert.deepEqual(published, [{ new: { version: '', html: null } }]);
  });

  it('gives a read that takes too long up', async () => {
    const published: unknown[] = [];
    const complete = await readPageBatch({
      wanted: wanted(['slow']),
      have: {},
      read: () => new Promise(() => {}),
      publish: (arrived) => published.push(arrived),
      signal: new AbortController().signal,
      timeout: 5,
    });
    assert.deepEqual([complete, published], [false, [{ slow: { version: '', html: null } }]]);
  });

  it('shows what has arrived every two seconds while the rest is read', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const published: string[][] = [];
    let finish: (html: string) => void = () => {};
    const done = readPageBatch({
      wanted: wanted(['quick', 'slow']),
      have: {},
      read: (path) => (path === 'quick' ? Promise.resolve('q') : new Promise((resolve) => (finish = resolve))),
      publish: (arrived) => published.push(Object.keys(arrived)),
      signal: new AbortController().signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(2000);
    assert.deepEqual(published, [['quick']]);
    finish('s');
    await done;
    assert.deepEqual(published, [['quick'], ['slow']]);
  });
});

describe('the Components section', () => {
  it('leaves out components with a page of their own, and goes when all have one', () => {
    const shell = component('Shell', { page: true });
    const pages = [{ path: 'components/Shell/preview.html', component: shell }];
    assert.deepEqual(unpagedComponents([shell, component('Button')], pages).map((entry) => entry.name), ['Button']);
    assert.equal(listsComponents([shell, component('Button')], pages), true);
    assert.equal(listsComponents([shell], pages), false);
    assert.equal(listsComponents([], []), true);
  });
});

describe('reading until every page arrives', () => {
  it('tries again after each delay, with a time limit on the first try only', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const tries: (number | undefined)[] = [];
    const done = readUntilAllArrive(async (timeout) => {
      tries.push(timeout);
      return false;
    }, 600, new AbortController().signal);
    for (const delay of [600, 4000, 12_000, 36_000]) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(delay);
    }
    await done;
    assert.deepEqual(tries, [18_000, undefined, undefined, undefined]);
  });

  it('stops when it is called off while waiting', async () => {
    const controller = new AbortController();
    let tries = 0;
    const done = readUntilAllArrive(async () => ++tries > 0, 60_000, controller.signal);
    controller.abort();
    await done;
    assert.equal(tries, 0);
  });
});

describe('where a comment on a page leads', () => {
  const pages = [{ path: 'welcome.html' }, { path: 'components/Shell/preview.html', component: component('Shell', { page: true }) }];

  it('is the page, for a component or a file that has one', () => {
    assert.deepEqual(focusTarget({ kind: 'component', name: 'Shell' }, pages), { section: 'own:components/Shell/preview.html', anchor: anchorId('component', 'Shell') });
    assert.deepEqual(focusTarget({ kind: 'file', name: 'welcome.html' }, pages), { section: 'own:welcome.html', anchor: null });
  });

  it('is where it was otherwise', () => {
    assert.equal(focusTarget({ kind: 'component', name: 'Button' }, pages).section, 'components');
    assert.equal(focusTarget({ kind: 'file', name: 'README.md' }, pages).section, 'files');
  });
});

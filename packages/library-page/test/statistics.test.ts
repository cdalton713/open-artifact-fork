/**
 * The anonymous statistics on the page, the parts that run without a DOM: what the daemon answers read with care, how
 * often a template was installed in every language, when an install says that it is counted, and when the notice opens.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StatisticsReason, StatisticsView } from '@openartifactsai/protocol';
import type { PageApi } from '../src/api.ts';
import { en, ptBR, zh, type Translate } from '../src/i18n.ts';
import { installCounts, installsText, installsTitle, statisticsDocs, statisticsOf } from '../src/statistics-view.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const words = (table: Record<string, string>): Translate => ((key: string, params: Record<string, string> = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')) as Translate;
const view = (reason: StatisticsReason, more: Partial<StatisticsView> = {}): StatisticsView => ({ on: reason === 'on', reason, setting: null, installs: reason === 'on' || reason === 'notice', notice: null, startsAt: null, endpoint: 'https://open-artifacts.ai', pending: [], sent: [], ...more });

describe('how often a template was installed', () => {
  it('says it in every language, one apart from many, and nothing for none', () => {
    const [english, chinese, portuguese] = [words(en), words(zh), words(ptBR)];
    for (const t of [english, chinese, portuguese]) for (const none of [null, undefined, 0, -3, Number.NaN]) assert.equal(installsText(none, t), '');
    assert.equal(installsText(1, english), '1 install');
    assert.equal(installsText(2, english), '2 installs');
    assert.equal(installsText(1234, english), '1,234 installs');
    assert.equal(installsText(1, chinese), '1 次安装');
    assert.equal(installsText(1234, chinese), '1,234 次安装');
    assert.equal(installsText(1, portuguese), '1 instalação');
    assert.equal(installsText(1234, portuguese), '1.234 instalações');
  });

  it('writes a large one compactly, with every digit in its tooltip', () => {
    const [english, chinese] = [words(en), words(zh)];
    assert.equal(installsText(9999, english), '9,999 installs');
    assert.equal(installsTitle(9999, english), undefined);
    assert.equal(installsText(12_345, english), '12.3K installs');
    assert.equal(installsTitle(12_345, english), '12,345 installs');
    assert.equal(installsText(12_345, chinese), '1.2 万次安装');
    assert.equal(installsTitle(12_345, chinese), '12,345 次安装');
  });
});

describe('the state the daemon answers', () => {
  it('is read with care: an older daemon, a site and odd values are none, or left out', () => {
    for (const bad of [null, undefined, 'x', [], {}, { on: true }, { on: true, reason: 'because' }, { code: 'not_found', message: 'No route.' }]) assert.equal(statisticsOf(bad), null, JSON.stringify(bad));
    const full = view('on', { setting: true, notice: { at: '2026-12-22T10:00:00.000Z', where: 'home' }, startsAt: '2026-12-23T10:00:00.000Z', sent: [{ at: '2026-12-23T10:01:00.000Z', url: 'u', body: '{}', status: 202, answer: '' }] });
    assert.deepEqual(statisticsOf(JSON.parse(JSON.stringify(full))), full);
    assert.deepEqual(statisticsOf({ ...full, sent: [null, 7, { at: 1 }, full.sent[0]], pending: 'x', setting: 'on', notice: 3 }), { ...full, setting: null, notice: null, pending: [] });
  });

  it('links to the page in the reader’s language', () => {
    assert.match(statisticsDocs('zh-CN'), /docs\/statistics\.zh-CN\.md$/);
    assert.match(statisticsDocs('en'), /docs\/statistics\.md$/);
    assert.match(statisticsDocs('pt-BR'), /docs\/statistics\.md$/);
  });
});

describe('an install that is counted', () => {
  it('is one of an official template that is not here yet, while installs are sent', () => {
    assert.equal(installCounts(view('on'), true, 'new'), true);
    assert.equal(installCounts(view('notice'), true, 'new'), true);
    assert.equal(installCounts(view('on'), true, 'clash'), true);
    for (const standing of ['installed', 'update', 'reinstall']) assert.equal(installCounts(view('on'), true, standing), false, standing);
    assert.equal(installCounts(view('on'), false, 'new'), false);
    assert.equal(installCounts(view('setting'), true, 'new'), false);
    assert.equal(installCounts(view('do_not_track'), true, 'new'), false);
    assert.equal(installCounts(null, true, 'new'), false);
  });
});

describe('the notice', () => {
  const store = (events: (onEvent: (event?: unknown) => void) => void = () => {}) =>
    createPageStore({
      api: { list: async () => ({ artifacts: [], types: [] }), events: (onEvent: () => void) => (events(onEvent), () => {}) } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as unknown as PageHost,
      t: (key) => key,
      eventDelayMs: 0,
    });

  it('opens only while the person was not told, and stays until it is answered', () => {
    for (const reason of ['on', 'setting', 'do_not_track', 'environment', 'ci', 'redirected'] as const) {
      const page = store();
      page.getState().setStatistics(view(reason));
      assert.equal(page.getState().statisticsNotice, false, reason);
    }
    const page = store();
    page.getState().setStatistics(null);
    assert.equal(page.getState().statisticsNotice, false);
    page.getState().setStatistics(view('notice'));
    assert.equal(page.getState().statisticsNotice, true);
    // The page told the daemon that it was on screen: it is still there.
    page.getState().setStatistics(view('on'));
    assert.equal(page.getState().statisticsNotice, true);
    page.getState().closeStatisticsNotice();
    page.getState().setStatistics(view('on'));
    assert.equal(page.getState().statisticsNotice, false);
  });

  it('goes when they are turned off elsewhere', () => {
    const page = store();
    page.getState().setStatistics(view('notice'));
    page.getState().setStatistics(view('setting'));
    assert.equal(page.getState().statisticsNotice, false);
  });

  it('the cards are read again when the types or the counts changed, and not for another event', async () => {
    let fire: (event?: unknown) => void = () => {};
    const page = store((onEvent) => (fire = onEvent));
    const stop = page.getState().watchEvents();
    const settle = () => new Promise((done) => setTimeout(done, 15));
    fire({ type: 'artifacts/changed' });
    await settle();
    assert.equal(page.getState().templateChanges, 0);
    fire({ type: 'types/changed' });
    fire({ type: 'artifacts/changed' });
    await settle();
    assert.equal(page.getState().templateChanges, 1);
    stop();
  });
});

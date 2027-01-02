import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  BUILTIN_TYPE_IDS,
  clampCount,
  countedAgent,
  countedPlatform,
  countedType,
  countedVersion,
  dayOf,
  daysBefore,
  dayStart,
  DEFAULT_SHARE_ENDPOINT,
  emptyDay,
  firstOf,
  installsOf,
  installStatistic,
  monthOf,
  STATISTICS_AGENTS,
  STATISTICS_ENDPOINT,
  STATISTICS_PAGE,
  statisticsEnvironment,
  usageStatistic,
  usageStatistics,
  weekOf,
} from '../src/index.ts';

const HARNESSES = resolve(import.meta.dirname, '..', '..', 'daemon', 'harnesses');

describe('statistics: the names', () => {
  test('the agent apps are the profiles this version ships, no more and no less', () => {
    const shipped = readdirSync(HARNESSES).filter((name) => name.endsWith('.json')).map((name) => basename(name, '.json')).sort();
    assert.deepEqual([...STATISTICS_AGENTS].sort(), shipped);
  });

  test('a name that is not in the lists is other, and the person is none', () => {
    for (const id of BUILTIN_TYPE_IDS) assert.equal(countedType(id), id);
    assert.equal(countedType('acme-payroll'), 'other');
    assert.equal(countedAgent('claude-code'), 'claude-code');
    assert.equal(countedAgent('acme-secret-agent'), 'other');
    assert.equal(countedAgent(null), 'none');
    assert.equal(countedPlatform('darwin', 'arm64'), 'darwin-arm64');
    assert.equal(countedPlatform('freebsd', 'x64'), 'other');
    for (const name of ['constructor', '__proto__', 'toString']) {
      assert.equal(countedType(name), 'other');
      assert.equal(countedAgent(name), 'other');
    }
  });

  test('a version is x.y.z, without what follows it', () => {
    assert.equal(countedVersion('0.35.0'), '0.35.0');
    assert.equal(countedVersion('0.35.0-jim.local+abc'), '0.35.0');
    assert.equal(countedVersion('dev'), '0.0.0');
    assert.equal(countedVersion('0.35.0.jim'), '0.0.0');
  });

  test('counts are whole numbers from 1 to 1000', () => {
    assert.equal(clampCount(0), 0);
    assert.equal(clampCount(-4), 0);
    assert.equal(clampCount(2.9), 2);
    assert.equal(clampCount(1000), 1000);
    assert.equal(clampCount(5000), 1000);
    assert.equal(clampCount(Number.NaN), 0);
    assert.equal(clampCount('7'), 0);
  });
});

describe('statistics: days, weeks and months', () => {
  test('a day is a real UTC day', () => {
    assert.equal(dayOf(Date.parse('2026-12-31T23:59:59.999Z')), '2026-12-31');
    assert.equal(dayOf(Date.parse('2027-01-01T00:30:00+01:00')), '2026-12-31');
    assert.equal(dayStart('2026-12-22'), Date.parse('2026-12-22T00:00:00Z'));
    for (const bad of ['2026-02-30', '2026-13-01', '26-01-01', '2026-12-22T00:00:00Z', '']) assert.ok(Number.isNaN(dayStart(bad)), bad);
    assert.equal(daysBefore('2026-12-01', '2027-01-05'), 35);
    assert.equal(daysBefore('2026-12-23', '2026-12-22'), -1);
  });

  test('weeks are ISO weeks, across year ends', () => {
    assert.equal(weekOf('2026-12-22'), '2026-W52');
    assert.equal(weekOf('2026-12-27'), '2026-W52');
    assert.equal(weekOf('2026-12-28'), '2026-W53');
    assert.equal(weekOf('2027-01-03'), '2026-W53');
    assert.equal(weekOf('2027-01-04'), '2027-W01');
    // A year whose first days are the last week of the one before, and one whose last days are the next one's first week.
    assert.equal(weekOf('2023-01-01'), '2022-W52');
    assert.equal(weekOf('2024-12-30'), '2025-W01');
    assert.equal(monthOf('2027-01-03'), '2027-01');
  });

  test('first: ever, then a new month or week, from the last day reported', () => {
    assert.deepEqual(firstOf('2026-12-22', null), ['ever', 'month', 'week']);
    assert.deepEqual(firstOf('2026-12-23', '2026-12-22'), []);
    assert.deepEqual(firstOf('2026-12-28', '2026-12-22'), ['week']);
    // A new month in the same week, and a new year in the same ISO week.
    assert.deepEqual(firstOf('2026-12-01', '2026-11-30'), ['month']);
    assert.deepEqual(firstOf('2027-01-01', '2026-12-31'), ['month']);
    assert.deepEqual(firstOf('2027-01-04', '2027-01-03'), ['week']);
    // After a gap: both, however long.
    assert.deepEqual(firstOf('2027-02-01', '2026-12-22'), ['month', 'week']);
    // The same month and week number of another year.
    assert.deepEqual(firstOf('2027-12-22', '2026-12-22'), ['month', 'week']);
    // A clock that was set back: nothing is counted twice.
    assert.deepEqual(firstOf('2026-12-21', '2026-12-22'), []);
    assert.deepEqual(firstOf('2026-12-22', '2026-12-22'), []);
  });
});

describe('statistics: the bodies', () => {
  test('a report has only what was counted, sorted, zeros left out', () => {
    const counted = emptyDay('0.35.0', 'darwin-arm64');
    counted.created.type = { slides: 2, docs: 1, page: 0 };
    counted.created.agent = { 'claude-code': 3 };
    counted.created.template = { translate: 5000 };
    counted.comments = 4;
    assert.equal(
      JSON.stringify(usageStatistic('2026-12-28', counted, '2026-12-22')),
      '{"schema":1,"day":"2026-12-28","version":"0.35.0","platform":"darwin-arm64","first":["week"],"created":{"type":{"docs":1,"slides":2},"agent":{"claude-code":3},"template":{"translate":1000}},"comments":4}',
    );
    // A day on which nothing was made: that it was used, and no count of 0.
    assert.equal(
      JSON.stringify(usageStatistic('2026-12-28', emptyDay('0.35.0', 'other'), '2026-12-28')),
      '{"schema":1,"day":"2026-12-28","version":"0.35.0","platform":"other","first":[],"created":{"type":{},"agent":{},"template":{}}}',
    );
  });

  test('several days: each is the first of what the ones before it are not', () => {
    const day = emptyDay('0.35.0', 'linux-x64');
    const reports = usageStatistics({ '2027-01-04': day, '2026-12-30': day, '2027-01-01': day }, null);
    assert.deepEqual(reports.map((r) => [r.day, r.first]), [['2026-12-30', ['ever', 'month', 'week']], ['2027-01-01', ['month']], ['2027-01-04', ['week']]]);
  });

  test('an install is the template and its version', () => {
    assert.equal(JSON.stringify(installStatistic('translate', '2.1.0')), '{"schema":1,"marketplace":"open-artifacts","template":"translate","version":"2.1.0"}');
  });

  test('the public installs are read with care', () => {
    const answer = { schema: 1, since: '2026-12-23', marketplaces: { 'open-artifacts': { templates: { translate: { installs: 12, last_30_days: 3 }, zero: { installs: 0 }, odd: { installs: '9' }, less: { installs: -1 }, none: null } }, elsewhere: { templates: { x: { installs: 9 } } } } };
    assert.deepEqual(installsOf(answer), { translate: 12, zero: 0 });
    for (const bad of [null, [], 'x', {}, { marketplaces: {} }, { marketplaces: { 'open-artifacts': [] } }]) assert.equal(installsOf(bad), null);
  });
});

describe('statistics: where, and what turns them off', () => {
  test('they go to the official service', () => {
    assert.equal(STATISTICS_ENDPOINT, DEFAULT_SHARE_ENDPOINT);
    assert.equal(STATISTICS_PAGE, 'https://open-artifacts.ai/stats/');
  });

  test('DO_NOT_TRACK, OPEN_ARTIFACTS_STATISTICS=off, CI, and marketplaces read from elsewhere', () => {
    assert.equal(statisticsEnvironment({}), null);
    assert.equal(statisticsEnvironment({ DO_NOT_TRACK: '1' }), 'do_not_track');
    assert.equal(statisticsEnvironment({ DO_NOT_TRACK: 'true' }), 'do_not_track');
    assert.equal(statisticsEnvironment({ DO_NOT_TRACK: '0' }), null);
    assert.equal(statisticsEnvironment({ DO_NOT_TRACK: '' }), null);
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_STATISTICS: 'off' }), 'environment');
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_STATISTICS: 'OFF ' }), 'environment');
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_STATISTICS: 'on' }), null);
    assert.equal(statisticsEnvironment({ CI: 'true' }), 'ci');
    assert.equal(statisticsEnvironment({ CI: 'false' }), null);
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_GITHUB_API: 'http://127.0.0.1:9' }), 'redirected');
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_GITHUB_RAW: 'http://127.0.0.1:9' }), 'redirected');
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_GITHUB_GIT: 'http://127.0.0.1:9' }), 'redirected');
    assert.equal(statisticsEnvironment({ OPEN_ARTIFACTS_GITHUB_API: 'http://127.0.0.1:9', OPEN_ARTIFACTS_STATISTICS_ENDPOINT: 'http://127.0.0.1:8788' }), null);
    // A server of its own does not lift the person's no.
    assert.equal(statisticsEnvironment({ DO_NOT_TRACK: '1', OPEN_ARTIFACTS_STATISTICS_ENDPOINT: 'http://127.0.0.1:8788' }), 'do_not_track');
    assert.equal(statisticsEnvironment({ CI: '1', OPEN_ARTIFACTS_STATISTICS_ENDPOINT: 'http://127.0.0.1:8788' }), 'ci');
  });
});

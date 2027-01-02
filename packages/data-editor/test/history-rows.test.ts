import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UnknownRecord } from '@openartifactsai/data-core';
import { autoPublishChoice } from '../src/drafts/auto-publish.ts';
import { formatVersionDay, formatVersionTime, restoredVersionMessage, viewingVersionMessage } from '../src/history/describe.ts';
import { authorNames, nameMaxLength, nameToSave, orderRows, rowTime, rowTitle, rowTooltip, sameDashboard, stepRow } from '../src/history/rows.ts';

const NOW = new Date(2027, 2, 10, 15, 0).getTime();
const at = (day: number, hour: number): number => new Date(2027, 2, day, hour, 30).getTime();
const version = (n: number, time: number) => ({ n, at: new Date(time).toISOString(), author: { kind: 'person' as const, id: 'u', name: 'Bo' }, files: [] });

describe('version rows', () => {
  it('titles a row by its name, else by what it restored, else by its time', () => {
    const plain = version(4, at(10, 9));
    assert.deepEqual(rowTitle({ ...plain, name: 'Before the offsite' }, { now: NOW }), { text: 'Before the offsite', kind: 'name' });
    assert.deepEqual(rowTitle(plain, { now: NOW }), { text: formatVersionDay(at(10, 9), NOW), kind: 'time' });
    const restored = { ...plain, restoredFrom: 2 };
    assert.deepEqual(rowTitle(restored, { now: NOW, restoredAt: at(10, 8) }), { text: `Restored the ${formatVersionTime(at(10, 8))} version`, kind: 'restored' });
    assert.equal(rowTitle(restored, { now: NOW, restoredAt: at(8, 8) }).text, 'Restored the Mar 8 version');
    // The version it came from is no longer kept.
    assert.equal(rowTitle(restored, { now: NOW }).kind, 'time');
  });

  it('writes the clock alone for today, with the date otherwise', () => {
    assert.equal(rowTime(at(10, 9), NOW), formatVersionTime(at(10, 9)));
    assert.equal(rowTime(at(3, 9), NOW), `Mar 3, ${formatVersionTime(at(3, 9))}`);
    assert.match(rowTime(new Date(2025, 0, 2, 9).getTime(), NOW), /^Jan 2, 2025, /);
  });

  it('names up to two people, then counts the rest', () => {
    assert.equal(authorNames([], true), 'Agent');
    assert.equal(authorNames([], false), 'Someone');
    assert.equal(authorNames(['Bo'], false), 'Bo');
    assert.equal(authorNames(['Bo'], true), 'Bo + Agent');
    assert.equal(authorNames(['Bo', 'Cy'], false), 'Bo, Cy');
    assert.equal(authorNames(['Bo', ''], true), 'Bo, Someone + Agent');
    assert.equal(authorNames(['Bo', 'Cy', 'Di', 'Ed'], false), 'Bo, Cy, 2 more');
    assert.equal(authorNames(['Bo', 'Cy', 'Di'], true), 'Bo, Cy, 1 more + Agent');
  });

  it('says when a version already is what the artifact holds', () => {
    assert.equal(rowTooltip('Edited the title', false), 'Edited the title');
    assert.equal(rowTooltip('Edited the title', true), 'This is the artifact as it is now.');
  });

  it('puts discarded drafts where their time falls', () => {
    const kinds = orderRows([version(3, at(9, 9)), version(2, at(7, 9))], [{ at: at(10, 1) }, { at: at(8, 1) }, { at: at(1, 1) }]).map((row) => row.kind);
    assert.deepEqual(kinds, ['discarded', 'version', 'discarded', 'version', 'discarded']);
  });

  it('moves one row up or down and stops at the ends', () => {
    assert.equal(stepRow(1, 3, 'ArrowUp'), 0);
    assert.equal(stepRow(1, 3, 'ArrowDown'), 2);
    assert.equal(stepRow(0, 3, 'ArrowUp'), null);
    assert.equal(stepRow(2, 3, 'ArrowDown'), null);
    assert.equal(stepRow(-1, 3, 'ArrowDown'), null);
    assert.equal(stepRow(1, 3, 'Home'), null);
  });
});

describe('naming a version', () => {
  it('saves only a change, trimmed; emptied takes the name away', () => {
    assert.equal(nameToSave('  Launch  ', undefined), 'Launch');
    assert.equal(nameToSave('', undefined), null);
    assert.equal(nameToSave('   ', undefined), null);
    assert.equal(nameToSave('Launch', 'Launch'), null);
    assert.equal(nameToSave('Launch ', 'Launch'), null);
    assert.equal(nameToSave('', 'Launch'), '');
  });

  it('lets a longer name keep its length', () => {
    assert.equal(nameMaxLength(undefined), 80);
    assert.equal(nameMaxLength('x'.repeat(100)), 100);
  });
});

describe('what a preview says', () => {
  it('announces the earlier version and the restore', () => {
    assert.equal(viewingVersionMessage(at(10, 9), NOW), `${formatVersionDay(at(10, 9), NOW)}, earlier version, view only \u00b7 With today\u2019s data`);
    assert.equal(restoredVersionMessage(at(10, 9), NOW), `Restored the version from ${formatVersionDay(at(10, 9), NOW)}`);
  });

  it('counts two versions alike when only the edit stamps differ', () => {
    const page = (text: string, stamp: number) => new Map<string, UnknownRecord>([['files/index.html', { text, updatedAt: stamp }]]);
    assert.equal(sameDashboard(page('<p>a</p>', 1), page('<p>a</p>', 2)), true);
    assert.equal(sameDashboard(page('<p>a</p>', 1), page('<p>b</p>', 1)), false);
    assert.equal(sameDashboard(page('<p>a</p>', 1), new Map()), false);
  });
});

describe('choosing Auto-publish', () => {
  it('flips unless a draft would go live unseen or at once', () => {
    assert.equal(autoPublishChoice({ auto: false, draft: 'none', publishesNow: true }), 'flip');
    assert.equal(autoPublishChoice({ auto: true, draft: 'hidden', publishesNow: true }), 'flip');
    assert.equal(autoPublishChoice({ auto: false, draft: 'hidden', publishesNow: true }), 'see-draft');
    assert.equal(autoPublishChoice({ auto: false, draft: 'shown', publishesNow: true }), 'ask');
    assert.equal(autoPublishChoice({ auto: false, draft: 'shown', publishesNow: false }), 'flip');
  });
});

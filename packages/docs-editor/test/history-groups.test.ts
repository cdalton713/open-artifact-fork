import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_VERSIONS } from '@openartifactsai/docs-core';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { askerName, learnNames } from '../src/app/people.ts';
import { compareBase, dayKey, dayLabel, foldVersions, madeFor, offlineLabel, restoredLabel, versionBefore, versionsLabel, whenLabel, whoOf } from '../src/history/groups.ts';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString();

const person = (rev: number, user: string, when: string): DocVersion => ({ rev, by: 'human', user, at: when });
const agent = (rev: number, when: string): DocVersion => ({ rev, by: 'agent', at: when });

const shape = (versions: DocVersion[]) => foldVersions(versions, dayKey).map(row => `${row.kind}:${row.versions.map(version => version.rev).join(',')}`);

describe('history rows', () => {
  it('keeps the newest version as the current row, alone', () => {
    assert.deepEqual(shape([person(9, 'ana', at(18, 10, 5)), person(8, 'ana', at(18, 10)), person(7, 'ana', at(18, 9))]), ['current:9', 'group:8,7']);
  });

  it('folds consecutive versions by the same author, newest first', () => {
    const versions = [
      agent(12, at(18, 12)),
      person(11, 'ana', at(18, 11, 30)),
      person(10, 'ana', at(18, 11)),
      person(9, 'ana', at(18, 10)),
      agent(8, at(18, 9, 30)),
      agent(7, at(18, 9)),
      person(6, 'ben', at(18, 8)),
      person(5, 'ana', at(18, 7)),
    ];
    assert.deepEqual(shape(versions), ['current:12', 'group:11,10,9', 'group:8,7', 'single:6', 'single:5']);
  });

  it('breaks a run at a restore, which stands alone', () => {
    const versions = [
      person(9, 'ana', at(18, 12)),
      person(8, 'ana', at(18, 11)),
      { ...person(7, 'ana', at(18, 10)), restoredFrom: 3 },
      person(6, 'ana', at(18, 9)),
      person(5, 'ana', at(18, 8)),
    ];
    assert.deepEqual(shape(versions), ['current:9', 'single:8', 'restore:7', 'group:6,5']);
  });

  it('keeps edits made offline, and the version before them, in rows of their own', () => {
    const offline = { ...person(6, 'ana', at(18, 12)), typedOffline: [1, 2] as [number, number] };
    const versions = [person(8, 'ana', at(18, 13)), person(7, 'ana', at(18, 12, 30)), offline, person(5, 'ana', at(18, 9)), person(4, 'ana', at(18, 8)), person(3, 'ana', at(18, 7))];
    assert.deepEqual(shape(versions), ['current:8', 'single:7', 'offline:6', 'offline:5', 'group:4,3']);
    assert.deepEqual(shape(versions.slice(2)), ['current:6', 'offline:5', 'group:4,3']);
  });

  it('breaks a run at the day', () => {
    const versions = [agent(4, at(18, 9)), person(3, 'ana', at(18, 8)), person(2, 'ana', at(17, 20)), person(1, 'ana', at(17, 19))];
    assert.deepEqual(shape(versions), ['current:4', 'single:3', 'group:2,1']);
  });

  it('tells people apart, and the agent from auto-save', () => {
    const versions = [person(5, 'ana', at(18, 12)), person(4, 'ana', at(18, 11)), person(3, 'ben', at(18, 10)), { rev: 2, by: 'system', at: at(18, 9) } as DocVersion, { rev: 1, by: 'system', at: at(18, 8) } as DocVersion];
    assert.deepEqual(shape(versions), ['current:5', 'single:4', 'single:3', 'group:2,1']);
  });

  it('keys a folded row by its oldest version, so newer versions joining keep it', () => {
    const before = foldVersions([person(5, 'ana', at(18, 12)), agent(4, at(18, 11)), agent(3, at(18, 10))], dayKey);
    const after = foldVersions([person(7, 'ana', at(18, 13)), agent(6, at(18, 12, 30)), person(5, 'ana', at(18, 12)), agent(4, at(18, 11)), agent(3, at(18, 10))], dayKey);
    assert.equal(before[1]!.key, after[3]!.key);
  });

  it('compares a version with the one before it', () => {
    const versions = [person(3, 'ana', at(18, 12)), person(2, 'ana', at(18, 11)), person(1, 'ana', at(18, 10))];
    assert.equal(versionBefore(versions, 3)?.rev, 2);
    assert.equal(versionBefore(versions, 1), null);
  });

  it('compares the oldest version with the tab as first saved when it came after rev 1', () => {
    const versions = [agent(4, at(18, 11)), agent(2, at(18, 10))];
    assert.equal(compareBase(versions, 4), 2);
    assert.equal(compareBase(versions, 2), 1);
    assert.equal(compareBase([person(1, 'ana', at(18, 10))], 1), null);
    assert.equal(compareBase(versions, 3), null, 'a rev the list does not hold');
    const kept: DocVersion = { rev: 3, by: 'system', at: at(18, 9) };
    assert.equal(compareBase([agent(5, at(18, 11)), kept], 3), null, 'a tab that had text before its history began');
    const full = Array.from({ length: MAX_VERSIONS }, (_, index) => agent(MAX_VERSIONS + 10 - index, at(18, 10)));
    assert.equal(compareBase(full, full.at(-1)!.rev), null, 'older versions were let go');
  });
});

describe('history words', () => {
  it('names who made a version', () => {
    const me = { id: 'ana@example.com', name: 'Ana' };
    assert.equal(whoOf(person(1, 'ana@example.com', at(18, 1)), me), 'Ana');
    assert.equal(whoOf(person(1, 'ben@example.com', at(18, 1)), me), 'ben@example.com');
    assert.equal(whoOf({ ...person(1, 'g_7f3a', at(18, 1)), name: 'Ben' }, me), 'Ben');
    assert.equal(whoOf(person(1, 'g_7f3a', at(18, 1)), me), 'Someone');
    learnNames({ g_9c1d: 'Cleo' });
    assert.equal(whoOf(person(1, 'g_9c1d', at(18, 1)), me), 'Cleo');
    assert.equal(whoOf(agent(1, at(18, 1)), me), 'Agent');
    assert.equal(whoOf({ rev: 1, by: 'system', at: at(18, 1) }, me), 'auto-save');
    assert.equal(versionsLabel(2), '2 versions');
    assert.equal(versionsLabel(1), '1 version');
  });

  it('names who the agent made versions for, unless that is the person looking', () => {
    const me = { id: 'u_ana', name: 'Ana' };
    const forBen = { ...agent(4, at(18, 2)), user: 'u_ben', name: 'Ben Okri' };
    assert.equal(madeFor([forBen], me), 'Ben Okri');
    assert.equal(madeFor([forBen, { ...forBen, rev: 3 }], me), 'Ben Okri');
    assert.equal(madeFor([forBen, { ...forBen, rev: 3, user: 'u_cleo', name: 'Cleo' }], me), null, 'a row of versions made for several people');
    assert.equal(madeFor([{ ...forBen, user: 'u_ana', name: 'Ana' }], me), null);
    assert.equal(madeFor([{ ...person(4, 'u_ben', at(18, 2)), name: 'Ben Okri' }], me), null, 'a person’s own version');
    assert.equal(madeFor([agent(4, at(18, 2))], me), null);
    assert.equal(madeFor([forBen], null), null, 'who is looking is not known yet');
  });

  it('gives no odd name to an owner who never gave one, or to the same person under another id', () => {
    const me = { id: 'owner', name: 'You' };
    assert.equal(askerName('owner', 'You', me), null);
    assert.equal(askerName('owner', 'You', { id: 'g_1', name: 'Guest' }), null);
    assert.equal(askerName('owner', undefined, { id: 'g_1', name: 'Guest' }), null);
    assert.equal(askerName('u_7', 'Ana', { id: 'owner', name: 'Ana' }), null);
    assert.equal(askerName('u_7', ' Ben \n Okri ', me), 'Ben Okri');
    assert.equal(askerName('u_7', 'x'.repeat(200), me)?.length, 80);
  });

  it('labels days relative to today', () => {
    const now = new Date(2026, 10, 18, 15);
    assert.equal(dayLabel(at(18, 9), now), 'Today');
    assert.equal(dayLabel(at(17, 23), now), 'Yesterday');
    assert.equal(dayLabel(at(14, 9), now), new Date(2026, 10, 14).toLocaleDateString(undefined, { weekday: 'long' }));
    assert.equal(dayLabel(new Date(2026, 1, 3).toISOString(), now), new Date(2026, 1, 3).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }));
    assert.match(dayLabel(new Date(2024, 1, 3).toISOString(), now), /2024/);
  });

  it('titles a row by its day and time', () => {
    const now = new Date(2026, 10, 18, 15);
    const time = (when: string) => new Date(when).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    assert.equal(whenLabel(at(18, 9, 4), now), `Today at ${time(at(18, 9, 4))}`);
    assert.equal(whenLabel(at(17, 23), now), `Yesterday at ${time(at(17, 23))}`);
    assert.equal(whenLabel(at(7, 11, 33), now), `${new Date(2026, 10, 7).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} at ${time(at(7, 11, 33))}`);
  });

  it('says what a restore brought back', () => {
    const now = new Date(2026, 10, 18, 15);
    const versions = [{ ...person(5, 'ana', at(18, 12)), restoredFrom: 2 }, person(2, 'ana', at(18, 9)), person(1, 'ana', at(18, 8))];
    assert.match(restoredLabel(versions[0]!, versions, now)!, /^Restored from Today at /);
    assert.equal(restoredLabel({ ...versions[0]!, restoredFrom: 99 }, versions, now), 'Restored from rev 99');
    assert.equal(restoredLabel(versions[1]!, versions, now), null);
  });

  it('say when edits were made offline, and which version came before them', () => {
    const typedOffline: [number, number] = [Date.parse(at(18, 9, 5)), Date.parse(at(18, 9, 40))];
    const versions: DocVersion[] = [person(4, 'ana', at(18, 13)), { ...person(3, 'ana', at(18, 12)), typedOffline }, agent(2, at(18, 8))];
    const said = versions.map(version => offlineLabel(version, versions, 'en-US')?.replace(/[\u2009\u202f]/g, ' '));
    assert.deepEqual(said, [undefined, 'Edited offline Nov 18, 9:05 – 9:40 AM', 'Before offline edits']);
  });
});

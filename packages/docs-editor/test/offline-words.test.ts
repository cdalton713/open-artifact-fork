import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type PillFacts, caughtUpWords, otherPagesWords, pillDetails, pillWords } from '../src/offline/words.ts';
import { servedHere } from '../src/offline/connection.ts';

const KEPT: PillFacts = { face: 'kept', noNetwork: true, waits: true, edited: true, mayComment: false, local: false, deviceFull: false };

describe('the words of the offline mark', () => {
  it('says that edits are kept on this device, shorter where there is less room', () => {
    assert.deepEqual(([0, 1, 2] as const).map(form => pillWords(KEPT, form)), ['Offline · saved on this device', 'Saved here, not online yet', 'Offline']);
    assert.equal(pillWords({ ...KEPT, noNetwork: false }), 'Edits not online yet · saved on this device');
    assert.equal(pillWords({ ...KEPT, waits: false }, 1), 'Saved on this device');
  });
  it('says one can go on editing before anything is typed', () => {
    assert.equal(pillWords({ ...KEPT, waits: false, edited: false }), 'Offline · you can keep editing');
    assert.equal(pillWords({ ...KEPT, waits: false, edited: false, noNetwork: false }), 'Can’t connect · you can keep editing');
    assert.equal(pillWords({ ...KEPT, waits: false, edited: false }, 1), 'Offline');
  });
  it('says that it is read-only to someone who can’t comment either', () => {
    assert.equal(pillWords({ ...KEPT, face: 'reading' }), 'Offline · read-only');
    assert.equal(pillWords({ ...KEPT, face: 'reading', mayComment: true }), 'Offline');
  });
  it('says nothing goes online when the server runs on this device', () => {
    const local = { ...KEPT, noNetwork: false, local: true };
    assert.equal(pillWords(local), 'Can’t connect · saved on this device');
    assert.equal(pillWords({ ...local, face: 'syncing' }), 'Saving…');
    assert.equal(pillWords({ ...local, face: 'synced' }), 'All edits saved');
    for (const face of ['kept', 'syncing', 'synced'] as const) assert.ok(!pillDetails({ ...local, face }).some(line => line.includes('online')));
  });
  it('says with others’ changes that one’s own have arrived', () => {
    const synced = { ...KEPT, face: 'synced' as const };
    const forms = (of: PillFacts | null) => ([0, 1, 2, 3] as const).map(form => caughtUpWords('Changes from Dana', of, form));
    assert.deepEqual(forms(synced), ['Changes from Dana · Your edits saved online', 'Saved online · New changes', 'Saved online', null]);
    assert.deepEqual(forms(null), ['Changes from Dana', 'New changes', 'New changes', null]);
    assert.equal(caughtUpWords('Changes from Dana', { ...synced, local: true }, 0), 'Changes from Dana · All edits saved');
  });
  it('explains what becomes of the edits', () => {
    assert.deepEqual(pillDetails(KEPT), ['You can close this doc. Others will see your edits once it’s open on this device with a connection.', 'You may need a connection to open this doc again.']);
    assert.equal(pillDetails({ ...KEPT, noNetwork: false }).length, 3);
    assert.match(pillDetails({ ...KEPT, face: 'unkept', deviceFull: true })[0]!, /^This device is full/);
  });
  it('says what to do about edits another page keeps', () => {
    assert.match(otherPagesWords('stuck', false), /Close it to save them online\.$/);
    assert.match(otherPagesWords('stuck', true), /Close it to save them\.$/);
    assert.equal(otherPagesWords('unshown', true), otherPagesWords('unshown', false));
  });
});

describe('a server on this device', () => {
  it('is known by its address', () => {
    for (const host of ['localhost', 'a1.localhost', '127.0.0.1', '[::1]']) assert.equal(servedHere(host), true, host);
    for (const host of ['docs.example.com', '192.168.1.4', 'localhost.example.com', '']) assert.equal(servedHere(host), false, host);
  });
});

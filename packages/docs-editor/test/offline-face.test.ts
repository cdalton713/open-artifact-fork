import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Link, type LinkFacts, LINK_UP, nextLink, nextOtherPages, NO_OTHER_PAGES } from '../src/offline/face.ts';

const UP: LinkFacts = { noNetwork: false, down: false, waits: false, waitsSince: null, kept: true, mayEdit: true, trouble: false };

/** The faces over time: each entry is the seconds that passed and what is known then. */
function faces(steps: ReadonlyArray<[number, Partial<LinkFacts>]>): Array<Link['face']> {
  let link = LINK_UP;
  let now = 100_000;
  return steps.map(([seconds, facts]) => {
    now += seconds * 1000;
    link = nextLink(link, { ...UP, ...facts }, now);
    return link.face;
  });
}

describe('what the page says while its server can’t be reached', () => {
  it('says nothing about a break of under three seconds', () => {
    assert.deepEqual(faces([[0, { down: true }], [2.9, { down: true }], [0.1, {}]]), [null, null, null]);
  });
  it('says edits are kept, then on their way, then saved, and goes away', () => {
    const waits = { waits: true, waitsSince: 100_000 };
    assert.deepEqual(faces([[0, { down: true }], [3, { down: true, ...waits }], [60, { down: true, ...waits }], [1, waits], [0.5, {}], [0.5, {}], [119.9, {}], [0.1, {}]]), [null, 'kept', 'kept', 'syncing', 'syncing', 'synced', 'synced', null]);
  });
  it('goes away at once when nothing was typed', () => {
    assert.deepEqual(faces([[0, { down: true }], [3, { down: true }], [5, {}]]), [null, 'kept', null]);
  });
  it('says so at once when nothing typed can be kept and the device has no network', () => {
    assert.deepEqual(faces([[0, { down: true, noNetwork: true, kept: false, waits: true, waitsSince: 100_000 }]]), ['unkept']);
  });
  it('says a reader sees no new changes', () => {
    assert.deepEqual(faces([[0, { down: true, mayEdit: false }], [3, { down: true, mayEdit: false }], [1, { mayEdit: false }]]), [null, 'reading', null]);
  });
  it('says a slow save is on its way, and later that it isn’t getting through', () => {
    const waits = { waits: true, waitsSince: 100_000 };
    assert.deepEqual(faces([[3.9, waits], [0.1, waits], [11, waits], [1, waits], [1, {}]]), [null, 'syncing', 'kept', 'kept', 'synced']);
  });
  it('leaves a trouble of its own to its banner', () => {
    assert.deepEqual(faces([[0, { down: true }], [3, { down: true }], [1, { down: true, trouble: true }]]), [null, 'kept', null]);
  });
  it('says of edits kept nowhere only that they have arrived', () => {
    const waits = { waits: true, waitsSince: 100_000, kept: false };
    assert.deepEqual(faces([[0, { down: true, ...waits }], [3, { down: true, ...waits }], [1, waits], [2, waits], [1, {}]]), [null, 'unkept', null, null, 'synced']);
  });
  it('says nothing more of edits kept nowhere that were typed after it said saved', () => {
    const cut = { down: true, waits: true, waitsSince: 100_000 };
    const typed = { waits: true, waitsSince: 105_000, kept: false };
    assert.deepEqual(faces([[0, cut], [3, cut], [1, {}], [1, {}], [1, typed], [1, {}], [5, {}]]), [null, 'kept', 'synced', 'synced', null, null, null]);
  });
  it('says the same of edits typed soon after, for two minutes from the first', () => {
    const cut = { down: true, waits: true, waitsSince: 100_000 };
    const typed = { waits: true, waitsSince: 164_000 };
    assert.deepEqual(
      faces([[0, cut], [3, cut], [0.5, {}], [0.5, {}], [60, typed], [0.5, {}], [0.5, {}], [58.9, {}], [0.1, {}]]),
      [null, 'kept', 'syncing', 'synced', 'syncing', 'syncing', 'synced', 'synced', null],
    );
  });
  it('remembers for half a minute that the device had no network', () => {
    let link = nextLink(LINK_UP, { ...UP, down: true, noNetwork: true }, 1000);
    link = nextLink(link, { ...UP, down: true }, 20_000);
    assert.equal(link.noNetwork, true);
    assert.equal(nextLink(link, { ...UP, down: true }, 31_000).noNetwork, false);
    assert.equal(nextLink(link, UP, 21_000).noNetwork, false);
  });
});

describe('what the page says of edits another open page keeps', () => {
  /** What it says over time: each entry is the seconds that passed, the edits that wait there, and how this page is then. */
  function says(steps: ReadonlyArray<[number, string[], { cutOff?: boolean; inView?: boolean }?]>) {
    let others = NO_OTHER_PAGES;
    let now = 100_000;
    return steps.map(([seconds, edits, { cutOff = false, inView = true } = {}]) => {
      now += seconds * 1000;
      others = nextOtherPages(others, { edits, cutOff, inView }, now);
      return others.says;
    });
  }
  const CUT = { cutOff: true };

  it('says they aren’t shown here once a person has looked at the page for four seconds without its server', () => {
    assert.deepEqual(says([[0, ['a 1'], CUT], [3.9, ['a 1', 'a 2'], CUT], [0.1, ['a 2'], CUT], [1, ['a 2']]]), [null, null, 'unshown', null]);
    assert.deepEqual(says([[0, ['a 1'], CUT], [5, ['a 1'], { cutOff: true, inView: false }], [1, ['a 1'], CUT], [4, ['a 1'], CUT], [2, [], CUT]]), [null, null, null, 'unshown', null]);
  });
  it('says one of them isn’t getting through 45 seconds after this page could reach the server', () => {
    assert.deepEqual(says([[0, ['a 1'], CUT], [60, ['a 1']], [44, ['a 1']], [1, ['a 1']], [2, []]]), [null, null, null, 'stuck', null]);
  });
  it('says nothing of edits that keep arriving', () => {
    assert.deepEqual(says([[0, ['a 1']], [30, ['a 2']], [30, ['a 3']], [30, ['a 4']]]), [null, null, null, null]);
  });
});

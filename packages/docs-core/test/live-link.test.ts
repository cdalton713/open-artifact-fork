import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artifactHref, artifactLink, parseMarkdown, safeHref, sameButForSize, withLive } from '../src/index.ts';

const ID = 'art_0123456789ab';
const LINK = `open-artifacts://artifact/${ID}`;
const HERE = 'http://localhost:4911';

test('a link names an artifact by its address, or by its page on this computer or this site', () => {
  assert.deepEqual(artifactLink(LINK), { id: ID, hash: '', live: null });
  assert.deepEqual(artifactLink(`open-artifact://artifact/${ID}#slide-2`), { id: ID, hash: '#slide-2', live: null });
  assert.deepEqual(artifactLink(`${HERE}/a/${ID}?live=1`, HERE), { id: ID, hash: '', live: [0, 0] });
  assert.deepEqual(artifactLink(`/a/${ID}?live=1#`, HERE), { id: ID, hash: '', live: [0, 0] });
  assert.equal(artifactLink(`http://127.0.0.1:7000/a/${ID}`, HERE)?.id, ID, 'another port of this computer');
  assert.equal(artifactLink(`https://example.com/a/${ID}/`, 'https://example.com')?.id, ID);
  for (const other of [
    `https://example.com/a/${ID}`, `http://127.0.0.1:7000/a/${ID}/copy`, `http://me@localhost:4911/a/${ID}`, 'open-artifacts://type/slides', 'open-artifacts://artifact/slides',
    `${LINK}/more`, `${LINK}#a b`, `${LINK}#view/2`, `${LINK}#${'a'.repeat(129)}`, 'https://example.com', '#top', '', null, 4,
  ]) assert.equal(artifactLink(other, HERE), null, String(other));
  assert.equal(artifactLink(`${HERE}/a/${ID}`), null, 'a page needs to know where it is itself');
  assert.equal(artifactLink(`http://localhost:4911/a/${ID}`, 'https://example.com'), null, 'a site shows nothing of the reader’s computer');
});

test('the query says whether the artifact shows in the page, and how big', () => {
  const live = (query: string) => artifactLink(`${LINK}?${query}`)?.live;
  assert.deepEqual(live('live=1'), [0, 0]);
  assert.deepEqual(live('live=480x320'), [480, 320]);
  assert.deepEqual(live('live=0x640'), [0, 640]);
  assert.deepEqual(live('tab=2&live=480x320'), [480, 320]);
  for (const odd of ['live', 'live=', 'live=yes', 'live=480', 'live=48000x2', 'live=-1x2']) assert.deepEqual(live(odd), [0, 0], odd);
  assert.equal(live('alive=1'), null);
});

test('turning it on and off changes that part of the address only', () => {
  assert.equal(withLive(LINK, [0, 0]), `${LINK}?live=1`);
  assert.equal(withLive(`${LINK}#slide-2`, [0, 0]), `${LINK}?live=1#slide-2`);
  assert.equal(withLive(`${LINK}?live=1#slide-2`, [480, 0]), `${LINK}?live=480x0#slide-2`);
  assert.equal(withLive(`/a/${ID}?live=480x320&tab=a%20b`, [0, 0]), `/a/${ID}?live=1&tab=a%20b`);
  assert.equal(withLive(`/a/${ID}?tab=a%20b&live=480x320&live=1`, null), `/a/${ID}?tab=a%20b`);
  assert.equal(withLive(`${LINK}?live=1#slide-2`, null), `${LINK}#slide-2`);
});

test('addresses that differ in size only are the same', () => {
  assert.ok(sameButForSize(`${LINK}?live=1`, `${LINK}?live=480x320`));
  assert.ok(sameButForSize(LINK, LINK));
  assert.ok(!sameButForSize(LINK, `${LINK}?live=1`));
  assert.ok(!sameButForSize(`${LINK}?live=1#a`, `${LINK}?live=1#b`));
});

test('a file gets the artifact’s address alone', () => {
  assert.equal(artifactHref(`${LINK}?live=480x320#slide-2`), `${LINK}#slide-2`);
  assert.equal(safeHref(`${LINK}?live=1`), LINK);
  assert.equal(safeHref(`https://example.com/a/${ID}?live=1`), `https://example.com/a/${ID}`);
  assert.equal(safeHref('https://example.com/?live=1'), 'https://example.com/?live=1');
  assert.equal(safeHref('open-artifacts://type/slides'), undefined);
});

test('Markdown reads such a link in words or between angle brackets', () => {
  let next = 1;
  const linkOf = (markdown: string) => parseMarkdown(markdown, { take: () => `e1.${next++}` }, {})[0];
  assert.match(JSON.stringify(linkOf(`[Q3 deck](${LINK}?live=1#slide-2)`)), new RegExp(`"link":"${LINK}\\?live=1#slide-2"`));
  assert.match(JSON.stringify(linkOf(`<${LINK}?live=1>`)), new RegExp(`"link":"${LINK}\\?live=1"`));
});

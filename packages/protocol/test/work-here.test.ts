import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, hereOrigin, USUAL_HERE, withoutWorkHere, withWorkHere, workHereOf, workLocalAddress } from '../src/index.ts';

const HERE = { origin: 'http://127.0.0.1:4800', key: 'k_e-y1' };

test('only a daemon on this computer is taken: plain http, a loopback name, a port, nothing after it', () => {
  for (const ok of ['http://127.0.0.1:4800', 'http://localhost:4801', 'http://[::1]:4800']) assert.equal(hereOrigin(ok), ok);
  const others = [null, undefined, '', 'nonsense', 'https://127.0.0.1:4800', 'http://127.0.0.1', 'http://127.0.0.1:4800/', 'http://127.0.0.1:4800/a', 'http://127.0.0.1.example.com:4800', 'http://localhost.example.com:80', 'http://me@127.0.0.1:4800', 'http://10.0.0.2:4800', 'http://sheets.type.localhost:4800', 'javascript:alert(1)'];
  for (const other of others) assert.equal(hereOrigin(other), null, String(other));
});

test('the way back goes on a site’s address, is read there, and comes off it with everything else left as it was', () => {
  const site = 'https://team.example/a/art_1?panel=share#s=2';
  const sent = withWorkHere(site, HERE);
  assert.deepEqual(workHereOf(new URL(sent).search), HERE);
  assert.equal(withoutWorkHere(sent), site);
  assert.equal(withoutWorkHere('https://team.example/a/art_1?a=%20b'), 'https://team.example/a/art_1?a=%20b');
  assert.equal(workHereOf('?open_artifacts_here=https%3A%2F%2Fevil.example'), null);
  assert.equal(workHereOf(''), null);
  // A key that no daemon wrote is as good as none.
  assert.deepEqual(workHereOf('?open_artifacts_here=http%3A%2F%2F127.0.0.1%3A4800&open_artifacts_here_key=%22%3E'), { origin: HERE.origin, key: '' });
});

test('back on the computer: the artifact’s own address there, with the key when there is one, at the same place', () => {
  assert.equal(workLocalAddress('art_1', HERE, '#s=2'), 'http://127.0.0.1:4800/a/art_1?open_artifacts_work=local&open_artifacts_here_key=k_e-y1#s=2');
  assert.equal(workLocalAddress('art_1', { ...HERE, key: '' }), 'http://127.0.0.1:4800/a/art_1?open_artifacts_work=local');
});

test('where a daemon usually is: the port of the default settings on this computer, with no key, so that it asks', () => {
  assert.equal(hereOrigin(USUAL_HERE.origin), USUAL_HERE.origin);
  assert.equal(new URL(USUAL_HERE.origin).port, String(DEFAULT_SETTINGS.serverPort));
  assert.equal(new URL(workLocalAddress('art_1', USUAL_HERE)).search, '?open_artifacts_work=local');
});

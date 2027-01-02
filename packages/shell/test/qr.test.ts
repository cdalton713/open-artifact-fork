import assert from 'node:assert/strict';
import { it } from 'node:test';
import { qrPath } from '../src/lib/qr.ts';

/** The dark modules of a path `qrPath` drew, as `x,y`. */
const darkOf = (d: string): Set<string> => new Set([...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`));

// #196: the Share panel's "this network" card shows an invitation as a QR code, drawn here.
it('draws an invitation as a QR code with its finder patterns inside a quiet border', () => {
  const code = qrPath('http://192.168.1.20:7777/s/AbCdEf0123456789#play-phone');
  assert.ok(code);
  const dark = darkOf(code.d);
  assert.match(code.d, /^(?:M\d+ \d+h1v1h-1z)+$/, 'only module squares');
  // A 2-module border, then a 7×7 finder in three corners: its ring dark, the ring inside it light, its centre dark.
  const inner = code.size - 4;
  for (const [ox, oy] of [[2, 2], [2 + inner - 7, 2], [2, 2 + inner - 7]]) {
    for (let i = 0; i < 7; i += 1) {
      for (const [x, y] of [[ox! + i, oy!], [ox! + i, oy! + 6], [ox!, oy! + i], [ox! + 6, oy! + i]]) assert.ok(dark.has(`${x},${y}`), `finder ring at ${x},${y}`);
    }
    assert.ok(!dark.has(`${ox! + 1},${oy! + 1}`), 'light ring');
    assert.ok(dark.has(`${ox! + 3},${oy! + 3}`), 'dark centre');
  }
  for (let i = 0; i < code.size; i += 1) assert.ok(!dark.has(`${i},0`) && !dark.has(`0,${i}`), 'quiet border');
  assert.notEqual(qrPath('http://192.168.1.20:7777/s/AbCdEf0123456789#play-main')!.d, code.d, 'another address, another code');
});

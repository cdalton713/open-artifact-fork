import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { connectInbox, createInboxQueue, fitsEmbedInbox } from '../src/lib/embed-inbox.ts';

describe('embed inbox', () => {
  it('budgets the state and edits but transfers frame pixels separately', () => {
    assert.equal(fitsEmbedInbox({ x: 'x'.repeat(32733) }), true);
    assert.equal(fitsEmbedInbox({ x: 'x'.repeat(32734) }), false);
    const pixels = new ArrayBuffer(256 * 256 * 4);
    assert.equal(fitsEmbedInbox({ kind: 'shot', width: 256, height: 256, pixels }), true);
    assert.equal(fitsEmbedInbox({ kind: 'show', pixels }), false);
    assert.equal(fitsEmbedInbox({ kind: 'show', id: { text: 'n' } }), false);
    assert.equal(fitsEmbedInbox({ kind: 'change', edits: ' '.repeat(24576), nth: 1 }), true);
  });

  it('bounds saves and coalesces requests independently without delaying key presses', () => {
    const ids: number[] = [];
    const inbox = createInboxQueue(packet => ids.push(Number(packet.id)), () => assert.fail());
    for (let id = 0; id < 9; id++) inbox.receive({ boardEmbed: 'save', id });
    for (let id = 10; id <= 12; id++) inbox.receive({ kind: 'change', id });
    for (let id = 20; id <= 22; id++) inbox.receive({ kind: 'show', id });
    inbox.receive({ kind: 'key', key: 'Escape', id: 30 });
    assert.deepEqual(ids, [0, 1, 2, 3, 4, 10, 20, 30]);
    inbox.handled('show');
    inbox.handled('change');
    inbox.handled('save');
    inbox.handled('save');
    assert.deepEqual(ids.slice(8), [22, 12, 8]);
  });

  it('stops once at the rate limit and drops all queued work', () => {
    let errors = 0;
    let seen = 0;
    const inbox = createInboxQueue(() => { seen++; }, () => { errors++; });
    for (let id = 0; id < 2000; id++) inbox.receive({ kind: 'echo', n: id }, 10);
    inbox.receive({ kind: 'show', id: 'n' }, 1010);
    inbox.receive({ kind: 'show', id: 'm' }, 1010);
    assert.equal(errors, 0);
    for (let id = 0; id < 2002; id++) inbox.receive({ kind: 'echo', n: id }, 1011);
    inbox.handled('show');
    inbox.receive({ kind: 'show' }, 5000);
    assert.equal(seen, 3999);
    assert.equal(errors, 1);
  });

  it('delivers signals both ways and transfers a screenshot if workers are blocked', { timeout: 1500 }, async () => {
    const { port1, port2 } = new MessageChannel();
    let takeShot!: (pixels: ArrayBuffer) => void;
    const shot = new Promise<ArrayBuffer>(resolve => { takeShot = resolve; });
    const inbox = connectInbox(port1, () => { throw new Error('disabled'); }, event => {
      if (event.data.kind === 'shot') takeShot(event.data.pixels);
    }, () => assert.fail());
    try {
      const pixels = Uint8Array.of(1, 2, 3, 4).buffer;
      port2.onmessage = event => {
        assert.deepEqual(event.data, { ping: 1 });
        port2.postMessage({ kind: 'shot', pixels }, [pixels]);
      };
      inbox.postMessage({ ping: 1 });
      assert.deepEqual(new Uint8Array(await shot), Uint8Array.of(1, 2, 3, 4));
      assert.equal(pixels.byteLength, 0);
    } finally {
      inbox.close();
      port2.close();
    }
  });
});

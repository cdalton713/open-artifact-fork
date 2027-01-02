/**
 * What an editor's media buttons offer: a kind's source answers or not, a transcript source that gives no times lays
 * no captions, and a file is made again with the source only when a source made it (`maker: 'source'`) and one answers
 * now (for a voice, the very source that recorded it); a file the agent's app made, or one nobody knows about, goes to
 * the agent. The lookup reads limits once in a
 * while and keeps each provenance record it read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MediaKindOffer, MediaOffers, MediaProvenance } from '@openartifactsai/protocol';
import { createMediaLookup, mediaKindAvailable, remakeRoute, remakeSource, transcriptTimed } from '../src/media.ts';

const offer = (extra: Partial<MediaKindOffer> = {}): MediaKindOffer => ({ source: 'Fixture', name: 'fix', remote: false, available: true, hour: { calls: 0, limit: 0 }, ...extra });
const offers = (kinds: Partial<Record<'speech' | 'transcript' | 'image', MediaKindOffer | null>>): MediaOffers => ({ speech: null, transcript: null, image: null, music: null, sfx: null, video: null, setup: 'Settings → Models', ...kinds });
const record = (maker: 'source' | 'app', kind: 'image' | 'speech' = 'image'): MediaProvenance => ({ kind, source: 'Fixture', name: 'fix', request: { prompt: 'a dot' }, by: 'agent', maker, at: '2026-12-20T00:00:00Z' });

test('a kind is available only when its source answers now', () => {
  assert.equal(mediaKindAvailable(offers({ image: offer() }), 'image'), true);
  assert.equal(mediaKindAvailable(offers({ image: offer({ available: false, reason: 'no key' }) }), 'image'), false);
  assert.equal(mediaKindAvailable(offers({}), 'image'), false, 'no source set up');
  assert.equal(mediaKindAvailable(null, 'image'), false, 'no media capability (a guest, an older host)');
});

test('captions from a transcript need a source that gives times', () => {
  assert.equal(transcriptTimed(offers({ transcript: offer({ transcript: { words: true } }) })), true, 'sentence times by default');
  assert.equal(transcriptTimed(offers({ transcript: offer({ transcript: { segments: true } }) })), true);
  assert.equal(transcriptTimed(offers({ transcript: offer({ transcript: { segments: false } }) })), false, 'the text alone: no captions');
  assert.equal(transcriptTimed(offers({ transcript: offer({ available: false }) })), false);
  assert.equal(transcriptTimed(offers({})), false);
});

test('made again with the source only when a source made it and one answers now; else by the agent', () => {
  const live = offers({ image: offer(), speech: offer() });
  assert.equal(remakeRoute(record('source'), live, true), 'source');
  assert.equal(remakeRoute(record('source'), live, false), 'source', 'no agent needed');
  assert.equal(remakeRoute(record('source', 'speech'), live, true), 'source');
  // The agent's app made it with its own tool: never the person's paid source.
  assert.equal(remakeRoute(record('app'), live, true), 'agent');
  assert.equal(remakeRoute(record('app'), live, false), null, 'no agent to ask: nothing offered');
  // Nobody knows how it was made.
  assert.equal(remakeRoute(null, live, true), 'agent');
  assert.equal(remakeRoute(null, live, false), null);
  // A source made it, but none answers now (taken away, no key): the agent.
  assert.equal(remakeRoute(record('source'), offers({}), true), 'agent');
  assert.equal(remakeRoute(record('source'), offers({ image: offer({ available: false }) }), false), null);
});

test('a voice is recorded again only by the source that recorded it; a picture by the source there is now, named', () => {
  // The person changed their speech source since the clip was recorded: the agent records it again, never another voice.
  const changed = offers({ speech: offer({ source: 'Other voices', name: 'other' }), image: offer({ source: 'Other pictures', name: 'other' }) });
  assert.equal(remakeRoute(record('source', 'speech'), changed, true), 'agent');
  assert.equal(remakeRoute(record('source', 'speech'), changed, false), null, 'no agent to ask: nothing offered');
  assert.deepEqual(remakeSource(record('source', 'speech'), changed), { label: 'Other voices', same: false });
  // A picture: the source the person has now makes it, and the dialog says which.
  assert.equal(remakeRoute(record('source'), changed, true), 'source');
  assert.deepEqual(remakeSource(record('source'), changed), { label: 'Other pictures', same: false });
  // The same source, under a new label: still the same (the name is what counts).
  const relabelled = offers({ speech: offer({ source: 'Fixture 2' }) });
  assert.equal(remakeRoute(record('source', 'speech'), relabelled, true), 'source');
  assert.deepEqual(remakeSource(record('source', 'speech'), relabelled), { label: 'Fixture 2', same: true });
  // None answers now.
  assert.equal(remakeSource(record('source'), offers({ image: offer({ available: false }) })), null);
  assert.equal(remakeSource(record('source'), null), null);
});

test('the lookup reads limits once in a while and keeps provenance, never a failure', async () => {
  let limits = 0;
  const asked: string[] = [];
  let fail = true;
  const lookup = createMediaLookup(
    {
      async limits() {
        limits += 1;
        return offers({ image: offer() });
      },
      async provenance(ref) {
        asked.push(ref);
        if (fail) throw Object.assign(new Error('down'), { code: 'upstream_error' });
        return record('source');
      },
    },
    60_000,
  );
  assert.equal(mediaKindAvailable(await lookup.offers(), 'image'), true);
  await lookup.offers();
  assert.equal(limits, 1, 'read once while fresh');
  assert.equal(await lookup.provenance('/_blob/a'), null, 'a failure reads as unknown');
  fail = false;
  assert.equal((await lookup.provenance('/_blob/a'))?.maker, 'source', 'and is asked again');
  await lookup.provenance('/_blob/a');
  assert.deepEqual(asked, ['/_blob/a', '/_blob/a'], 'kept once read');
  lookup.forget();
  await lookup.offers();
  assert.equal(limits, 2);
  const none = createMediaLookup(null);
  assert.equal(await none.offers(), null);
  assert.equal(await none.provenance('/_blob/a'), null);
});

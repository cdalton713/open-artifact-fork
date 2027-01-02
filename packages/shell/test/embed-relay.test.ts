/**
 * The Shell's embed channel (`embed-relay.ts`): when it is open, the embedding page's input on to the page frame (now
 * and after each load), and the page frame's height and messages back to the embedding page's origin, held until an
 * `embed_input` named it.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_EMBED_EMIT_BYTES } from '@openartifactsai/protocol';
import { MAX_HELD_EMITS, createEmbedRelay, embedChannelOpen, isBoardCard, parentOnOwnOrigin } from '../src/shell/embed-relay.ts';

const EMBEDDER = 'http://art-a.frame.localhost:4801';

function relay() {
  const parent: Array<{ message: unknown; origin: string }> = [];
  const page: unknown[] = [];
  const embed = createEmbedRelay({
    toParent: (message, origin) => void parent.push({ message, origin }),
    toPage: (message) => void page.push(message),
  });
  return { embed, parent, page };
}

describe('the embed channel', () => {
  it('opens only in a framed Shell with open_artifacts_embed=1, no view ticket, and an artifact of this computer', () => {
    const address = 'http://127.0.0.1:4801/a/art_b?toolbar=0&ask=0&open_artifacts_embed=1#totals';
    assert.equal(embedChannelOpen(address, true, false, false), true);
    assert.equal(embedChannelOpen(address, false, false, false), false, 'not framed');
    assert.equal(embedChannelOpen(address, true, true, false), false, 'a view ticket: the host is the adapter');
    assert.equal(embedChannelOpen(address, true, false, true), false, 'a site’s artifact');
    assert.equal(embedChannelOpen('http://127.0.0.1:4801/a/art_b?toolbar=0', true, false, false), false);
    assert.equal(embedChannelOpen('http://127.0.0.1:4801/a/art_b?open_artifacts_embed=true', true, false, false), false, 'only 1');
  });

  it('opens in a site’s Shell only when its parent is on its own origin (the site’s Shell that draws it)', () => {
    const address = 'https://app.example.test/a/art_b?toolbar=0&ask=0&open_artifacts_embed=1#totals';
    assert.equal(embedChannelOpen(address, true, false, true, true), true);
    assert.equal(embedChannelOpen(address, true, false, true, false), false, 'another origin frames it');
    assert.equal(embedChannelOpen(address, false, false, true, true), false, 'not framed');
    assert.equal(embedChannelOpen('https://app.example.test/a/art_b?toolbar=0', true, false, true, true), false, 'not an embed');
  });

  it('tells a parent on the Shell’s own origin from any other', () => {
    const ORIGIN = 'https://app.example.test';
    const readable = (href: string) => ({ location: { href } });
    const unreadable = {
      get location(): never {
        throw new Error('SecurityError: a cross-origin frame');
      },
    };
    const framed = (parent: unknown, ancestorOrigins?: string[]) => ({ location: { origin: ORIGIN, ...(ancestorOrigins ? { ancestorOrigins } : {}) }, parent });
    assert.equal(parentOnOwnOrigin(framed(unreadable, [ORIGIN])), true, 'the browser names it');
    assert.equal(parentOnOwnOrigin(framed(readable(`${ORIGIN}/a/art_a`))), true, 'no ancestorOrigins: its address can be read');
    assert.equal(
      parentOnOwnOrigin(framed(readable(`${ORIGIN}/a/art_a`), ['null'])),
      true,
      'a frame with referrerpolicy="no-referrer" hides the parent’s origin there',
    );
    assert.equal(parentOnOwnOrigin(framed(unreadable, ['null'])), false);
    assert.equal(parentOnOwnOrigin(framed(unreadable, ['https://portal.example'])), false, 'a portal');
    assert.equal(parentOnOwnOrigin(framed(unreadable)), false);
    assert.equal(parentOnOwnOrigin(framed(readable('about:blank'))), false);
    const top: { location: { origin: string }; parent: unknown } = { location: { origin: ORIGIN }, parent: null };
    top.parent = top;
    assert.equal(parentOnOwnOrigin(top), false, 'not framed');
  });

  it('tells the live card of a board, here and on a site, from a portal that frames the artifact', () => {
    const at = (card?: string) => `https://app.example.test/a/art_b?toolbar=0${card ? `&open_artifacts_card=${card}` : ''}`;
    const PORTAL = 'https://portal.example';
    assert.deepEqual(['read', 'edit', 'view', undefined].map((card) => isBoardCard(at(card), undefined)), [true, true, false, false]);
    assert.equal(isBoardCard(at('read'), 'https://app.example.test', []), true, 'a site without portals');
    assert.equal(isBoardCard(at('read'), 'https://app.example.test', [PORTAL]), true);
    assert.equal(isBoardCard(at('read'), PORTAL, [PORTAL]), false);
    assert.equal(isBoardCard(at('read'), undefined, [PORTAL]), false, 'the browser does not name the parent');
  });

  it('holds the word on a missing part until the embedding page is known', () => {
    const { embed, parent } = relay();
    embed.fromPage({ openArtifacts: 'embed_part', found: false });
    assert.equal(parent.length, 0);
    embed.input({ openArtifacts: 'embed_input', input: null }, EMBEDDER);
    embed.fromPage({ openArtifacts: 'embed_part', found: true });
    assert.deepEqual(parent, [
      { message: { openArtifacts: 'embed_part', found: false }, origin: EMBEDDER },
      { message: { openArtifacts: 'embed_part', found: true }, origin: EMBEDDER },
    ]);
  });

  it('passes the input to the page frame now and after each load, and only an embed_input', () => {
    const { embed, page } = relay();
    embed.pageLoaded();
    assert.equal(page.length, 0, 'no input yet: nothing');
    assert.equal(embed.input({ openArtifacts: 'embed_input', input: { region: 'EU' } }, EMBEDDER), true);
    assert.deepEqual(page, [{ openArtifacts: 'embed_input', input: { region: 'EU' } }]);
    embed.pageLoaded();
    assert.deepEqual(page.at(-1), { openArtifacts: 'embed_input', input: { region: 'EU' } });
    assert.equal(embed.input({ openArtifacts: 'embed_input', input: null }, EMBEDDER), true);
    embed.pageLoaded();
    assert.deepEqual(page.slice(-2), [{ openArtifacts: 'embed_input', input: null }, { openArtifacts: 'embed_input', input: null }], 'a null input is an input');
    assert.equal(embed.input({ openArtifacts: 'host_hello', caps: {} }, EMBEDDER), false);
    assert.equal(embed.input({ openArtifacts: 'embed_input', input: () => 1 }, EMBEDDER), false, 'not JSON');
    assert.equal(page.length, 4);
  });

  it('holds the last height and the first messages until the embedding page is known, then sends them there', () => {
    const { embed, parent } = relay();
    assert.equal(embed.fromPage({ openArtifacts: 'embed_size', height: 300 }), true);
    assert.equal(embed.fromPage({ openArtifacts: 'embed_size', height: 640 }), true);
    for (let i = 0; i < MAX_HELD_EMITS + 5; i++) embed.fromPage({ openArtifacts: 'embed_emit', data: { i } });
    assert.equal(parent.length, 0, 'nobody to send to yet');
    embed.input({ openArtifacts: 'embed_input', input: null }, EMBEDDER);
    assert.deepEqual(parent[0], { message: { openArtifacts: 'embed_size', height: 640 }, origin: EMBEDDER });
    assert.equal(parent.length, 1 + MAX_HELD_EMITS);
    assert.deepEqual(parent.slice(1).map((sent) => sent.message), Array.from({ length: MAX_HELD_EMITS }, (_, i) => ({ openArtifacts: 'embed_emit', data: { i } })));
    assert.ok(parent.every((sent) => sent.origin === EMBEDDER));
    // Known now: straight there, and nothing held is sent twice.
    embed.fromPage({ openArtifacts: 'embed_size', height: null });
    embed.fromPage({ openArtifact: 'embed_emit', data: 'done' });
    embed.input({ openArtifacts: 'embed_input', input: 1 }, EMBEDDER);
    assert.deepEqual(parent.slice(1 + MAX_HELD_EMITS).map((sent) => sent.message), [{ openArtifacts: 'embed_size', height: null }, { openArtifacts: 'embed_emit', data: 'done' }]);
  });

  it('drops what the page frame sends out of bounds, and never names an opaque origin', () => {
    const { embed, parent, page } = relay();
    assert.equal(embed.fromPage({ openArtifacts: 'embed_size', height: -4 }), false);
    assert.equal(embed.fromPage({ openArtifacts: 'embed_size', height: 1e9 }), false);
    assert.equal(embed.fromPage({ openArtifacts: 'embed_emit', data: 'x'.repeat(MAX_EMBED_EMIT_BYTES) }), false);
    assert.equal(embed.fromPage({ openArtifacts: 'chrome_report', report: {} }), false);
    assert.equal(embed.input({ openArtifacts: 'embed_input', input: 1 }, 'null'), false);
    embed.fromPage({ openArtifacts: 'embed_size', height: 12 });
    assert.deepEqual(parent, []);
    assert.deepEqual(page, []);
  });
});

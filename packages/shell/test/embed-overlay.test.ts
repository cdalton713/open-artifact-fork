/**
 * A site's Shell drawing the artifacts a page shows in its elements over the page (`embed-overlay.ts`): the framed
 * Shell's address, the boxes moved into the overlay layer, the shield that keeps the pointer from an embed too small
 * or not yet settled, the scroll proxy's sums, and the messages between the inner shell, the Shell and each framed
 * Shell (with a view and windows of the test's own: there is no browser here).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_EMBEDS, embedEventOf, type EmbedEvent, type EmbedRect } from '@openartifactsai/protocol';
import {
  EMBED_MIN_HEIGHT,
  EMBED_MIN_WIDTH,
  EMBED_SCROLL_MIDDLE,
  EMBED_SCROLL_RECENTER,
  EMBED_SETTLE_MS,
  UNSETTLED,
  createEmbedOverlays,
  embedFrameAddress,
  embedKind,
  embedLayout,
  embedOpenAddress,
  embedPointer,
  intersectRect,
  scrollFar,
  scrollStep,
  settleAt,
  type EmbedAt,
  type EmbedDrawing,
  type OverlayClock,
  type OverlayView,
} from '../src/shell/embed-overlay.ts';
import { createOverlayView } from '../src/shell/embed-overlay-view.ts';

const APP = 'https://app.example.test';
const OWN = 'art_0000000000';
const B = 'art_bbbbbbbbbb';
const C = 'art_cccccccccc';
const KEY = 'k3y_abcdEFGH-1';

const rect = (x: number, y: number, width: number, height: number): EmbedRect => ({ x, y, width, height });

describe('embed overlay: addresses and words', () => {
  it('builds the framed Shell’s address from checked parts: no bar, no Ask, the embed channel, view-only unless editable', () => {
    assert.equal(
      embedFrameAddress(APP, B, { part: '#totals' }, false, null),
      `${APP}/a/${B}?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read#totals`,
    );
    assert.equal(embedFrameAddress(APP, B, { part: '' }, true, OWN), `${APP}/a/${B}?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_host=${OWN}`);
    const deep = new URL(embedFrameAddress(APP, B, { part: '#/orders/7', path: 'guide/a b.html?x=1&y=2' }, true, null));
    assert.deepEqual([deep.searchParams.get('path'), deep.searchParams.has('y'), deep.hash], ['guide/a b.html?x=1&y=2', false, '#/orders/7']);
    // The id is a path segment, whatever it holds; the origin is the Shell's own, never another.
    assert.equal(new URL(embedFrameAddress(APP, '../x?y#z', { part: '' }, true, null)).pathname, '/a/..%2Fx%3Fy%23z');
    assert.equal(new URL(embedFrameAddress(APP, B, { part: '' }, true, null)).origin, APP);
  });

  it('opens the artifact’s own Shell at the part in a new tab', () => {
    assert.equal(embedOpenAddress(APP, B, { part: '#slide-3' }), `${APP}/a/${B}#slide-3`);
    assert.equal(embedOpenAddress(APP, B, { part: '' }), `${APP}/a/${B}`);
    assert.equal(embedOpenAddress(APP, B, { part: '#setup', path: 'guide.html' }), `${APP}/a/${B}?path=guide.html#setup`);
  });

  it('names the kind as the page does on this computer', () => {
    assert.equal(embedKind('data'), 'Dashboard');
    assert.equal(embedKind('slides'), 'Deck');
    assert.equal(embedKind('design-system'), 'Design system');
    assert.equal(embedKind('whiteboard'), 'Board');
    assert.equal(embedKind('motion'), 'Film');
    assert.equal(embedKind('unknown'), 'Artifact');
    assert.equal(embedKind('__proto__'), 'Artifact', 'only its own kinds');
  });
});

describe('embed overlay: boxes', () => {
  it('intersects boxes, none when they only touch', () => {
    assert.deepEqual(intersectRect(rect(0, 0, 100, 100), rect(50, 60, 100, 100)), rect(50, 60, 50, 40));
    assert.equal(intersectRect(rect(0, 0, 100, 100), rect(100, 0, 10, 10)), null);
    assert.equal(intersectRect(rect(0, 0, 100, 100), rect(200, 200, 10, 10)), null);
  });

  it('moves the box and its shown part into the layer by the page frame’s offset', () => {
    const frame = rect(10, 40, 800, 600);
    assert.deepEqual(embedLayout(rect(100, 200, 300, 400), rect(100, 200, 300, 400), frame), {
      rect: rect(110, 240, 300, 400),
      clip: rect(110, 240, 300, 400),
    });
  });

  it('holds the shown part to the box and to the page frame: the page names both', () => {
    const frame = rect(0, 0, 800, 600);
    // A shown part wider than the box would cover the page beside the element.
    assert.deepEqual(embedLayout(rect(100, 100, 200, 200), rect(0, 0, 800, 600), frame).clip, rect(100, 100, 200, 200));
    // A box past the frame's edge shows only up to it.
    assert.deepEqual(embedLayout(rect(700, 500, 300, 300), rect(700, 500, 300, 300), frame).clip, rect(700, 500, 100, 100));
    assert.equal(embedLayout(rect(900, 0, 100, 100), rect(900, 0, 100, 100), frame).clip, null, 'wholly outside');
    assert.equal(embedLayout(rect(0, 0, 100, 100), null, frame).clip, null, 'none of it shows');
    assert.equal(embedLayout(rect(0, 0, 100, 100), rect(0, 0, 100, 100), null).clip, null, 'no frame laid out');
  });
});

describe('embed overlay: when an embed takes the pointer', () => {
  const at = (x: number, y: number, width = 400, height = 300, inert = false): EmbedAt => ({
    rect: rect(x, y, width, height),
    clip: rect(x, y, width, height),
    inert,
  });

  it('keeps the shield for a moment after the embed first shows, then gives the pointer to its frame', () => {
    const first = settleAt(UNSETTLED, at(10, 10), 1000);
    assert.equal(first.until, 1000 + EMBED_SETTLE_MS);
    assert.equal(embedPointer(at(10, 10), first, 1000), 'shield');
    assert.equal(embedPointer(at(10, 10), first, 1000 + EMBED_SETTLE_MS - 1), 'shield');
    assert.equal(embedPointer(at(10, 10), first, 1000 + EMBED_SETTLE_MS), 'live');
  });

  it('starts the wait again when a corner moves by 1 px or more, not for a change of size alone', () => {
    const first = settleAt(UNSETTLED, at(10, 10), 0);
    const grown = settleAt(first, at(10, 10, 400, 900), 2000);
    assert.equal(grown.until, first.until, 'it grows as its content does');
    assert.equal(embedPointer(at(10, 10, 400, 900), grown, 2000), 'live');
    const nudged = settleAt(grown, at(10.5, 10), 2000);
    assert.equal(nudged.until, first.until, 'under a px');
    const moved = settleAt(grown, at(11, 10), 2000);
    assert.equal(moved.until, 2000 + EMBED_SETTLE_MS);
    // The shown part's corner counts too: the page can slide what shows over a box that stays.
    const slid = settleAt(grown, { rect: rect(10, 10, 400, 900), clip: rect(10, 60, 400, 300), inert: false }, 3000);
    assert.equal(slid.until, 3000 + EMBED_SETTLE_MS);
  });

  it('counts a drift by fractions from where the embed settled, so it adds up', () => {
    let settle = settleAt(UNSETTLED, at(10, 10), 0);
    for (let i = 1; i <= 3; i++) settle = settleAt(settle, at(10 + i * 0.4, 10), 1000 * i);
    assert.equal(settle.until, 3000 + EMBED_SETTLE_MS, 'the third 0.4 px step is 1.2 px from where it settled');
  });

  it('settles anew when it shows again after none of it showed, and after comment mode', () => {
    const shown = settleAt(UNSETTLED, at(10, 10), 0);
    const hidden = settleAt(shown, { ...at(10, 10), clip: null }, 1000);
    assert.equal(hidden.anchor, null);
    assert.equal(settleAt(hidden, at(10, 10), 2000).until, 2000 + EMBED_SETTLE_MS, 'shown in the same place again');
    const commenting = settleAt(shown, at(10, 10, 400, 300, true), 3000);
    assert.equal(embedPointer(at(10, 10, 400, 300, true), commenting, 3000), 'none', 'a press reaches the page');
    assert.equal(settleAt(commenting, at(10, 10), 4000).until, 4000 + EMBED_SETTLE_MS);
  });

  it('keeps the shield over an embed whose shown part is smaller than the minimum', () => {
    const settled = { anchor: { x: 0, y: 0, clipX: 0, clipY: 0 }, inert: false, until: 0 };
    const small = (width: number, height: number): EmbedAt => ({ rect: rect(0, 0, 800, 800), clip: rect(0, 0, width, height), inert: false });
    assert.equal(embedPointer(small(EMBED_MIN_WIDTH, EMBED_MIN_HEIGHT), settled, 10), 'live');
    assert.equal(embedPointer(small(EMBED_MIN_WIDTH - 1, 600), settled, 10), 'shield');
    assert.equal(embedPointer(small(600, EMBED_MIN_HEIGHT - 1), settled, 10), 'shield');
    assert.equal(embedPointer({ rect: rect(0, 0, 800, 800), clip: null, inert: false }, settled, 10), 'shield');
  });
});

describe('embed overlay: the scroll proxy', () => {
  const middle = { left: EMBED_SCROLL_MIDDLE, top: EMBED_SCROLL_MIDDLE };

  it('tells the scroll since it last told, and nothing for less than half a px', () => {
    assert.deepEqual(scrollStep(middle, { left: EMBED_SCROLL_MIDDLE, top: EMBED_SCROLL_MIDDLE + 120 }), { dx: 0, dy: 120 });
    assert.deepEqual(scrollStep({ left: 2100, top: 2000 }, { left: 2040, top: 1990 }), { dx: -60, dy: -10 });
    assert.equal(scrollStep(middle, middle), null, 'the scroll that putting it back causes');
    assert.equal(scrollStep(middle, { left: EMBED_SCROLL_MIDDLE + 0.3, top: EMBED_SCROLL_MIDDLE - 0.4 }), null);
  });

  it('is put back at once only when it has gone far from its middle', () => {
    assert.equal(scrollFar(middle), false);
    assert.equal(scrollFar({ left: EMBED_SCROLL_MIDDLE + EMBED_SCROLL_RECENTER, top: EMBED_SCROLL_MIDDLE }), false);
    assert.equal(scrollFar({ left: EMBED_SCROLL_MIDDLE, top: EMBED_SCROLL_MIDDLE - EMBED_SCROLL_RECENTER - 1 }), true);
  });
});

// ---- the overlays, end to end with a view, windows and a clock of the test's own

interface FakeWindow {
  posted: Array<{ message: unknown; origin: string }>;
  postMessage(message: unknown, origin: string): void;
}

function fakeWindow(): FakeWindow {
  const posted: FakeWindow['posted'] = [];
  return { posted, postMessage: (message, origin) => void posted.push({ message, origin }) };
}

function fakeClock(): OverlayClock & { advance(ms: number): void } {
  let now = 10_000;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => void timers.delete(timer as { at: number; fn: () => void }),
    advance(ms) {
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

function setup(options: { nested?: boolean; active?: () => boolean } = {}) {
  const page: EmbedEvent[] = [];
  const draws: Array<{ key: string; drawing: EmbedDrawing }> = [];
  const removed: string[] = [];
  const windows = new Map<string, { gen: number; win: FakeWindow }>();
  let box: EmbedRect | null = rect(0, 48, 1200, 800);
  const view: OverlayView = {
    frameBox: () => box,
    draw(key, drawing) {
      draws.push({ key, drawing });
      if (windows.get(key)?.gen !== drawing.gen) windows.set(key, { gen: drawing.gen, win: fakeWindow() });
    },
    remove(key) {
      removed.push(key);
      windows.delete(key);
    },
    frameWindow: (key) => windows.get(key)?.win ?? null,
  };
  const clock = fakeClock();
  const overlays = createEmbedOverlays({
    origin: APP,
    ownId: () => OWN,
    nested: () => options.nested ?? false,
    ...(options.active ? { active: options.active } : {}),
    toPage: (message) => {
      // What the Shell tells the inner shell passes the protocol's own check.
      assert.deepEqual(embedEventOf(message), message);
      page.push(message);
    },
    clock,
  });
  overlays.setView(view);
  const last = (key = KEY) => draws.filter((d) => d.key === key).at(-1)?.drawing;
  const win = (key = KEY) => windows.get(key)?.win ?? null;
  return { overlays, page, draws, removed, clock, last, win, setBox: (next: EmbedRect | null) => void (box = next) };
}

const frameMessage = (over: Record<string, unknown> = {}) => ({
  openArtifacts: 'embed_frame', key: KEY, id: B, type: 'data', title: 'Q3 revenue', part: '#totals', editable: false, scheme: 'dark', input: { region: 'EU' }, ...over,
});
const placeMessage = (over: Record<string, unknown> = {}) => ({
  openArtifacts: 'embed_place', key: KEY, rect: rect(40, 100, 600, 400), clip: rect(40, 100, 600, 400), inert: false, ...over,
});
const hello = (id = B) => ({ openArtifacts: 'shell_hello', version: '0.31.2', protocol: 1, artifact: `${APP}/a/${id}`, id, title: 'Q3 revenue', type: 'data' });

describe('embed overlays', () => {
  it('makes the frame on the first place that shows any of it, at an address of its own making, under a shield until it settles', () => {
    const { overlays, clock, last, draws } = setup();
    assert.equal(overlays.fromPage(frameMessage()), true);
    assert.equal(overlays.fromPage(placeMessage({ clip: null })), true);
    assert.equal(draws.length, 0, 'nothing shows: no frame yet');
    overlays.fromPage(placeMessage());
    const drawn = last()!;
    assert.equal(drawn.src, `${APP}/a/${B}?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read&open_artifacts_host=${OWN}#totals`);
    assert.equal(drawn.gen, 1);
    assert.deepEqual(drawn.rect, rect(40, 148, 600, 400), 'moved by the page frame’s offset in the layer');
    assert.deepEqual(drawn.clip, rect(40, 148, 600, 400));
    assert.equal(drawn.kind, 'Dashboard');
    assert.equal(drawn.title, 'Q3 revenue');
    assert.equal(drawn.frameTitle, 'Q3 revenue');
    assert.equal(drawn.open, `${APP}/a/${B}#totals`);
    assert.equal(drawn.scheme, 'dark');
    assert.equal(drawn.pointer, 'shield');
    clock.advance(EMBED_SETTLE_MS - 1);
    assert.equal(last()!.pointer, 'shield');
    clock.advance(1);
    assert.equal(last()!.pointer, 'live', 'drawn again once it settled');
    assert.equal(last()!.gen, 1, 'the same frame');
  });

  it('takes no address part from the message: an editable embed has no card, and the origin is the Shell’s', () => {
    const { overlays, last } = setup();
    overlays.fromPage(frameMessage({ editable: true, part: '', title: '' }));
    overlays.fromPage(placeMessage());
    assert.equal(last()!.src, `${APP}/a/${B}?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_host=${OWN}`);
    assert.equal(last()!.frameTitle, 'Dashboard', 'no title: the kind');
  });

  it('shields a moved embed again, and lets comment mode pass the press to the page', () => {
    const { overlays, clock, last } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    clock.advance(EMBED_SETTLE_MS);
    assert.equal(last()!.pointer, 'live');
    overlays.fromPage(placeMessage({ rect: rect(40, 100, 600, 900), clip: rect(40, 100, 600, 700) }));
    assert.equal(last()!.pointer, 'live', 'grown, not moved');
    overlays.fromPage(placeMessage({ rect: rect(40, 60, 600, 900), clip: rect(40, 60, 600, 700) }));
    assert.equal(last()!.pointer, 'shield', 'scrolled by the page');
    clock.advance(EMBED_SETTLE_MS);
    assert.equal(last()!.pointer, 'live');
    overlays.fromPage(placeMessage({ rect: rect(40, 60, 600, 900), clip: rect(40, 60, 600, 700), inert: true }));
    assert.equal(last()!.pointer, 'none');
    overlays.fromPage(placeMessage({ rect: rect(40, 60, 600, 900), clip: rect(40, 60, 100, 700) }));
    assert.equal(last()!.pointer, 'shield', 'too narrow');
  });

  it('gives no embed the pointer while the page is covered or behind a dialog, and settles it anew after', () => {
    let active = false;
    const { overlays, clock, last } = setup({ active: () => active });
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    assert.equal(last()!.pointer, 'shield');
    assert.ok(last()!.clip, 'drawn where it is, all the same');
    clock.advance(EMBED_SETTLE_MS * 4);
    overlays.relayout();
    assert.equal(last()!.pointer, 'shield', 'waiting out of sight does not count');
    active = true;
    overlays.relayout();
    assert.equal(last()!.pointer, 'shield', 'it appears: the wait starts now');
    clock.advance(EMBED_SETTLE_MS);
    assert.equal(last()!.pointer, 'live');
    active = false;
    overlays.relayout();
    assert.equal(last()!.pointer, 'shield');
    overlays.fromPage(placeMessage({ inert: true }));
    assert.equal(last()!.pointer, 'none', 'comment mode still lets the press through');
    active = true;
    overlays.fromPage(placeMessage());
    assert.equal(last()!.pointer, 'shield', 'a dialog closed over it: settles anew');
  });

  it('hides an embed none of which shows, keeping its frame', () => {
    const { overlays, last, removed } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    overlays.fromPage(placeMessage({ clip: null }));
    assert.equal(last()!.clip, null);
    assert.equal(last()!.gen, 1);
    assert.deepEqual(removed, []);
  });

  it('refuses the Shell’s own artifact, a thirteenth embed, an embed inside an embed, and one it cannot read', () => {
    const { overlays, page } = setup();
    overlays.fromPage(frameMessage({ id: OWN }));
    assert.deepEqual(page.at(-1), { openArtifacts: 'embed_event', key: KEY, event: 'refused', reason: 'self' });
    const keys = Array.from({ length: MAX_EMBEDS + 1 }, (_, i) => `key_${String(i).padStart(4, '0')}`);
    for (const key of keys) overlays.fromPage(frameMessage({ key }));
    assert.equal(overlays.keys().length, MAX_EMBEDS);
    assert.deepEqual(page.at(-1), { openArtifacts: 'embed_event', key: keys.at(-1), event: 'refused', reason: 'too_many' });
    overlays.fromPage(frameMessage({ key: keys[0], scheme: 'light' }));
    assert.equal(page.length, 2, 'a key it holds is no new embed');
    overlays.fromPage({ openArtifacts: 'embed_drop', key: keys[0] });
    overlays.fromPage(frameMessage({ key: keys.at(-1) }));
    assert.equal(overlays.keys().length, MAX_EMBEDS, 'room again after a drop');
    assert.equal(overlays.fromPage(frameMessage({ key: keys[1], part: 'totals' })), false);
    assert.deepEqual(page.at(-1), { openArtifacts: 'embed_event', key: keys[1], event: 'refused', reason: 'bad_call' });
    assert.equal(overlays.keys().includes(keys[1]!), false, 'what it showed under that key goes');
    assert.equal(overlays.fromPage({ openArtifacts: 'embed_frame', key: 'short', id: B }), false);
    assert.equal(page.at(-1)!.key, keys[1], 'no key: nobody to tell');

    const inner = setup({ nested: true });
    inner.overlays.fromPage(frameMessage());
    assert.deepEqual(inner.page, [{ openArtifacts: 'embed_event', key: KEY, event: 'refused', reason: 'nested' }]);
    assert.deepEqual(inner.overlays.keys(), []);
  });

  it('ignores a place for a key it does not hold, and drops one key or all', () => {
    const { overlays, draws, removed } = setup();
    overlays.fromPage(placeMessage());
    assert.equal(draws.length, 0);
    overlays.fromPage(frameMessage());
    overlays.fromPage(frameMessage({ key: 'other_key_1' }));
    overlays.fromPage(placeMessage());
    overlays.fromPage({ openArtifacts: 'embed_drop', key: KEY });
    assert.deepEqual(overlays.keys(), ['other_key_1']);
    assert.deepEqual(removed, [KEY]);
    overlays.fromPage({ openArtifacts: 'embed_drop', key: null });
    assert.deepEqual(overlays.keys(), []);
  });

  it('answers the framed Shell’s hello with the theme and the input, on its own origin, and passes on what it says', () => {
    const { overlays, page, win } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    const framed = win()!;
    assert.equal(overlays.fromOverlay({}, APP, hello()), false, 'another window');
    assert.equal(overlays.fromOverlay(null, APP, hello()), false);
    assert.equal(overlays.fromOverlay(framed, 'https://evil.example', hello()), true, 'its window, but not the Shell’s origin');
    assert.deepEqual(framed.posted, []);
    assert.equal(overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_size', height: 300 }), true);
    assert.deepEqual(page, [], 'nothing heard before its hello');

    assert.equal(overlays.fromOverlay(framed, APP, hello()), true);
    assert.deepEqual(framed.posted, [
      { message: { openArtifacts: 'host_hello', protocol: 1, caps: {}, theme: { scheme: 'dark' } }, origin: APP },
      { message: { openArtifacts: 'embed_input', input: { region: 'EU' } }, origin: APP },
    ]);
    assert.deepEqual(page, [{ openArtifacts: 'embed_event', key: KEY, event: 'hello' }]);

    overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_size', height: 640 });
    overlays.fromOverlay(framed, APP, { openArtifact: 'embed_emit', data: { picked: 'EU' } });
    overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_size', height: -1 });
    overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_emit', data: () => 1 });
    overlays.fromOverlay(framed, APP, { openArtifacts: 'close' });
    assert.deepEqual(page.slice(1), [
      { openArtifacts: 'embed_event', key: KEY, event: 'size', height: 640 },
      { openArtifacts: 'embed_event', key: KEY, event: 'emit', data: { picked: 'EU' } },
    ]);
  });

  it('passes on the framed Shell’s word that the part is missing, and that it is back', () => {
    const { overlays, page, win } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    overlays.fromOverlay(win()!, APP, hello());
    for (const found of [false, true]) overlays.fromOverlay(win()!, APP, { openArtifacts: 'embed_part', found });
    overlays.fromOverlay(win()!, APP, { openArtifacts: 'embed_part', found: 'no' });
    assert.deepEqual(page.slice(1), [
      { openArtifacts: 'embed_event', key: KEY, event: 'part', found: false },
      { openArtifacts: 'embed_event', key: KEY, event: 'part', found: true },
    ]);
  });

  it('hears nothing from a frame that went on to show another artifact', () => {
    const { overlays, page, win } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    const framed = win()!;
    overlays.fromOverlay(framed, APP, hello(C));
    overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_emit', data: 1 });
    assert.deepEqual(page, []);
    assert.deepEqual(framed.posted, [], 'the page’s input is not for it');
  });

  it('tells the framed Shell a new theme or input, and replaces the frame for another artifact, part or right', () => {
    const { overlays, page, win, last, removed, clock } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    const framed = win()!;
    overlays.fromOverlay(framed, APP, hello());
    framed.posted.length = 0;
    overlays.fromPage(frameMessage({ title: 'Q4 revenue' }));
    assert.deepEqual(framed.posted, [], 'the same theme and input');
    assert.equal(last()!.title, 'Q4 revenue');
    overlays.fromPage(frameMessage({ scheme: 'light', input: { region: 'US' } }));
    assert.deepEqual(framed.posted, [
      { message: { openArtifacts: 'host_hello', protocol: 1, caps: {}, theme: { scheme: 'light' } }, origin: APP },
      { message: { openArtifacts: 'embed_input', input: { region: 'US' } }, origin: APP },
    ]);
    assert.equal(last()!.scheme, 'light');

    clock.advance(EMBED_SETTLE_MS);
    assert.equal(last()!.pointer, 'live');
    overlays.fromPage(frameMessage({ scheme: 'light', input: { region: 'US' }, part: '#costs' }));
    assert.deepEqual(removed, [KEY], 'the old frame goes');
    assert.equal(last()!.gen, 2);
    assert.equal(new URL(last()!.src).hash, '#costs');
    assert.equal(last()!.pointer, 'shield', 'the new frame settles anew');
    const next = win()!;
    assert.notEqual(next, framed);
    overlays.fromOverlay(framed, APP, { openArtifacts: 'embed_size', height: 10 });
    assert.equal(page.length, 1, 'the old frame is no longer heard');
    overlays.fromOverlay(next, APP, hello());
    assert.deepEqual(page.at(-1), { openArtifacts: 'embed_event', key: KEY, event: 'hello' });

    // Another right, while none of it shows: the frame goes and comes back only once it shows.
    overlays.fromPage(placeMessage({ clip: null }));
    overlays.fromPage(frameMessage({ scheme: 'light', input: { region: 'US' }, part: '#costs', editable: true }));
    assert.deepEqual(removed, [KEY, KEY]);
    overlays.fromPage(placeMessage());
    assert.equal(last()!.gen, 3);
    assert.equal(new URL(last()!.src).searchParams.has('open_artifacts_card'), false);
  });

  it('passes a scroll over an embed to the page, for an embed it holds', () => {
    const { overlays, page } = setup();
    overlays.fromPage(frameMessage());
    overlays.scrolled(KEY, 0, 120);
    overlays.scrolled('unknown_key', 0, 120);
    overlays.scrolled(KEY, Number.NaN, 1);
    assert.deepEqual(page, [{ openArtifacts: 'embed_event', key: KEY, event: 'scroll', dx: 0, dy: 120 }]);
  });

  it('lays every embed out again when the layer changes, and drops them all with the page or the view', () => {
    const { overlays, last, setBox, removed } = setup();
    overlays.fromPage(frameMessage());
    overlays.fromPage(placeMessage());
    setBox(rect(0, 0, 1200, 300));
    overlays.relayout();
    assert.deepEqual(last()!.clip, rect(40, 100, 600, 200), 'held to the page frame');
    setBox(null);
    overlays.relayout();
    assert.equal(last()!.clip, null, 'no frame laid out: nothing shows');
    overlays.dropAll();
    assert.deepEqual(overlays.keys(), []);
    assert.deepEqual(removed, [KEY]);
    overlays.fromPage(frameMessage());
    overlays.setView(null);
    assert.deepEqual(overlays.keys(), [], 'no view: nothing held');
    assert.equal(overlays.fromOverlay({}, APP, hello()), false);
  });
});

// ---- the view, on a document of the test's own (only what the view uses of the DOM)

class FakeNode {
  readonly tagName: string;
  id = '';
  className = '';
  type = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  listeners = new Map<string, Array<() => void>>();
  scrollLeft = 0;
  scrollTop = 0;
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 0;
  clientHeight = 0;
  isConnected = true;
  box = { left: 0, top: 0, width: 0, height: 0 };
  contentWindow: FakeWindow | null = null;
  ownerDocument: unknown = null;
  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'IFRAME') this.contentWindow = fakeWindow();
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  prepend(node: FakeNode): void {
    node.parent = this;
    this.children.unshift(node);
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  getBoundingClientRect() {
    return { ...this.box, right: this.box.left + this.box.width, bottom: this.box.top + this.box.height };
  }
  find(className: string): FakeNode | undefined {
    for (const child of this.children) {
      if (child.className === className) return child;
      const found = child.find(className);
      if (found) return found;
    }
    return undefined;
  }
  findTag(tagName: string): FakeNode | undefined {
    for (const child of this.children) {
      if (child.tagName === tagName.toUpperCase()) return child;
      const found = child.findTag(tagName);
      if (found) return found;
    }
    return undefined;
  }
}

function fakeDocument() {
  const opened: Array<{ url: string; target: string; features: string }> = [];
  const observers: Array<() => void> = [];
  const head = new FakeNode('head');
  const win = {
    open: (url: string, target: string, features: string) => void opened.push({ url, target, features }),
    ResizeObserver: class {
      constructor(fn: () => void) {
        observers.push(fn);
      }
      observe(): void {}
      disconnect(): void {}
    },
  };
  const doc = {
    head,
    defaultView: win,
    createElement: (tag: string) => {
      const node = new FakeNode(tag);
      node.ownerDocument = doc;
      return node;
    },
    getElementById: (id: string) => head.children.find((child) => child.id === id) ?? null,
  };
  const layer = doc.createElement('div');
  layer.box = { left: 0, top: 48, width: 1200, height: 800 };
  const content = doc.createElement('iframe');
  content.box = { left: 0, top: 48, width: 1200, height: 800 };
  content.clientWidth = 1200;
  content.clientHeight = 800;
  return { doc, layer, content, opened, resize: () => observers.forEach((fn) => fn()) };
}

const drawing = (over: Partial<EmbedDrawing> = {}): EmbedDrawing => ({
  src: `${APP}/a/${B}?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read#totals`,
  gen: 1,
  frameTitle: 'Q3 revenue',
  kind: 'Dashboard',
  title: 'Q3 revenue',
  open: `${APP}/a/${B}#totals`,
  scheme: 'dark',
  rect: rect(40, 80, 600, 400),
  clip: rect(40, 100, 600, 380),
  pointer: 'shield',
  ...over,
});

describe('embed overlay view', () => {
  it('frames the artifact with no allow and no sandbox, at the box in the shown part, with its footer', () => {
    const { doc, layer, content, opened } = fakeDocument();
    const view = createOverlayView({ layer: layer as never, contentFrame: () => content as never, onScroll: () => {}, onResize: () => {} });
    assert.ok(doc.getElementById('oa-embed-overlay-style'), 'its styles, once');
    assert.deepEqual(view.frameBox(), rect(0, 0, 1200, 800), 'the page frame fills the layer');
    view.draw(KEY, drawing());
    const clip = layer.find('oa-embed-clip')!;
    const frame = layer.findTag('iframe')!;
    assert.equal(frame.getAttribute('src'), drawing().src);
    assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
    assert.equal(frame.getAttribute('title'), 'Q3 revenue');
    assert.equal(frame.getAttribute('allow'), null);
    assert.equal(frame.getAttribute('sandbox'), null);
    assert.equal(view.frameWindow(KEY), frame.contentWindow);
    assert.deepEqual([clip.style.left, clip.style.top, clip.style.width, clip.style.height], ['40px', '100px', '600px', '380px']);
    const box = layer.find('oa-embed-box')!;
    assert.deepEqual([box.style.left, box.style.top, box.style.width, box.style.height], ['0px', '-20px', '600px', '400px'], 'the box, in the shown part');
    assert.equal(box.dataset.scheme, 'dark');
    assert.equal(clip.dataset.pointer, 'shield');
    assert.equal(clip.dataset.shown, 'true');
    assert.equal(layer.find('oa-embed-spacer')!.style.width, '4600px', 'room to scroll each way');
    assert.equal(layer.find('oa-embed-kind')!.textContent, 'Dashboard');
    assert.equal(layer.find('oa-embed-title')!.textContent, 'Q3 revenue');
    const open = layer.find('oa-embed-open')!;
    assert.equal(open.textContent, 'Open');
    assert.equal(open.getAttribute('aria-label'), 'Open Q3 revenue in a new tab');
    open.fire('click');
    assert.deepEqual(opened, [{ url: `${APP}/a/${B}#totals`, target: '_blank', features: 'noopener' }]);

    view.draw(KEY, drawing({ pointer: 'live', clip: null }));
    assert.equal(clip.dataset.shown, 'false', 'hidden, its frame kept');
    assert.equal(layer.findTag('iframe'), frame);
    view.draw(KEY, drawing({ gen: 2, src: `${APP}/a/${C}?toolbar=0&ask=0&open_artifacts_embed=1` }));
    assert.notEqual(layer.findTag('iframe'), frame, 'a new frame for a new generation');
    view.remove(KEY);
    assert.equal(layer.find('oa-embed-clip'), undefined);
    assert.equal(view.frameWindow(KEY), null);
  });

  it('passes each scroll of its proxy on as it comes, and puts the proxy back when it has gone far or stopped', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { layer, content } = fakeDocument();
    const scrolls: Array<[string, number, number]> = [];
    const view = createOverlayView({ layer: layer as never, contentFrame: () => content as never, onScroll: (...args) => void scrolls.push(args), onResize: () => {} });
    view.draw(KEY, drawing());
    const clip = layer.find('oa-embed-clip')!;
    assert.deepEqual([clip.scrollLeft, clip.scrollTop], [EMBED_SCROLL_MIDDLE, EMBED_SCROLL_MIDDLE], 'it starts at its middle');
    clip.fire('scroll');
    assert.deepEqual(scrolls, [], 'putting it there is no scroll');
    clip.scrollTop += 100;
    clip.fire('scroll');
    clip.scrollTop += 60;
    clip.fire('scroll');
    assert.deepEqual(scrolls, [[KEY, 0, 100], [KEY, 0, 60]]);
    assert.equal(clip.scrollTop, EMBED_SCROLL_MIDDLE + 160, 'not put back mid-scroll');
    t.mock.timers.tick(150);
    assert.equal(clip.scrollTop, EMBED_SCROLL_MIDDLE, 'put back once it stopped');
    clip.fire('scroll');
    assert.equal(scrolls.length, 2, 'and that tells nothing');
    clip.scrollLeft -= EMBED_SCROLL_RECENTER + 1;
    clip.fire('scroll');
    assert.deepEqual(scrolls.at(-1), [KEY, -(EMBED_SCROLL_RECENTER + 1), 0]);
    assert.equal(clip.scrollLeft, EMBED_SCROLL_MIDDLE, 'gone far: put back at once');
    view.destroy?.();
  });

  it('keeps an embed the person used for 5 seconds after it is taken away, unless it keeps the focus', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { doc, layer, content } = fakeDocument();
    const focus = doc as { activeElement?: unknown };
    const view = createOverlayView({ layer: layer as never, contentFrame: () => content as never, onScroll: () => {}, onResize: () => {} });
    const take = (key: string, blur: () => void): FakeNode => {
      view.draw(key, drawing());
      const clip = layer.children.at(-1)!;
      const frame = clip.findTag('iframe')!;
      Object.assign(frame, { blur });
      focus.activeElement = frame;
      return clip;
    };
    const used = take('used-embed', () => assert.fail('it had no focus to give back'));
    t.mock.timers.tick(250);
    focus.activeElement = null;
    view.remove('used-embed');
    assert.equal(view.frameWindow('used-embed'), null, 'nothing of it is heard');
    assert.deepEqual([used.dataset.shown, Reflect.get(used, 'inert')], ['false', true]);

    const focused = take('focused-embed', () => (focus.activeElement = null));
    view.draw('focused-embed', drawing({ gen: 2 }));
    assert.equal(layer.children.length, 3, 'beside the artifact that takes its place');
    const stubborn = take('stubborn-one', () => undefined);
    view.remove('stubborn-one');
    assert.ok(!layer.children.includes(stubborn));

    t.mock.timers.tick(4_999);
    assert.ok(layer.children.includes(used) && layer.children.includes(focused));
    t.mock.timers.tick(1);
    assert.ok(!layer.children.includes(used) && !layer.children.includes(focused));
    assert.equal(layer.children.length, 1);
    view.destroy?.();
    assert.equal(layer.children.length, 0);
  });

  it('measures the page frame again only after a change of size', () => {
    const { layer, content, resize } = fakeDocument();
    let resized = 0;
    const view = createOverlayView({ layer: layer as never, contentFrame: () => content as never, onScroll: () => {}, onResize: () => void resized++ });
    assert.deepEqual(view.frameBox(), rect(0, 0, 1200, 800));
    content.clientHeight = 500;
    assert.deepEqual(view.frameBox(), rect(0, 0, 1200, 800), 'kept');
    resize();
    assert.equal(resized, 1);
    assert.deepEqual(view.frameBox(), rect(0, 0, 1200, 500));
    content.isConnected = false;
    assert.equal(view.frameBox(), null);
  });
});

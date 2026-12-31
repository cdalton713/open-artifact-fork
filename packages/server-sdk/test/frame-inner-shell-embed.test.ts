/**
 * The inner shell's side of embeds (client/shell.ts), in a vm (`inner-shell-vm.ts`): `embed.resolve` answered by the
 * shell itself (a snapshot's view, a page that is itself embedded, no Shell around it) or by frame-host, its answer
 * turned into the embed frame's address and the Open button's; a view-only Shell's `card=read` on every frame-host
 * address; when this page is the embedded one, its input down from the outer Shell and its height and messages up to
 * it; and on a site, where the Shell draws the embed over the page: the key it answers instead, what it tells the Shell
 * for each key (moved into its own viewport), what it drops, and the Shell's events it passes back.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EMBED_KEY, MAX_EMBEDS, embedEventOf, embedOverlayOf } from '@openartifactsai/protocol';
import { OUTER, innerShell, json, turns, type Any, type Shell } from './inner-shell-vm.ts';

const resolve = (id: string, args: unknown) => ({ __frame_cap: true, cap: 'embed', method: 'resolve', args: [args], id, brokerGen: 3 });
const EMBED_SESSION = { grants: ['embed'], configs: { embed: {} }, capabilities: { embed: true } };
const EMBEDDED = { open_artifacts_embed: '1' };

/** The frame-host route of `/api/frame/cap` that answers `embed.resolve` with `answer`, keeping what it was asked. */
function capRoute(answer: Any, asked: Any[] = []) {
  return {
    asked,
    cap: (_: URL, init?: RequestInit) => {
      asked.push(JSON.parse(String(init?.body)));
      return json(answer);
    },
  };
}

describe('the inner shell resolves an embed', () => {
  it("answers itself for a snapshot's view, an embedded page and a page with no Shell of this computer", async () => {
    const snapshot = await innerShell({}, { outer: true, session: { ...EMBED_SESSION, snapshot: true } });
    snapshot.page(resolve('s1', { link: 'art_b', editable: true }));
    const nested = await innerShell({}, { outer: true, query: EMBEDDED, session: EMBED_SESSION });
    nested.page(resolve('n1', { link: 'art_b', editable: true }));
    const alone = await innerShell({}, { query: EMBEDDED, session: EMBED_SESSION });
    alone.page(resolve('u1', { link: 'art_b', editable: true }));
    await turns();
    assert.equal(snapshot.repliesTo('s1')[0].error.code, 'snapshot');
    assert.equal(nested.repliesTo('n1')[0].error.code, 'nested');
    assert.deepEqual(alone.repliesTo('u1')[0].error, { code: 'unsupported', message: 'Embedded artifacts show only inside an Open Artifacts Shell.' }, 'no outer Shell: not embedded either, and nothing to load embeds from');
    for (const shell of [snapshot, nested, alone]) assert.equal(shell.fetched.filter((f) => f.url.includes('/api/frame/cap')).length, 0, 'frame-host not asked');
  });

  it("asks frame-host with the link only, and makes the Shell's address of what it names", async () => {
    const route = capRoute({ result: { id: 'art_b', type: 'data', title: 'Totals', part: '#totals' } });
    const shell = await innerShell({ cap: route.cap }, { outer: true, session: EMBED_SESSION });
    shell.page(resolve('r1', { link: 'open-artifacts://artifact/art_b#totals', editable: false }));
    await turns();
    assert.deepEqual(route.asked.map((body) => [body.cap, body.method, body.args]), [['embed', 'resolve', [{ link: 'open-artifacts://artifact/art_b#totals' }]]]);
    assert.deepEqual(shell.repliesTo('r1'), [{
      __frame_cap_r: true,
      id: 'r1',
      result: {
        id: 'art_b',
        type: 'data',
        title: 'Totals',
        url: `${OUTER}/a/art_b?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read&open_artifacts_host=art_x#totals`,
        open: `${OUTER}/a/art_b#totals`,
      },
    }]);
  });

  it('an editable embed and a link with no part: no card, no fragment', async () => {
    const route = capRoute({ result: { id: 'art_c', type: 'page', title: 'Form', part: '' } });
    const shell = await innerShell({ cap: route.cap }, { outer: true, session: EMBED_SESSION });
    shell.page(resolve('r2', { link: 'art_c', editable: true }));
    shell.page(resolve('r3', { link: 'art_c' }));
    await turns();
    for (const id of ['r2', 'r3']) {
      assert.deepEqual(shell.repliesTo(id)[0].result, { id: 'art_c', type: 'page', title: 'Form', url: `${OUTER}/a/art_c?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_host=art_x`, open: `${OUTER}/a/art_c` }, id);
    }
  });

  it('opens the page a link names by its path, at its route, there and from the footer', async () => {
    const route = capRoute({ result: { id: 'art_c', type: 'page', title: 'App', part: '#/orders/7', path: 'shop/index.html?tab=2' } });
    const shell = await innerShell({ cap: route.cap }, { outer: true, session: EMBED_SESSION });
    shell.page(resolve('r4', { link: 'art_c?path=shop/index.html%3Ftab%3D2#/orders/7' }));
    await turns();
    const { url, open } = shell.repliesTo('r4')[0].result;
    for (const address of [url, open]) {
      const at = new URL(address);
      assert.deepEqual([at.pathname, at.searchParams.get('path'), at.hash], ['/a/art_c', 'shop/index.html?tab=2', '#/orders/7']);
    }
  });

  it("passes frame-host's refusal on as it is, and refuses where the view has no embed grant", async () => {
    const route = capRoute({ error: { code: 'not_found', message: 'No such artifact.' } });
    const shell = await innerShell({ cap: route.cap }, { outer: true, session: EMBED_SESSION });
    shell.page(resolve('e1', { link: 'art_zz', editable: true }));
    const ungranted = await innerShell({}, { outer: true });
    ungranted.page(resolve('e2', { link: 'art_b', editable: true }));
    await turns();
    assert.deepEqual(shell.repliesTo('e1'), [{ __frame_cap_r: true, id: 'e1', error: { code: 'not_found', message: 'No such artifact.' } }]);
    assert.equal(ungranted.repliesTo('e2')[0].error.code, 'not_granted');
  });
});

describe("a view-only Shell's inner shell", () => {
  it('adds card=read to every frame-host address, its own query kept', async () => {
    const shell = await innerShell({ 'sample/state': () => json({ state: 'granted' }) }, { outer: true, query: { open_artifacts_card: 'read' } });
    shell.page({ __frame_cap: true, cap: 'sample', method: 'state', args: [], id: 'p1', brokerGen: 3 });
    await turns();
    const urls = shell.fetched.map((f) => f.url);
    assert.ok(urls.includes('/f/art_x/api/frame/session?card=read'), urls.join(' '));
    const state = urls.find((url) => url.startsWith('/f/art_x/api/frame/sample/state'))!;
    assert.match(state, /^\/f\/art_x\/api\/frame\/sample\/state\?client=[A-Za-z0-9]+&card=read$/);
    assert.ok(urls.every((url) => new URL(url, OUTER).searchParams.get('card') === 'read'), urls.join(' '));
    assert.equal(shell.sockets.length, 1);
    assert.match(shell.sockets[0]!, /^ws:\/\/127\.0\.0\.1:4100\/f\/art_x\/api\/frame\/events\?c=[A-Za-z0-9]+&card=read$/);
  });

  it('adds nothing otherwise', async () => {
    const shell = await innerShell({}, { outer: true, query: { open_artifacts_card: 'edit' } });
    assert.ok(shell.fetched.every((f) => !f.url.includes('card=')));
    assert.ok(!shell.sockets[0]!.includes('card='));
  });
});

describe("an embedded page's inner shell", () => {
  const init = (shell: { toPage: Any[] }): Any => shell.toPage.filter((m) => m.__frame_init).at(-1).__frame_init;

  it('starts the page embedded, and passes each new input down', async () => {
    const shell = await innerShell({}, { outer: true, query: EMBEDDED });
    shell.page({ __frame_connect: true });
    await turns();
    assert.deepEqual(init(shell).embed, { embedded: true, input: null });
    shell.outer({ openArtifacts: 'embed_input', input: { region: 'EU' } });
    shell.outer({ openArtifacts: 'embed_input', input: { region: 'EU' } });
    shell.outer({ openArtifacts: 'embed_input', input: { region: 'US' } });
    const inputs = () => shell.toPage.filter((m) => m.__frame_embed_input);
    assert.deepEqual(inputs(), [{ __frame_embed_input: true, input: { region: 'EU' } }, { __frame_embed_input: true, input: { region: 'US' } }], 'only changes');
    shell.page({ __frame_connect: true });
    await turns();
    assert.deepEqual(init(shell).embed, { embedded: true, input: { region: 'US' } }, 'a page that connects again starts with it');
    shell.outer({ openArtifacts: 'embed_input', input: 'x'.repeat(262_144) });
    assert.equal(inputs().length, 2, 'too long');
  });

  it("tells the page which page shows it, by an artifact's id only", async () => {
    for (const [host, told] of [['art_0123456789', { host: 'art_0123456789' }], ['../a', {}]] as const) {
      const shell = await innerShell({}, { outer: true, query: { ...EMBEDDED, open_artifacts_host: host } });
      shell.page({ __frame_connect: true });
      await turns();
      assert.deepEqual(init(shell).embed, { embedded: true, input: null, ...told });
    }
  });

  it('passes up that a page takes any height, and whether the part asked for is there', async () => {
    const shell = await innerShell({}, { outer: true, query: EMBEDDED });
    const up = (kind: string): Any[] => shell.toOuter.filter((m) => m.openArtifacts === kind).map(({ openArtifact: _, openArtifacts: __, ...rest }) => rest);
    shell.page({ __frame_embed_size: true, height: null, fills: true });
    shell.page({ __frame_embed_size: true, height: 300, fills: true });
    assert.deepEqual(up('embed_size'), [{ height: null, fills: true }, { height: 300 }]);
    shell.page({ __frame_embed_part: false });
    shell.page({ __frame_embed_part: 'no' });
    assert.deepEqual(up('embed_part'), [{ found: false }]);
    const alone = await innerShell({}, { outer: true });
    alone.page({ __frame_embed_part: false });
    assert.ok(!alone.toOuter.some((m) => m.openArtifacts === 'embed_part'), 'shown by itself');
  });

  it('tells the page what the board around its card takes, and passes up the input the page has no use for', async () => {
    const shell = await innerShell({}, { outer: true, query: { open_artifacts_card: 'read' } });
    const told = (): Any[] => shell.toPage.filter((m) => m.__frame_card_takes).map((m) => m.__frame_card_takes);
    shell.page({ __frame_card_hello: true });
    assert.deepEqual(told(), [], 'no board said so');
    const takes = { keys: true, wheel: true, zoom: false, drag: false };
    shell.outer({ openArtifacts: 'card_takes', takes });
    shell.page({ __frame_card_hello: true });
    assert.deepEqual(told(), [takes, takes]);
    const up = (kind: string): number => shell.toOuter.filter((m) => m.openArtifacts === kind).length;
    shell.focusFrame(false);
    shell.page({ __frame_card_key: 'ArrowRight' });
    assert.equal(up('card_key'), 0, 'the keyboard is not in the page');
    shell.focusFrame(true);
    shell.page({ __frame_card_key: 'ArrowRight' });
    shell.page({ __frame_card_gesture: { kind: 'wheel', x: 1, y: 2, dx: 0, dy: 30 } });
    assert.deepEqual([up('card_key'), up('card_gesture')], [1, 1]);
  });

  it('lets a local card ask for a height without opening an embed channel', async () => {
    const query = { open_artifacts_card_fit: '1' };
    const card = await innerShell({}, { outer: true, query });
    card.page({ __frame_connect: true });
    await turns();
    assert.equal(init(card).measureCard, true);
    assert.equal(init(card).embed, undefined);
    card.page({ __frame_embed_size: true, height: 190 });
    card.page({ __frame_embed_size: true, height: -5 });
    card.page({ __frame_embed_emit: true, data: 'private' });
    assert.deepEqual(card.toOuter.filter(message => message.openArtifacts === 'embed_size').map(message => message.height), [190]);
    assert.ok(!card.toOuter.some(message => message.openArtifacts === 'embed_emit'));
    const read = await innerShell({}, { outer: true, query: { ...query, open_artifacts_card: 'read' } });
    read.page({ __frame_embed_size: true, height: 210 });
    assert.ok(!read.toOuter.some(message => message.openArtifacts === 'embed_size'));
  });

  it("passes the page's height and messages up, checked", async () => {
    const shell = await innerShell({}, { outer: true, query: EMBEDDED });
    shell.page({ __frame_embed_size: true, height: 320.5 });
    shell.page({ __frame_embed_size: true, height: null });
    shell.page({ __frame_embed_size: true, height: -1 });
    shell.page({ __frame_embed_size: true, height: 100_001 });
    shell.page({ __frame_embed_size: true, height: '320' });
    shell.page({ __frame_embed_emit: true, data: { picked: 'row-3' } });
    shell.page({ __frame_embed_emit: true, data: 'x'.repeat(65_536) });
    shell.page({ __frame_embed_emit: true });
    const up = shell.toOuter.filter((m) => m.openArtifacts === 'embed_size' || m.openArtifacts === 'embed_emit');
    assert.deepEqual(up, [
      { openArtifacts: 'embed_size', height: 320.5, openArtifact: 'embed_size' },
      { openArtifacts: 'embed_size', height: null, openArtifact: 'embed_size' },
      { openArtifacts: 'embed_emit', data: { picked: 'row-3' }, openArtifact: 'embed_emit' },
    ]);
  });

  it('passes up an Escape the page made nothing of while the keyboard is in the page', async () => {
    const shell = await innerShell({}, { outer: true });
    const up = () => shell.toOuter.filter((m) => m.openArtifacts === 'embed_escape').length;
    shell.focusFrame(false);
    shell.page({ __frame_embed_escape: true });
    assert.equal(up(), 0);
    shell.focusFrame(true);
    shell.page({ __frame_embed_escape: 'yes' });
    assert.equal(up(), 0);
    shell.page({ __frame_embed_escape: true });
    assert.equal(up(), 1);
  });

  it('is not embedded without the parameter or without a Shell of this computer around it', async () => {
    for (const opts of [{ outer: true }, { query: EMBEDDED }]) {
      const shell = await innerShell({}, opts);
      shell.page({ __frame_connect: true });
      await turns();
      assert.equal(init(shell).embed, undefined, JSON.stringify(opts));
      shell.outer({ openArtifacts: 'embed_input', input: 1 });
      shell.page({ __frame_embed_size: true, height: 300 });
      shell.page({ __frame_embed_emit: true, data: 1 });
      assert.equal(shell.toPage.filter((m) => m.__frame_embed_input).length, 0);
      assert.equal(shell.toOuter.filter((m) => String(m.openArtifacts).startsWith('embed_')).length, 0);
    }
  });
});

describe('on a site, the inner shell of a page that shows another artifact', () => {
  const SITE = 'https://app.example';
  const SITE_SESSION = { ...EMBED_SESSION, outerOrigins: [SITE] };
  const B = 'art_b000000000';
  const FOUND = { id: B, type: 'data', title: 'Totals', part: '#totals' };
  const RECT = { x: 10, y: 20, width: 300, height: 524 };

  /** A site's inner shell whose frame-host answers `embed.resolve` with `answer`. */
  async function siteShell(answer: Any = { result: FOUND }, opts: { query?: Record<string, string> } = {}) {
    const route = capRoute(answer);
    const shell = await innerShell({ cap: route.cap }, { outer: SITE, session: SITE_SESSION, ...opts });
    return { shell, asked: route.asked };
  }

  let calls = 0;
  /** Resolves a link and returns the key the page was answered. */
  async function keyOf(shell: Shell, args: Any = { link: `${SITE}/a/${B}#totals`, editable: false }): Promise<string> {
    const id = `k${++calls}`;
    shell.page(resolve(id, args));
    await turns();
    const [reply] = shell.repliesTo(id);
    assert.ok(reply?.result?.overlay, JSON.stringify(reply));
    return reply.result.overlay;
  }

  const sent = (shell: Shell, kind: string): Any[] => shell.toOuter.filter((m) => m.openArtifacts === kind);

  it('answers a key, and nothing else of what frame-host found', async () => {
    const { shell, asked } = await siteShell();
    shell.page(resolve('r1', { link: `${SITE}/a/${B}#totals`, editable: false }));
    await turns();
    assert.deepEqual(asked.map((body) => [body.cap, body.method, body.args]), [['embed', 'resolve', [{ link: `${SITE}/a/${B}#totals` }]]]);
    const [reply] = shell.repliesTo('r1');
    assert.deepEqual(Object.keys(reply.result), ['overlay'], 'no id, no title, no address');
    assert.match(reply.result.overlay, /^[A-Za-z0-9_-]{16}$/);
    assert.match(reply.result.overlay, EMBED_KEY);
    assert.notEqual(await keyOf(shell), reply.result.overlay, 'a new key each time');
    assert.equal(shell.toOuter.filter((m) => String(m.openArtifacts).startsWith('embed_')).length, 0, 'nothing drawn before the page shows it');
  });

  it('refuses a key past 12, an id the Shell would not take, and an answer for a document that is gone', async () => {
    const { shell, asked } = await siteShell();
    const keys: string[] = [];
    for (let i = 0; i < MAX_EMBEDS; i++) keys.push(await keyOf(shell));
    shell.page(resolve('over', { link: B, editable: true }));
    await turns();
    assert.equal(shell.repliesTo('over')[0].error.code, 'too_many');
    assert.equal(asked.length, MAX_EMBEDS, 'frame-host not asked');
    shell.page({ __frame_embed_drop: true, key: keys[0] });
    await keyOf(shell);

    const odd = await siteShell({ result: { ...FOUND, id: 'art_B' } });
    odd.shell.page(resolve('o1', { link: B, editable: true }));
    const parts = await siteShell({ result: { ...FOUND, part: 'totals' } });
    parts.shell.page(resolve('o2', { link: B, editable: true }));
    await turns();
    assert.equal(odd.shell.repliesTo('o1')[0].error.code, 'upstream_error');
    assert.equal(parts.shell.repliesTo('o2')[0].error.code, 'upstream_error');

    // The page loads another document while frame-host looks the link up: no key is made for the one gone.
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const slow = await innerShell({ cap: () => gate.then(() => json({ result: FOUND })) }, { outer: SITE, session: SITE_SESSION });
    slow.page(resolve('g1', { link: B, editable: true }));
    await turns();
    slow.page({ __frame_connect: true });
    release();
    await turns();
    assert.equal(slow.repliesTo('g1')[0].error.code, 'upstream_error');
  });

  it('opens what a key stands for at the part asked for, and nothing for a key it does not hold', async () => {
    const { shell } = await siteShell();
    const key = await keyOf(shell);
    const before = shell.anchors().length;
    shell.page({ __frame_embed_open: true, key: 'not-a-held-key-000' });
    assert.equal(shell.anchors().length, before);
    shell.page({ __frame_embed_open: true, key });
    const [link] = shell.anchors().slice(before);
    assert.deepEqual([link.href, link.target, link.rel], [`${SITE}/a/${B}#totals`, '_blank', 'noopener noreferrer']);
  });

  it("has the Shell draw what a key stands for, on each show, with the page's scheme and input", async () => {
    const { shell } = await siteShell();
    const key = await keyOf(shell);
    shell.page({ __frame_embed_show: true, key, scheme: 'dark', input: { region: 'EU' } });
    shell.page({ __frame_embed_show: true, key, scheme: 'light' });
    const frames = sent(shell, 'embed_frame');
    assert.deepEqual(frames, [
      { openArtifacts: 'embed_frame', openArtifact: 'embed_frame', key, id: B, type: 'data', title: 'Totals', part: '#totals', editable: false, scheme: 'dark', input: { region: 'EU' } },
      { openArtifacts: 'embed_frame', openArtifact: 'embed_frame', key, id: B, type: 'data', title: 'Totals', part: '#totals', editable: false, scheme: 'light', input: null },
    ]);
    for (const m of frames) assert.ok(embedOverlayOf(m), 'the Shell takes it');
    const editable = await keyOf(shell, { link: B, editable: true });
    shell.page({ __frame_embed_show: true, key: editable, scheme: 'light', input: null });
    assert.equal(sent(shell, 'embed_frame').at(-1).editable, true);

    for (const bad of [
      { key: 'unknown-key-0000', scheme: 'dark', input: null },
      { scheme: 'dark', input: null },
      { key, scheme: 'blue', input: null },
      { key, scheme: 'dark', input: 'x'.repeat(262_144) },
      { key, scheme: 'dark', input: 1n },
    ]) shell.page({ __frame_embed_show: true, ...bad });
    assert.equal(sent(shell, 'embed_frame').length, 3, 'unknown keys and bad fields are dropped');
  });

  it('moves each place into its own viewport, clips it to the page frame, and sends them again when the frame moves', async () => {
    const { shell } = await siteShell();
    const key = await keyOf(shell);
    const other = await keyOf(shell);
    Object.assign(shell.frameBox, { left: 100, top: 50, width: 800, height: 600 });
    const place = (k: string, rect: unknown, clip: unknown, inert: unknown = false) => shell.page({ __frame_embed_place: true, key: k, rect, clip, inert });
    const places = () => sent(shell, 'embed_place').map(({ openArtifact: _, openArtifacts: __, ...rest }) => rest);

    place(key, RECT, { x: 10, y: 20, width: 300, height: 400 });
    place(other, RECT, { x: 700, y: 500, width: 300, height: 300 }, true);
    place(other, RECT, { x: -500, y: 0, width: 100, height: 100 });
    place(other, RECT, null);
    assert.deepEqual(places(), [
      { key, rect: { x: 110, y: 70, width: 300, height: 524 }, clip: { x: 110, y: 70, width: 300, height: 400 }, inert: false },
      { key: other, rect: { x: 110, y: 70, width: 300, height: 524 }, clip: { x: 800, y: 550, width: 100, height: 100 }, inert: true },
      { key: other, rect: { x: 110, y: 70, width: 300, height: 524 }, clip: null, inert: false },
      { key: other, rect: { x: 110, y: 70, width: 300, height: 524 }, clip: null, inert: false },
    ]);
    for (const m of sent(shell, 'embed_place')) assert.ok(embedOverlayOf(m), 'the Shell takes it');

    for (const [rect, clip, inert] of [
      [undefined, null, false], [{ ...RECT, x: Number.NaN }, null, false], [{ ...RECT, width: -1 }, null, false],
      [{ ...RECT, y: 1_000_001 }, null, false], [RECT, undefined, false], [RECT, { x: 0, y: 0, width: 1 }, false], [RECT, null, 'yes'],
    ] as const) place(key, rect, clip, inert);
    place('unknown-key-0000', RECT, null);
    assert.equal(places().length, 4, 'unknown keys and bad fields are dropped');
    place(key, { ...RECT, x: 999_950 }, null);
    assert.equal(places().at(-1).rect.x, 1_000_000, 'held to what the Shell takes');

    // The frame stays where it was: nothing to send again.
    shell.resize();
    assert.equal(places().length, 5);
    Object.assign(shell.frameBox, { left: 0, top: 0 });
    shell.resize();
    assert.deepEqual(places().slice(5), [
      { key, rect: { x: 999_950, y: 20, width: 300, height: 524 }, clip: null, inert: false },
      { key: other, rect: { x: 10, y: 20, width: 300, height: 524 }, clip: null, inert: false },
    ], "every place again, moved by the frame's new box");
    const [observer] = shell.observers;
    assert.ok(observer && observer.targets.length === 1, "the page frame's size is watched");
    shell.frameBox.width = 400;
    observer.callback();
    assert.equal(places().length, 9);
  });

  it('shows no part of any embed while comment mode covers the page, and every part again after it', async () => {
    const route = capRoute({ result: FOUND });
    const shell = await innerShell({ cap: route.cap }, { outer: SITE, session: { ...SITE_SESSION, comments: { available: true } } });
    const key = await keyOf(shell);
    Object.assign(shell.frameBox, { left: 0, top: 0, width: 800, height: 600 });
    const clips = () => sent(shell, 'embed_place').map((m) => m.clip);
    shell.page({ __frame_embed_place: true, key, rect: RECT, clip: RECT, inert: false });
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    shell.page({ __frame_embed_place: true, key, rect: RECT, clip: RECT, inert: true });
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: false });
    assert.deepEqual(clips(), [RECT, null, null, RECT], 'hidden at once, kept hidden, shown again at once');
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: false });
    assert.equal(clips().length, 4, 'nothing again when nothing changed');
  });

  it('sends every shown embed again, with its place, when the Shell greets it', async () => {
    const { shell } = await siteShell();
    const key = await keyOf(shell);
    const hidden = await keyOf(shell);
    Object.assign(shell.frameBox, { left: 0, top: 0, width: 800, height: 600 });
    shell.page({ __frame_embed_show: true, key, scheme: 'light', input: { region: 'EU' } });
    shell.page({ __frame_embed_place: true, key, rect: RECT, clip: RECT, inert: false });
    shell.outer({ openArtifacts: 'chrome_hello', draws: [] });
    assert.deepEqual(sent(shell, 'embed_frame').map((m) => [m.key, m.input]), [[key, { region: 'EU' }], [key, { region: 'EU' }]]);
    assert.deepEqual(sent(shell, 'embed_place').map((m) => [m.key, m.clip]), [[key, RECT], [key, RECT]]);
    assert.ok(!shell.toOuter.some((m) => m.key === hidden), 'an embed the page never showed is not drawn');
  });

  it("drops a key on the page's word, and every key when the page frame shows another document", async () => {
    const { shell } = await siteShell();
    shell.page({ __frame_connect: true });
    const one = await keyOf(shell);
    const two = await keyOf(shell);
    shell.page({ __frame_embed_drop: true, key: one });
    shell.page({ __frame_embed_drop: true, key: one });
    shell.page({ __frame_embed_drop: true, key: 'unknown-key-0000' });
    assert.deepEqual(sent(shell, 'embed_drop'), [{ openArtifacts: 'embed_drop', openArtifact: 'embed_drop', key: one }]);
    shell.page({ __frame_embed_show: true, key: one, scheme: 'light', input: null });
    assert.equal(sent(shell, 'embed_frame').length, 0, 'a dropped key is not drawn');

    // The document that connected finished loading: its embeds stay.
    shell.loadFrame();
    shell.page({ __frame_embed_show: true, key: two, scheme: 'light', input: null });
    assert.equal(sent(shell, 'embed_frame').length, 1);
    // A new document connects: the Shell drops every embed at once.
    shell.page({ __frame_connect: true });
    assert.deepEqual(sent(shell, 'embed_drop').at(-1), { openArtifacts: 'embed_drop', openArtifact: 'embed_drop', key: null });
    shell.page({ __frame_embed_show: true, key: two, scheme: 'light', input: null });
    assert.equal(sent(shell, 'embed_frame').length, 1, 'its keys are forgotten');
    shell.page({ __frame_connect: true });
    assert.equal(sent(shell, 'embed_drop').length, 2, 'nothing held: nothing to drop');

    // A document that loads without connecting (no runtime in it) drops them too.
    const three = await keyOf(shell);
    shell.loadFrame();
    assert.equal(sent(shell, 'embed_drop').length, 2, 'the load of the document that made it');
    shell.loadFrame();
    assert.deepEqual(sent(shell, 'embed_drop').at(-1).key, null);
    shell.page({ __frame_embed_show: true, key: three, scheme: 'light', input: null });
    assert.equal(sent(shell, 'embed_frame').length, 1);
  });

  it("passes the Shell's events on for the keys it holds, checked", async () => {
    const { shell } = await siteShell();
    const key = await keyOf(shell);
    const before = shell.toPage.length;
    const events = [
      { event: 'hello' },
      { event: 'size', height: 320.5 },
      { event: 'size', height: null },
      { event: 'emit', data: { picked: 'row-3' } },
      { event: 'refused', reason: 'too_many' },
      { event: 'scroll', dx: 0, dy: -120 },
    ];
    for (const e of events) assert.ok(embedEventOf({ openArtifacts: 'embed_event', key, ...e }), JSON.stringify(e));
    for (const e of events) shell.outer({ openArtifacts: 'embed_event', key, ...e });
    for (const e of [
      { event: 'size', height: -1 }, { event: 'size', height: 100_001 }, { event: 'size', height: '320' },
      { event: 'emit', data: 'x'.repeat(65_536) }, { event: 'emit' }, { event: 'refused', reason: '' }, { event: 'refused', reason: 5 },
      { event: 'scroll', dx: Number.NaN, dy: 0 }, { event: 'scroll', dx: 0 }, { event: 'grow' },
    ]) shell.outer({ openArtifacts: 'embed_event', key, ...e });
    shell.outer({ openArtifacts: 'embed_event', key: 'unknown-key-0000', event: 'hello' });
    shell.outer({ openArtifact: 'embed_event', key, event: 'hello' });
    assert.deepEqual(shell.toPage.slice(before), [
      ...events.map((e) => ({ __frame_embed_event: true, key, ...e })),
      { __frame_embed_event: true, key, event: 'hello' },
    ], 'only checked events of keys it holds (the older envelope key too)');
  });

  it('draws over the page for a site on a loopback address too, which the session names', async () => {
    const local = 'http://localhost:4100';
    const route = capRoute({ result: FOUND });
    const shell = await innerShell({ cap: route.cap }, { outer: local, session: { ...EMBED_SESSION, outerOrigins: [local] } });
    shell.page(resolve('l1', { link: `${local}/a/${B}`, editable: true }));
    await turns();
    assert.deepEqual(Object.keys(shell.repliesTo('l1')[0].result), ['overlay'], 'a key, not a frame in the page');
  });

  it('is embedded on a site once the session names the Shell around it', async () => {
    const shell = await innerShell({}, { outer: SITE, query: EMBEDDED, session: SITE_SESSION });
    shell.page({ __frame_connect: true });
    await turns();
    assert.deepEqual(shell.toPage.filter((m) => m.__frame_init).at(-1).__frame_init.embed, { embedded: true, input: null });
    shell.outer({ openArtifacts: 'embed_input', input: { region: 'EU' } });
    shell.page({ __frame_embed_size: true, height: 300 });
    shell.page({ __frame_embed_emit: true, data: { picked: 1 } });
    shell.page(resolve('n1', { link: B, editable: true }));
    await turns();
    assert.deepEqual(shell.toPage.filter((m) => m.__frame_embed_input), [{ __frame_embed_input: true, input: { region: 'EU' } }]);
    assert.deepEqual(shell.toOuter.filter((m) => String(m.openArtifacts).startsWith('embed_')).map((m) => m.openArtifacts), ['embed_size', 'embed_emit']);
    assert.equal(shell.repliesTo('n1')[0].error.code, 'nested');

    // A Shell the session does not name is not spoken to, and does not make the page embedded.
    const stranger = await innerShell({}, { outer: SITE, query: EMBEDDED, session: EMBED_SESSION });
    stranger.page({ __frame_connect: true });
    stranger.outer({ openArtifacts: 'embed_input', input: 1 });
    stranger.page({ __frame_embed_size: true, height: 300 });
    stranger.page(resolve('u1', { link: B, editable: true }));
    await turns();
    assert.equal(stranger.toPage.filter((m) => m.__frame_init).at(-1).__frame_init.embed, undefined);
    assert.equal(stranger.toPage.filter((m) => m.__frame_embed_input).length, 0);
    assert.equal(stranger.toOuter.length, 0);
    assert.equal(stranger.repliesTo('u1')[0].error.code, 'unsupported');
  });
});

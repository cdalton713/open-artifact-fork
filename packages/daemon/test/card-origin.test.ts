import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bootCard, plain } from '../../protocol/test/card-host.ts';
import { viewContents } from '../src/mcp-app.ts';
import { previewContents, type PreviewCard } from '../src/mcp-preview.ts';

const boot = (html: string) => {
  const view = bootCard(html);
  const attrs = { get: (id: string) => view.get(id).attrs };
  return { ...view, attrs, classes: { get: (name: string) => view.body.classes.has(name) } };
};
const liveView = () => boot(String((viewContents('http://127.0.0.1:7000', '0.0.0-test') as { text: string }).text));
const previewCard = (options: PreviewCard = {}) => boot(String(previewContents('0.0.0-test', options).text));

/** Presses a button of the view (its `onclick`). */
function click(view: ReturnType<typeof boot>, id: string): void {
  view.click(id);
}

const ARTIFACT = { url: 'open-artifacts://artifact/art_1', title: 'Notes', view_url: 'http://127.0.0.1:7000/a/art_1', type: 'docs' };
const result = { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: ARTIFACT } };

describe('the preview card and the MCP App view', () => {
  it('the card takes an artifact from its host frame only', () => {
    const card = previewCard();
    card.emit({}, 'https://evil.example', result);
    assert.equal(card.get('title').textContent, '');
    card.emit(card.parent, 'null', result);
    assert.equal(card.get('title').textContent, 'Notes');
  });

  it('the view answers its host frame, whatever its origin, and no other window', () => {
    const view = liveView();
    const before = view.posted.length;
    view.emit({}, 'https://evil.example', { jsonrpc: '2.0', id: 4, method: 'ping' });
    assert.equal(view.posted.length, before);
    // An MCP Apps host may frame the view from an opaque-origin sandbox.
    view.emit(view.parent, 'null', { jsonrpc: '2.0', id: 7, method: 'ping' });
    assert.equal(view.posted.length, before + 1);
    assert.equal(view.posted.at(-1)!.message.id, 7);
  });

  it('the view frames the library page full-bleed when ShowArtifact returns no artifact url', () => {
    const view = liveView();
    view.emit(view.parent, 'null', {
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { structuredContent: { kind: 'library', title: 'Open Artifacts', view_url: 'http://127.0.0.1:7000/' } },
    });
    assert.equal(view.classes.get('library'), true);
    assert.equal(view.elements.get('send')?.hidden, true);
    assert.equal(view.attrs.get('page')?.get('src'), 'http://127.0.0.1:7000/');
  });

  // 2026-12-03: after the Shell switched artifacts or closed to the home page in its frame, the bar, Open in browser and
  // Send comments still named the first artifact (#118).
  it('the view follows the artifact the Shell in its frame says it shows, without loading the frame again', () => {
    const view = liveView();
    view.emit(view.parent, 'null', result);
    const page = view.elements.get('page')!;
    let loads = 1;
    const set = page.setAttribute as (name: string, val: string) => void;
    page.setAttribute = (name: string, val: string) => {
      if (name === 'src') loads++;
      set(name, val);
    };
    const frame = page.contentWindow;
    const hello = (id: string, title: string) => ({ openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: `open-artifacts://artifact/${id}`, id, title, type: 'slides' });
    // Only from the frame and the page's origin.
    view.emit(frame, 'https://evil.example', hello('art_2', 'Elsewhere'));
    view.emit({}, 'http://127.0.0.1:7000', hello('art_2', 'Elsewhere'));
    assert.equal(view.elements.get('title')!.textContent, 'Notes');

    view.emit(frame, 'http://127.0.0.1:7000', hello('art_2', 'Deck'));
    assert.equal(view.elements.get('title')!.textContent, 'Deck');
    assert.equal(view.elements.get('meta')!.textContent, 'slides · http://127.0.0.1:7000/a/art_2');
    assert.equal(loads, 1, 'the frame loaded again');
    click(view, 'send');
    const sent = view.posted.at(-1)!.message as { method?: string; params?: { content: { text: string }[] } };
    assert.equal(sent.method, 'ui/message');
    assert.match(sent.params!.content[0]!.text, /open-artifacts:\/\/artifact\/art_2/);
    click(view, 'open');
    assert.equal(JSON.stringify((view.posted.at(-1)!.message as { params?: unknown }).params), JSON.stringify({ url: 'http://127.0.0.1:7000/a/art_2' }));
    // An id that is not an artifact's changes nothing.
    view.emit(frame, 'http://127.0.0.1:7000', hello('../x', 'Bad'));
    assert.equal(view.elements.get('title')!.textContent, 'Deck');

    // Closed to the home page: the card makes it its library and answers it as one.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'home_hello' });
    assert.equal(view.classes.get('library'), true);
    assert.equal(loads, 1);
    const answer = view.toFrame.at(-1)!;
    assert.deepEqual([(answer.message as { openArtifacts?: string }).openArtifacts, answer.origin], ['host_hello', 'http://127.0.0.1:7000']);
    // Opening the first artifact again loads it (the frame is no longer at its address), with a Library button back.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'open_artifact', id: 'art_1', title: 'Notes', type: 'docs' });
    assert.equal(loads, 2);
    assert.equal(view.attrs.get('page')!.get('src'), 'http://127.0.0.1:7000/a/art_1');
    assert.equal(view.classes.get('library'), false);
    assert.equal(view.elements.get('back')!.hidden, false);
    click(view, 'back');
    assert.equal(view.attrs.get('page')!.get('src'), 'http://127.0.0.1:7000/');
  });

  it('under a library, the Shell draws the way back: home and browser caps, no bar once it is ready, close and Open in browser through the view', async () => {
    const view = liveView();
    const library = 'http://127.0.0.1:7000/_open-artifacts/home/library/';
    const daemon = 'http://127.0.0.1:7000';
    view.emit(view.parent, 'null', { jsonrpc: '2.0', id: 1, result: { hostCapabilities: { openLinks: {} }, hostContext: { theme: 'dark' } } });
    await new Promise((resolve) => setImmediate(resolve));
    view.emit(view.parent, 'null', { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { kind: 'library', title: 'Open Artifacts', view_url: library } } });
    const frame = view.elements.get('page')!.contentWindow;
    view.emit(frame, daemon, { openArtifacts: 'home_hello' });
    // A card opens its artifact: no bar from the start, while its Shell loads.
    view.emit(frame, daemon, { openArtifacts: 'open_artifact', id: 'art_3', title: 'Board', type: 'whiteboard' });
    assert.equal(view.attrs.get('page')!.get('src'), `${daemon}/a/art_3`);
    assert.deepEqual([view.classes.get('library'), view.classes.get('bare')], [false, true]);

    view.emit(frame, daemon, { openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: 'open-artifacts://artifact/art_3', id: 'art_3', title: 'Board', type: 'whiteboard' });
    const hello = view.toFrame.at(-1)!;
    assert.equal(hello.origin, daemon);
    assert.deepEqual(plain(hello.message), { openArtifacts: 'host_hello', caps: { home: true, browser: true }, protocol: 1, theme: { scheme: 'dark' } });
    // From another origin, a ready says nothing.
    view.emit(frame, 'https://evil.example', { openArtifacts: 'shell_ready', artifact: 'open-artifacts://artifact/art_3' });
    view.emit(frame, daemon, { openArtifacts: 'shell_ready', artifact: 'open-artifacts://artifact/art_3' });
    view.fire(4000);
    assert.equal(view.classes.get('bare'), true, 'the bar came back over a Shell that took the view');

    // The Shell's Open in browser: its address at its place, through the host; nothing else is opened.
    const opened = () => view.posted.filter((p) => p.message.method === 'ui/open-link').map((p) => (p.message as { params?: { url?: string } }).params!.url);
    view.emit(frame, daemon, { openArtifacts: 'open_browser', url: `${daemon}/a/art_3#page=Sheet2` });
    view.emit(frame, daemon, { openArtifacts: 'open_browser', url: 'https://evil.example/a/art_3' });
    view.emit(frame, daemon, { openArtifacts: 'open_browser', url: `${daemon}/api/open-artifacts.list` });
    view.emit(frame, 'https://evil.example', { openArtifacts: 'open_browser', url: 'https://evil.example/a/art_3' });
    assert.deepEqual(opened(), [`${daemon}/a/art_3#page=Sheet2`]);

    // A theme change reaches the Shell too.
    view.emit(view.parent, 'null', { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
    assert.deepEqual(plain(view.toFrame.at(-1)!.message), { openArtifacts: 'host_hello', caps: { home: true, browser: true }, protocol: 1, theme: { scheme: 'light' } });

    // Its home button (close): back to the library.
    view.emit(frame, 'https://evil.example', { openArtifacts: 'close' });
    assert.equal(view.classes.get('library'), false);
    view.emit(frame, daemon, { openArtifacts: 'close' });
    assert.deepEqual([view.classes.get('library'), view.classes.get('bare')], [true, false]);
    assert.equal(view.attrs.get('page')!.get('src'), library);
  });

  it('a card in the conversation keeps its bar: its Shell hears of a host with one of its own', () => {
    const view = liveView();
    view.emit(view.parent, 'null', result);
    const frame = view.elements.get('page')!.contentWindow;
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: ARTIFACT.url, id: 'art_1', title: 'Notes', type: 'docs' });
    assert.deepEqual(view.toFrame.map((sent) => plain(sent.message)), [{ openArtifacts: 'host_hello', caps: { toolbar: true, browser: true }, protocol: 1, theme: { scheme: 'light' } }]);
    assert.notEqual(view.classes.get('bare'), true);
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'close' });
    assert.equal(view.elements.get('title')!.textContent, 'Notes', 'a close it never asked for changes nothing');
  });

  it('puts what a template form starts into the conversation, and offers it to copy when the host refuses it', async () => {
    const view = liveView();
    const daemon = 'http://127.0.0.1:7000';
    const library = `${daemon}/_open-artifacts/home/library/`;
    view.emit(view.parent, 'null', { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { kind: 'library', title: 'Open Artifacts', view_url: library } } });
    const frame = view.elements.get('page')!.contentWindow;
    view.emit(frame, daemon, { openArtifacts: 'home_hello' });
    assert.deepEqual(plain((view.toFrame.at(-1)!.message as { caps?: unknown }).caps), { artifacts: true, message: true });
    const said = () => view.posted.filter((p) => p.message.method === 'ui/message').map((p) => p.message as { id: number; params: { role: string; content: { text: string }[] } });
    // Opening a card says nothing.
    view.emit(frame, daemon, { openArtifacts: 'open_artifact', id: 'art_3', title: 'Board', type: 'whiteboard' });
    view.emit(frame, 'https://evil.example', { openArtifacts: 'open_artifact', id: 'art_4', title: 'X', type: 'docs', message: 'Do this' });
    assert.equal(said().length, 0);
    view.emit(frame, daemon, { openArtifacts: 'home_hello' });
    view.emit(frame, daemon, { openArtifacts: 'open_artifact', id: 'art_4', title: 'Talk', type: 'docs', message: 'Adopt art_4' });
    assert.equal(view.attrs.get('page')!.get('src'), `${daemon}/a/art_4`);
    assert.deepEqual(plain(said().map((m) => m.params)), [{ role: 'user', content: [{ type: 'text', text: 'Adopt art_4' }] }]);
    view.emit(view.parent, 'null', { jsonrpc: '2.0', id: said()[0]!.id, result: { isError: true } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.elements.get('notice')!.hidden, false, 'the refusal is not said');
    assert.match(String((view.elements.get('addr') as { value?: string }).value ?? ''), /Adopt art_4/);
  });

  it('the view in a sidebar shows the artifact the library page opened in its frame, with a Library button back', () => {
    const view = liveView();
    const library = 'http://127.0.0.1:7000/_open-artifacts/home/library/';
    view.emit(view.parent, 'null', { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { kind: 'library', title: 'Open Artifacts', view_url: library } } });
    const frame = view.elements.get('page')!.contentWindow;
    // The page took no host_hello (another app's adapter declared its hosts), so a card navigated the frame itself.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: 'open-artifacts://artifact/art_3', id: 'art_3', title: 'Board', type: 'whiteboard' });
    assert.equal(view.classes.get('library'), false);
    assert.equal(view.elements.get('title')!.textContent, 'Board');
    assert.equal(view.elements.get('back')!.hidden, false);
    // The view asked its Shell to draw the way back; the bar waits for the answer.
    assert.equal(view.classes.get('bare'), true);
    // The Shell took no host either (the same adapters): the bar comes back, with its Library button.
    view.fire(4000);
    assert.equal(view.classes.get('bare'), false, 'no way back without the bar');
    // The Shell closed to the home page: back to the library, bar hidden.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'home_hello' });
    assert.equal(view.classes.get('library'), true);
    assert.equal(view.attrs.get('page')!.get('src'), library, 'the frame loaded again');
  });

  it('says why there is no artifact to show', () => {
    const failed = liveView();
    failed.host('ui/notifications/tool-result', { isError: true, content: [{ type: 'text', text: '{"error":{"code":"not_found","message":"No artifact here."}}' }] });
    assert.equal(failed.get('note').textContent, 'No artifact here.');
    const cancelled = liveView();
    cancelled.host('ui/notifications/tool-cancelled', { reason: 'user' });
    assert.match(cancelled.get('note').textContent, /cancelled/);
    // A result that came is not undone.
    cancelled.host('ui/notifications/tool-result', result.params);
    cancelled.host('ui/notifications/tool-cancelled', {});
    assert.equal(cancelled.get('meta').textContent, `docs · ${ARTIFACT.view_url}`);
  });

  it('offers Send comments to a host that names no message capability, and says Sent only when it took the message', async () => {
    const view = liveView();
    await view.connect({ openLinks: {} });
    view.host('ui/notifications/tool-result', result.params);
    assert.equal(view.get('send').hidden, false);
    click(view, 'send');
    await view.answer('ui/message', { result: { isError: true } });
    assert.equal(view.get('send').textContent, 'Send comments');
    assert.equal(view.get('notice').hidden, false);
    assert.match(view.get('addr').value, /ArtifactComments \{action: "read"/);
    click(view, 'close');
    assert.equal(view.get('notice').hidden, true);
    click(view, 'send');
    await view.answer('ui/message', { result: {} });
    assert.equal(view.get('send').textContent, 'Sent');
  });

  const PICTURE = { image: 'data:image/jpeg;base64,AQ==', page: 1, stamp: 's1' };
  const refuse = (view: ReturnType<typeof boot>) => view.fireEvent('securitypolicyviolation', { effectiveDirective: 'frame-src', blockedURI: ARTIFACT.view_url });

  it('shows a preview in the page\'s place when the host keeps the page out', async () => {
    const view = liveView();
    await view.connect({ openLinks: {}, serverTools: {} });
    view.host('ui/notifications/tool-result', result.params);
    refuse(view);
    // The whole notice stays until there is a picture.
    assert.deepEqual([view.classes.get('preview'), view.get('where').hidden, view.get('open2').hidden], [false, false, false]);
    assert.deepEqual(plain(view.sent('tools/call').at(-1)!.params), { name: 'ArtifactPreview', arguments: { url: ARTIFACT.url, page: 1 } });
    await view.answer('tools/call', { result: { structuredContent: PICTURE } });
    assert.deepEqual([view.classes.get('preview'), view.get('where').hidden, view.get('open2').hidden, view.get('retry').hidden], [true, true, true, true]);
    assert.equal(view.get('image').src, PICTURE.image);
    assert.match(view.get('why').textContent, /picture/);
  });

  it('keeps the notice when there is no preview either, and asks for none without server tools or for the library', async () => {
    const view = liveView();
    await view.connect({ openLinks: {}, serverTools: {} });
    view.host('ui/notifications/tool-result', result.params);
    refuse(view);
    await view.answer('tools/call', { result: { isError: true, content: [{ type: 'text', text: '{"error":{"code":"no_browser","message":"x"}}' }] } });
    assert.deepEqual([view.classes.get('preview'), view.get('where').hidden, view.get('open2').hidden], [false, false, false]);
    const closed = liveView();
    await closed.connect({ openLinks: {} });
    closed.host('ui/notifications/tool-result', result.params);
    refuse(closed);
    const library = liveView();
    await library.connect({ serverTools: {} });
    library.host('ui/notifications/tool-result', { structuredContent: { kind: 'library', view_url: 'http://127.0.0.1:7000/' } });
    refuse(library);
    assert.deepEqual([...closed.sent('tools/call'), ...library.sent('tools/call')], []);
  });

  it('gives a page that shows after all its place back', async () => {
    const view = liveView();
    await view.connect({ serverTools: {} });
    view.host('ui/notifications/tool-result', result.params);
    view.fire(15000);
    await view.answer('tools/call', { result: { structuredContent: PICTURE } });
    assert.deepEqual([view.classes.get('preview'), view.get('retry').hidden], [true, false]);
    view.emit(view.frame, 'http://127.0.0.1:7000', { openArtifacts: 'shell_hello', id: 'art_1', title: 'Notes', type: 'docs' });
    assert.deepEqual([view.classes.get('preview'), view.get('notice').hidden, view.pending(20000)], [false, true, 0]);
  });

  it('follows the place in the page: Open in browser, the model and what the host keeps', async () => {
    const view = liveView();
    await view.connect({ openLinks: {}, updateModelContext: {}, viewState: { maxBytes: 1000 } });
    view.host('ui/notifications/tool-result', result.params);
    const says = (data: unknown) => view.emit(view.frame, 'http://127.0.0.1:7000', data);
    says({ openArtifacts: 'shell_hello', id: 'art_1', title: 'Notes', type: 'docs' });
    says({ openArtifacts: 'place', hash: '#a' });
    view.fire(800);
    assert.deepEqual([view.sent('ui/update-model-context'), view.sent('ui/set-view-state')], [[], []], 'where it opened is no news');
    says({ openArtifacts: 'place', hash: '#b' });
    view.fire(400);
    view.fire(800);
    assert.match(view.sent('ui/update-model-context')[0]!.params.content[0].text, /at #b\.$/);
    assert.deepEqual(plain(view.sent('ui/set-view-state')[0]!.params), { state: { v: 1, url: ARTIFACT.url, place: '#b' } });
    click(view, 'open');
    assert.equal(view.sent('ui/open-link').at(-1)!.params.url, `${ARTIFACT.view_url}#b`);

    // Drawn again: at the place kept, for this artifact only.
    const again = liveView();
    await again.connect({}, { viewState: { v: 1, url: ARTIFACT.url, place: '#b' } });
    again.host('ui/notifications/tool-result', result.params);
    assert.deepEqual(again.get('page').loads, [`${ARTIFACT.view_url}#b`]);
    const other = liveView();
    await other.connect({}, { viewState: { v: 1, url: 'open-artifacts://artifact/art_2', place: '#b' } });
    other.host('ui/notifications/tool-result', result.params);
    assert.deepEqual(other.get('page').loads, [ARTIFACT.view_url]);
  });

  it('opens the artifact the library had open again', async () => {
    const view = liveView();
    await view.connect({}, { viewState: { v: 1, url: 'open-artifacts://artifact/art_7', place: '#slide-2', library: true, title: 'Deck', type: 'slides' } });
    view.host('ui/notifications/tool-result', { structuredContent: { kind: 'library', view_url: 'http://127.0.0.1:7000/_home/' } });
    assert.equal(view.get('page').loads.at(-1), 'http://127.0.0.1:7000/a/art_7#slide-2');
    assert.equal(view.get('title').textContent, 'Deck');
    click(view, 'back');
    assert.equal(view.get('page').loads.at(-1), 'http://127.0.0.1:7000/_home/');
  });

  /** A preview card with its first picture. */
  async function shownCard(caps: Record<string, unknown> = {}, page: Record<string, unknown> = {}, context: Record<string, unknown> = {}) {
    const card = previewCard();
    await card.connect(caps, context);
    card.host('ui/notifications/tool-result', result.params);
    await card.answer('tools/call', { result: { structuredContent: { ...PICTURE, count: 3, title: 'One', place: '#slide-~a', ...page } } });
    return card;
  }
  const asked = (card: ReturnType<typeof boot>) => card.sent('tools/call').map((call) => plain(call.params.arguments));

  it('the card asks whether the artifact changed, less and less often, and takes a new picture when it did', async () => {
    const card = await shownCard();
    const near = (ms: number) => [...Array(60).keys()].map((n) => ms - n).find((at) => card.pending(at)) ?? 0;
    const tick = async (ms: number, answer: unknown) => {
      const at = near(ms);
      assert.ok(at, `nothing waits ${ms} ms`);
      card.fire(at);
      await card.answer('tools/call', { result: { structuredContent: answer } });
    };
    await tick(20000, { unchanged: true, stamp: 's1' });
    assert.deepEqual(asked(card).at(-1), { url: ARTIFACT.url, page: 1, since: 's1' });
    await tick(40000, { unchanged: true, stamp: 's1' });
    await tick(80000, { ...PICTURE, image: 'data:image/jpeg;base64,Ag==', count: 2, title: 'Uno', stamp: 's2' });
    assert.deepEqual([card.get('image').src, card.get('caption').textContent, card.get('position').textContent], ['data:image/jpeg;base64,Ag==', 'Uno', '1 / 2']);
    await tick(20000, { unchanged: true, stamp: 's2' });
    assert.equal(asked(card).at(-1)!.since, 's2');
  });

  it('the card asks nothing of a daemon that gives no stamp', async () => {
    const card = await shownCard({}, { stamp: undefined });
    assert.equal(card.pending(20000), 0);
    assert.equal(card.sent('tools/call').length, 1);
  });

  it('the card shows a picture that came in content alone, and calls only for the person where each call is checked', async () => {
    const card = previewCard({ callsChecked: true });
    await card.connect();
    // Claude Code passes a result on without structuredContent once a PostToolUse hook has seen it.
    const answered = (said: unknown, data?: string) => ({ result: { content: [{ type: 'text', text: JSON.stringify(said) }, ...(data ? [{ type: 'image', data, mimeType: 'image/jpeg' }] : [])] } });
    card.host('ui/notifications/tool-result', answered(ARTIFACT).result);
    assert.equal(card.get('title').textContent, 'Notes');
    await card.answer('tools/call', answered({ page: 1, count: 3, title: 'One', stamp: 's1' }, 'Ag=='));
    assert.deepEqual([card.get('image').src, card.get('caption').textContent, card.get('position').textContent], ['data:image/jpeg;base64,Ag==', 'One', '1 / 3']);
    for (let ms = 19000; ms <= 20000; ms++) assert.equal(card.pending(ms), 0, 'it waits to ask for changes');
    card.click('send');
    assert.equal(card.sent('ui/message').length, 1);
    assert.equal(card.sent('tools/call').length, 1, 'it called without the person');
    card.click('next');
    assert.deepEqual(asked(card).at(-1), { url: ARTIFACT.url, page: 2 });
  });

  it('the card shows the picture that came with the result without a call, and asks for the other pages', async () => {
    const shown = (first: unknown) => ({ structuredContent: ARTIFACT, _meta: { 'open-artifacts/preview': first } });
    const card = previewCard({ callsChecked: true });
    await card.connect();
    card.host('ui/notifications/tool-result', shown({ ...PICTURE, page: 1, count: 3, title: 'One' }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([card.get('image').src, card.get('caption').textContent, card.get('position').textContent], [PICTURE.image, 'One', '1 / 3']);
    assert.deepEqual(card.sent('tools/call'), []);
    card.click('next');
    assert.deepEqual(asked(card), [{ url: ARTIFACT.url, page: 2 }]);
    await card.answer('tools/call', { result: { structuredContent: { ...PICTURE, page: 2, count: 3, title: 'Two' } } });
    card.click('refresh');
    assert.deepEqual(asked(card).at(-1), { url: ARTIFACT.url, page: 2 });
    // One without a picture is as none.
    const bare = previewCard({ callsChecked: true });
    await bare.connect();
    bare.host('ui/notifications/tool-result', shown({}));
    assert.deepEqual(asked(bare), [{ url: ARTIFACT.url, page: 1 }]);
  });

  it('the card tells the model and the host which page the person turned to, and comes back to it', async () => {
    const card = await shownCard({ updateModelContext: {}, viewState: { maxBytes: 1000 } });
    card.fire(800);
    assert.deepEqual(card.sent('ui/update-model-context'), []);
    card.click('next');
    await card.answer('tools/call', { result: { structuredContent: { ...PICTURE, page: 2, count: 3, title: 'Two', place: '#slide-~b' } } });
    card.fire(800);
    assert.match(card.sent('ui/update-model-context')[0]!.params.content[0].text, /page 2 of 3, "Two" \(#slide-~b\)/);
    // A host about to remove the card gets what is still to keep first.
    assert.deepEqual(card.sent('ui/set-view-state'), []);
    card.emit(card.parent, 'null', { jsonrpc: '2.0', id: 90, method: 'ui/resource-teardown', params: {} });
    assert.deepEqual(plain(card.sent('ui/set-view-state')[0]!.params), { state: { v: 1, url: ARTIFACT.url, page: 2 } });
    assert.equal(card.posted.some((p) => p.message.id === 90), false);
    await card.answer('ui/set-view-state', { result: {} });
    assert.ok(card.posted.some((p) => p.message.id === 90 && p.message.result));
    card.click('open');
    assert.equal(card.sent('ui/open-link')[0]!.params.url, `${ARTIFACT.view_url}#slide-~b`);

    const again = previewCard();
    await again.connect({ viewState: { maxBytes: 1000, readOnly: true } }, { viewState: { v: 1, url: ARTIFACT.url, page: 2 } });
    again.host('ui/notifications/tool-result', result.params);
    assert.deepEqual(asked(again), [{ url: ARTIFACT.url, page: 2 }]);
    // The page kept is gone: the first one, not an error.
    await again.answer('tools/call', { result: { isError: true, content: [{ type: 'text', text: '{"error":{"code":"no_page","message":"x"}}' }] } });
    assert.deepEqual(asked(again).at(-1), { url: ARTIFACT.url, page: 1 });
    again.click('next');
    again.fire(400);
    assert.deepEqual(again.sent('ui/set-view-state'), []);
  });

  it('the card says why there is no preview, and advises a refresh only when one can help', async () => {
    const words: Record<string, string> = {};
    for (const code of ['no_browser', 'not_found', 'unsupported', 'unavailable']) {
      const card = previewCard();
      await card.connect();
      card.host('ui/notifications/tool-result', result.params);
      await card.answer('tools/call', { result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code, message: 'x' } }) }] } });
      words[code] = card.get('status').textContent;
    }
    assert.match(words.no_browser!, /Chrome/);
    assert.deepEqual(Object.keys(words).filter((code) => /refresh/i.test(words[code]!)), ['unavailable']);
    const failed = previewCard();
    failed.host('ui/notifications/tool-result', { isError: true, content: [{ type: 'text', text: '{"error":{"message":"No artifact here."}}' }] });
    assert.equal(failed.get('status').textContent, 'No artifact here.');
  });

  it('the card keeps the picture\'s room while the first one loads, and only then', async () => {
    const card = previewCard();
    await card.connect();
    card.host('ui/notifications/tool-result', result.params);
    const status = card.get('status');
    assert.deepEqual([status.hidden, status.classes.has('first')], [false, true]);
    await card.answer('tools/call', { result: { structuredContent: PICTURE } });
    assert.deepEqual([status.hidden, status.classes.has('first')], [true, false]);
    const failed = previewCard();
    await failed.connect();
    failed.host('ui/notifications/tool-result', result.params);
    await failed.answer('tools/call', { result: { isError: true, content: [] } });
    assert.deepEqual([failed.get('status').hidden, failed.get('status').classes.has('first')], [false, false]);
  });

  it('Send comments spends no turn when there are none, and sends when there are or nobody knows', async () => {
    const card = await shownCard();
    card.click('send');
    assert.deepEqual(asked(card).at(-1), { url: ARTIFACT.url, comments: true });
    await card.answer('tools/call', { result: { structuredContent: { comments: 0 } } });
    assert.deepEqual([card.get('send').textContent, card.get('send').disabled], ['No comments yet', true]);
    assert.equal(card.sent('ui/message').length, 0);
    card.fire(4000);
    assert.deepEqual([card.get('send').textContent, card.get('send').disabled], ['Send comments', false]);

    const answers = [
      { result: { structuredContent: { comments: 2 } } },
      // A daemon from before this, which knows no such question; one that cannot tell.
      { result: { isError: true, content: [{ type: 'text', text: '{"error":{"code":"invalid_argument","message":"x"}}' }] } },
      { result: { structuredContent: {} } },
    ];
    for (const [i, answer] of answers.entries()) {
      card.click('send');
      await card.answer('tools/call', answer);
      assert.equal(card.sent('ui/message').length, i + 1);
      await card.answer('ui/message', { result: {} });
      assert.equal(card.get('send').textContent, 'Sent');
      card.fire(4000);
    }
  });

  it('the card has the daemon open the page where ChatGPT would drop its address, and offers it to copy when nothing opened', async () => {
    const shown = async (view_url: string) => {
      const card = previewCard();
      await card.connect({ openLinks: {} }, {}, { name: 'chatgpt', version: '1', client_type: 'codex_desktop' });
      card.host('ui/notifications/tool-result', { structuredContent: { ...ARTIFACT, view_url } });
      await card.answer('tools/call', { result: { structuredContent: { ...PICTURE, count: 2, title: 'One', place: '#slide-~a' } } });
      return card;
    };
    const card = await shown(ARTIFACT.view_url);
    card.click('open');
    assert.deepEqual(asked(card).at(-1), { url: ARTIFACT.url, open: '#slide-~a' });
    await card.answer('tools/call', { result: { structuredContent: { opened: true } } });
    assert.deepEqual([card.sent('ui/open-link').length, card.get('copy').hidden], [0, true]);
    // No screen here, nothing may open, or a daemon from before this.
    for (const answer of [{ structuredContent: { opened: false } }, { isError: true, content: [{ type: 'text', text: '{}' }] }]) {
      card.click('open');
      assert.equal(card.get('copy').hidden, true);
      await card.answer('tools/call', { result: answer });
      assert.deepEqual([card.get('copy').hidden, card.get('address').value], [false, `${ARTIFACT.view_url}#slide-~a`]);
    }
    // It opens a site's own address.
    const site = await shown('https://site.example/a/art_1');
    site.click('open');
    assert.deepEqual([site.sent('ui/open-link').at(-1)!.params.url, asked(site).length], ['https://site.example/a/art_1#slide-~a', 1]);
  });

  it('the card sends the comments, and offers the message to copy when the host refuses it', async () => {
    const card = await shownCard();
    card.click('send');
    await card.answer('tools/call', { result: { structuredContent: { comments: 1 } } });
    await card.answer('ui/message', { error: { code: -32601, message: 'no' } });
    assert.deepEqual([card.get('copy').hidden, card.get('send').textContent], [false, 'Send comments']);
    assert.match(card.get('address').value, /art_1/);
  });
});

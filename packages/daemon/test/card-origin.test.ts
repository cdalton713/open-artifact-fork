import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { CARD_HTML } from '../src/chatgpt.ts';
import { VIEW_HTML } from '../src/mcp-app.ts';

interface Posted {
  message: { id?: number; method?: string };
  origin: string;
}

function scriptOf(html: string): string {
  const start = html.indexOf('<script>');
  const end = html.lastIndexOf('</script>');
  assert.ok(start >= 0 && end > start);
  return html.slice(start + '<script>'.length, end);
}

/** Runs a card's or the view's script with a fake parent frame; `emit` delivers a message as if from `source`. */
function boot(html: string) {
  const posted: Posted[] = [];
  const listeners: ((event: { source: unknown; origin: string; data: unknown }) => void)[] = [];
  const toFrame: Posted[] = [];
  const frame = {
    name: 'frame',
    postMessage(message: Posted['message'], origin: string) {
      toFrame.push({ message, origin });
    },
  };
  const classes = new Map<string, boolean>();
  const elements = new Map<string, Record<string, unknown>>();
  const attrs = new Map<string, Map<string, string>>();
  const element = (id: string) => {
    let node = elements.get(id);
    if (!node) {
      const nodeAttrs = new Map<string, string>();
      attrs.set(id, nodeAttrs);
      node = {
        id,
        hidden: false,
        textContent: '',
        value: '',
        disabled: false,
        onclick: null,
        contentWindow: id === 'page' ? frame : undefined,
        classList: { toggle() {} },
        style: {},
        select() {},
        focus() {},
        getAttribute(name: string) {
          return nodeAttrs.get(name) ?? null;
        },
        setAttribute(name: string, val: string) {
          nodeAttrs.set(name, val);
        },
        removeAttribute(name: string) {
          nodeAttrs.delete(name);
        },
        addEventListener() {},
        cloneNode() {
          return node;
        },
        parentNode: { replaceChild() {} },
      };
      elements.set(id, node);
    }
    return node;
  };
  const parent = {
    postMessage(message: Posted['message'], origin: string) {
      posted.push({ message, origin });
    },
  };
  const context = vm.createContext({
    JSON,
    Promise,
    URL,
    setTimeout: () => 0,
    clearTimeout: () => {},
    parent,
    navigator: {},
    location: { href: 'https://view.example/view.html' },
    document: {
      documentElement: { setAttribute() {}, getAttribute: () => null },
      body: {
        classList: {
          toggle(name: string, force?: boolean) {
            classes.set(name, force === undefined ? !classes.get(name) : !!force);
          },
        },
        getBoundingClientRect: () => ({ height: 40 }),
      },
      getElementById: element,
      addEventListener() {},
    },
  });
  Object.assign(context, {
    window: context,
    addEventListener: (type: string, fn: (typeof listeners)[number]) => {
      if (type === 'message') listeners.push(fn);
    },
  });
  vm.runInContext(scriptOf(html), context);
  const emit = (source: unknown, origin: string, data: unknown) => {
    for (const listener of listeners) listener({ source, origin, data });
  };
  return { posted, toFrame, emit, parent, elements, classes, attrs };
}

/** Presses a button of the view (its `onclick`). */
function click(view: ReturnType<typeof boot>, id: string): void {
  const button = view.elements.get(id)!;
  (button.onclick as (this: unknown) => void).call(button);
}

const ARTIFACT = { url: 'open-artifacts://artifact/art_1', title: 'Notes', view_url: 'http://127.0.0.1:7000/a/art_1', type: 'docs' };
const result = { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: ARTIFACT } };

describe('the ChatGPT card and the MCP App view', () => {
  it('the card takes an artifact from its host frame only', () => {
    const card = boot(CARD_HTML);
    card.emit({}, 'https://evil.example', result);
    assert.equal(card.elements.get('title')?.textContent ?? '', '');
    card.emit(card.parent, 'null', result);
    assert.equal(card.elements.get('title')?.textContent, 'Notes');
  });

  it('the view answers its host frame, whatever its origin, and no other window', () => {
    const view = boot(VIEW_HTML.replaceAll('__OPEN_ARTIFACTS_VERSION__', JSON.stringify('0.0.0-test')));
    const before = view.posted.length;
    view.emit({}, 'https://evil.example', { jsonrpc: '2.0', id: 4, method: 'ping' });
    assert.equal(view.posted.length, before);
    // An MCP Apps host may frame the view from an opaque-origin sandbox.
    view.emit(view.parent, 'null', { jsonrpc: '2.0', id: 7, method: 'ping' });
    assert.equal(view.posted.length, before + 1);
    assert.equal(view.posted.at(-1)!.message.id, 7);
  });

  it('the view frames the library page full-bleed when ShowArtifact returns no artifact url', () => {
    const view = boot(VIEW_HTML.replaceAll('__OPEN_ARTIFACTS_VERSION__', JSON.stringify('0.0.0-test')));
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
    const view = boot(VIEW_HTML.replaceAll('__OPEN_ARTIFACTS_VERSION__', JSON.stringify('0.0.0-test')));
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

  it('the view in a sidebar shows the artifact the library page opened in its frame, with a Library button back', () => {
    const view = boot(VIEW_HTML.replaceAll('__OPEN_ARTIFACTS_VERSION__', JSON.stringify('0.0.0-test')));
    const library = 'http://127.0.0.1:7000/_open-artifacts/home/library/';
    view.emit(view.parent, 'null', { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { kind: 'library', title: 'Open Artifacts', view_url: library } } });
    const frame = view.elements.get('page')!.contentWindow;
    // The page took no host_hello (another app's adapter declared its hosts), so a card navigated the frame itself.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: 'open-artifacts://artifact/art_3', id: 'art_3', title: 'Board', type: 'whiteboard' });
    assert.equal(view.classes.get('library'), false);
    assert.equal(view.elements.get('title')!.textContent, 'Board');
    assert.equal(view.elements.get('back')!.hidden, false);
    // The Shell closed to the home page: back to the library, bar hidden.
    view.emit(frame, 'http://127.0.0.1:7000', { openArtifacts: 'home_hello' });
    assert.equal(view.classes.get('library'), true);
    assert.equal(view.attrs.get('page')!.get('src'), library, 'the frame loaded again');
  });
});

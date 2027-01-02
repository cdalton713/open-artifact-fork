import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { connectShell, keepEmbedInput } from '../src/shell.ts';

const SHELL = 'http://127.0.0.1:4100';
const PAGE = `http://127.0.0.1:4200/p/index.html?open_artifacts_shell=${encodeURIComponent(SHELL)}&open_artifacts_embed=1`;
const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

type Listener = (event: { origin: string; source: unknown; data: unknown }) => void;
let sent: Array<Record<string, unknown>>;
let listeners: Set<Listener>;
let parent: { postMessage(message: Record<string, unknown>): void };

function shellSays(data: unknown, from: { origin?: string; source?: unknown } = {}): void {
  for (const listener of [...listeners]) listener({ origin: SHELL, source: parent, ...from, data });
}

beforeEach(() => {
  sent = [];
  listeners = new Set();
  parent = { postMessage: (message) => void sent.push(message) };
  const window = {
    parent,
    addEventListener: (type: string, listener: Listener) => void (type === 'message' && listeners.add(listener)),
    removeEventListener: (type: string, listener: Listener) => void (type === 'message' && listeners.delete(listener)),
  };
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  Object.defineProperty(globalThis, 'location', { value: { href: PAGE }, configurable: true });
});

afterEach(() => {
  for (const [name, real] of [['window', realWindow], ['location', realLocation]] as const) {
    if (real) Object.defineProperty(globalThis, name, real);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('what the page around a framed page gives it', () => {
  it('is heard on every word, by those that listen', () => {
    const shell = connectShell();
    const heard: unknown[] = [];
    const stop = shell?.onEmbedInput?.((input) => void heard.push(input));
    shellSays({ openArtifacts: 'embed_input', input: { turns: 1 } });
    shellSays({ openArtifacts: 'embed_input', input: { turns: 1 } });
    stop?.();
    shellSays({ openArtifacts: 'embed_input', input: { turns: 2 } });
    assert.deepEqual(heard, [{ turns: 1 }, { turns: 1 }]);
    shell?.dispose();
  });

  it('waits for the first that listens, and only the last word of it', () => {
    const shell = connectShell();
    shellSays({ openArtifacts: 'embed_input', input: 1 });
    shellSays({ openArtifacts: 'embed_input', input: 2 });
    const heard: unknown[] = [];
    shell?.onEmbedInput?.((input) => void heard.push(input));
    assert.deepEqual(heard, [2]);
    shell?.dispose();
  });

  it('is kept while the page is not connected yet', () => {
    keepEmbedInput();
    shellSays({ openArtifacts: 'embed_input', input: 'early' });
    shellSays({ openArtifacts: 'embed_input', input: 'not theirs' }, { origin: 'http://127.0.0.1:9' });
    shellSays({ openArtifacts: 'embed_input', input: 'not theirs' }, { source: {} });
    assert.deepEqual(sent, [], 'keeping it says nothing to the Shell');
    const shell = connectShell();
    const heard: unknown[] = [];
    shell?.onEmbedInput?.((input) => void heard.push(input));
    assert.deepEqual(heard, ['early']);
    shell?.dispose();
    assert.equal(listeners.size, 0);
  });

  it('is nothing until something came, and answered with plain data', () => {
    const shell = connectShell();
    const heard: unknown[] = [];
    shell?.onEmbedInput?.((input) => void heard.push(input));
    shell?.embedEmit?.({ range: { taken: 0, least: 0, most: 4 } });
    assert.deepEqual(heard, []);
    assert.deepEqual(sent.map(({ openArtifacts, data }) => [openArtifacts, data]), [['embed_emit', { range: { taken: 0, least: 0, most: 4 } }]]);
    shell?.dispose();
  });
});

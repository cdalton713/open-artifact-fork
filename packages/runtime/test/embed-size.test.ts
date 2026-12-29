import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { connectShell } from '../src/shell.ts';

const SHELL = 'http://127.0.0.1:4100';
const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

let sent: Array<{ message: Record<string, unknown>; origin: string }>;

function openAt(href: string): void {
  Object.defineProperty(globalThis, 'location', { value: { href }, configurable: true });
}

beforeEach(() => {
  sent = [];
  const window = {
    parent: { postMessage: (message: Record<string, unknown>, origin: string) => void sent.push({ message, origin }) },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
});

afterEach(() => {
  for (const [name, real] of [['window', realWindow], ['location', realLocation]] as const) {
    if (real) Object.defineProperty(globalThis, name, real);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('the height a framed page asks for', () => {
  it('goes to the Shell alone, or takes the wish back', () => {
    openAt(`http://127.0.0.1:4200/p/index.html?open_artifacts_shell=${encodeURIComponent(SHELL)}&open_artifacts_embed=1`);
    const shell = connectShell();
    assert.ok(shell);
    shell.embedSize?.(492);
    shell.embedSize?.(null);
    const asked = sent.filter(({ message }) => message.openArtifacts === 'embed_size');
    assert.deepEqual(asked.map(({ message, origin }) => [message.height, origin]), [[492, SHELL], [null, SHELL]]);
    shell.dispose();
  });

  it('only includes the optional ratios when the card reports them', () => {
    openAt(`http://127.0.0.1:4200/p/index.html?open_artifacts_shell=${encodeURIComponent(SHELL)}&open_artifacts_card=read`);
    const shell = connectShell();
    assert.ok(shell);
    const tall = { shape: 1.2, across: 0.1, room: 0.6 };
    shell.embedSize?.(560, tall);
    shell.embedSize?.(400);
    const asked = sent.filter(({ message }) => message.openArtifacts === 'embed_size');
    assert.deepEqual(asked.map(({ message, origin }) => [message.height, message.tall, origin]), [[560, tall, SHELL], [400, undefined, SHELL]]);
    shell.dispose();
  });

  it('has nobody to ask on a page of its own', () => {
    openAt('http://127.0.0.1:4200/p/index.html');
    assert.equal(connectShell(), null);
  });
});

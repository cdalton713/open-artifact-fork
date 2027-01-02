/** Choosing which agent session gets a comment, as a page's Shell connection asks for it (`agent_target`). */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AgentTarget } from '@openartifactsai/protocol';
import { connectShell, type ShellConnection } from '../src/shell.ts';

const SHELL = 'http://127.0.0.1:4100';
const real = (['window', 'location'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const target: AgentTarget = { pick: 'p1', kind: 'session', agentName: 'Codex', label: 'Codex · Tests', note: 'It also gets later comments.' };
const rect = { x: 1, y: 2, width: 30, height: 20 };

let sent: Array<Record<string, unknown>>;
let listeners: Array<(event: unknown) => void>;
let shell: ShellConnection;
let parent: { postMessage(message: Record<string, unknown>): void };

const fromShell = (data: Record<string, unknown>, origin = SHELL) => listeners.forEach((listener) => listener({ source: parent, origin, data }));
const asked = () => sent.filter((message) => message.openArtifacts === 'agent_target');

beforeEach(() => {
  sent = [];
  listeners = [];
  parent = { postMessage: (message) => void sent.push(message) };
  const window = {
    parent,
    addEventListener: (type: string, listener: (event: unknown) => void) => void (type === 'message' && listeners.push(listener)),
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  Object.defineProperty(globalThis, 'location', { value: { href: `http://127.0.0.1:4200/p/index.html?open_artifacts_shell=${encodeURIComponent(SHELL)}` }, configurable: true });
  shell = connectShell()!;
});

afterEach(() => {
  shell.dispose();
  for (const [name, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('the choice of who gets a comment', () => {
  it('is offered once the Shell says so, and taken back when it stops', () => {
    const heard: unknown[] = [];
    shell.agentTarget!.onChange((now) => heard.push(now));
    assert.equal(shell.agentTarget!.offer, null);
    fromShell({ openArtifacts: 'chrome_hello', draws: [] });
    assert.equal(shell.agentTarget!.offer, null, 'a Shell from before it');
    fromShell({ openArtifacts: 'chrome_hello', draws: [], agentTarget: { choose: 'Choose' } });
    assert.deepEqual(shell.agentTarget!.offer, { choose: 'Choose' });
    fromShell({ openArtifacts: 'chrome_hello', draws: [], agentTarget: { choose: 'Choose' } });
    fromShell({ openArtifacts: 'chrome_hello', draws: [] });
    assert.equal(shell.agentTarget!.offer, null);
    assert.deepEqual(heard, [null, null], 'once for each change');
  });

  it('asks nothing where it is not offered', async () => {
    assert.deepEqual(await shell.agentTarget!.menu(rect), { is: 'dismissed' });
    assert.equal(asked().length, 0);
  });

  it('says what comments wait for, also where there is nobody to choose, and asks to go on', async () => {
    const waiting = { text: 'Claude isn’t listening now.', again: 'Open its session', fresh: 'New session in Claude Desktop' };
    fromShell({ openArtifacts: 'chrome_hello', agentWaiting: waiting });
    assert.equal(shell.agentTarget!.offer, null);
    assert.deepEqual(shell.agentTarget!.waiting, waiting);
    const again = shell.agentTarget!.again();
    void shell.agentTarget!.fresh();
    assert.deepEqual(asked().map((message) => message.op), ['again', 'fresh']);
    fromShell({ openArtifacts: 'agent_target_r', id: asked()[0]!.id, result: { is: 'applied', opened: true } });
    assert.deepEqual(await again, { is: 'applied', opened: true });
    // With a choice, what waits is part of the offer.
    fromShell({ openArtifacts: 'chrome_hello', agentTarget: { choose: 'Choose', waiting: { text: 'No session has this.' } }, agentWaiting: waiting });
    assert.deepEqual(shell.agentTarget!.waiting, { text: 'No session has this.' });
    fromShell({ openArtifacts: 'chrome_hello' });
    assert.equal(shell.agentTarget!.waiting, null);
  });

  it('matches each answer to its question', async () => {
    fromShell({ openArtifacts: 'chrome_hello', agentTarget: { choose: 'Choose' } });
    const menu = shell.agentTarget!.menu(rect, 'p0');
    const apply = shell.agentTarget!.apply('p1');
    const [first, second] = asked();
    assert.deepEqual([first!.op, first!.rect, first!.pick, second!.op, second!.pick], ['menu', rect, 'p0', 'apply', 'p1']);
    fromShell({ openArtifacts: 'agent_target_r', id: second!.id, result: { is: 'applied' } }, 'http://evil.example');
    fromShell({ openArtifacts: 'agent_target_r', id: second!.id, result: { is: 'applied' } });
    fromShell({ openArtifacts: 'agent_target_r', id: first!.id, result: { is: 'picked', target } });
    assert.deepEqual(await menu, { is: 'picked', target });
    assert.deepEqual(await apply, { is: 'applied' });
  });

  it('hears what a choice says later', () => {
    const heard: unknown[] = [];
    const stop = shell.agentTarget!.onChange((now) => heard.push(now));
    fromShell({ openArtifacts: 'agent_target_ev', target });
    stop();
    fromShell({ openArtifacts: 'agent_target_ev', target });
    assert.deepEqual(heard, [target]);
  });
});

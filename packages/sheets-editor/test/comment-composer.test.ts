/** Tests of what a sheet and its comment layer tell each other: a new comment's "Send to" box, and the open card's size. */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, it } from 'node:test';
import { roleAbilities, type ShellBridge } from '@openartifactsai/editor-kit';
import type { AgentStatus, CommentsCapability } from '@openartifactsai/runtime';
import { createHostComments } from '../src/comments/agent-ai-comments.ts';
import type { CommentsUi, CommentsUiPatch, CommentsUiState, PageComments } from '../src/comments/page-comments.ts';
import type { PageApi } from '../src/host/sheets-host.ts';

// What draws on the cells is React's; the comments themselves only ask it for the marks, and here there are none.
const CELLS: Record<string, string> = {
  './annotate.ts': 'export const areCellsGone = () => false, markingView = () => null, readMarksWith = () => {}, readyPictureFonts = () => {}, sheetAnnotate = undefined, sheetPlace = () => ({});',
  './card-places.ts': 'export const COMMENT_CARD_WIDTH = 300;',
  './comment-mode.ts': "export const COMMENT_MODE_ATTRIBUTE = 'data-comment-mode';",
  '../ui/keyboard-handoff.ts': "export const AWAITS_KEYBOARD_ATTRIBUTE = 'data-awaits-keyboard';",
};
registerHooks({
  resolve(specifier, context, next) {
    const drawn = context.parentURL?.endsWith('/comments/page-comments.ts') ? CELLS[specifier] : undefined;
    return drawn === undefined ? next(specifier, context) : { url: `data:text/javascript,${encodeURIComponent(drawn)}`, shortCircuit: true };
  },
});
const { startPageComments, useCommentCards, useComments } = await import('../src/comments/page-comments.ts');

/** The parts of a thing that a test uses, as the thing. */
const partly = <T>(parts: Partial<T>): T => parts as T;

const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const items = new Map<string, string>();
beforeEach(() => {
  items.clear();
  const value: Partial<Storage> = { getItem: (key) => items.get(key) ?? null, setItem: (key, text) => void items.set(key, text), removeItem: (key) => void items.delete(key) };
  Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

const agent = (available: boolean): AgentStatus => partly<AgentStatus>({ available, name: 'Agent' });

/** The comment layer of one sheet, with what the page hears from it. */
async function sheetComments(artifactId: string, agentStatus = agent(true)): Promise<{ ui: CommentsUi; heard: CommentsUiState[] }> {
  const element = partly<HTMLElement>({ toggleAttribute: () => true });
  const document = partly<Document>({ documentElement: element, activeElement: null, body: element, querySelector: () => null });
  const window = partly<Window>({
    document,
    location: partly<Location>({ search: '' }),
    innerWidth: 1000,
    innerHeight: 700,
    scrollX: 0,
    scrollY: 0,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 0,
  });
  const comments = startPageComments({
    capability: partly<CommentsCapability>({ list: async () => [], onChange: () => () => {} }),
    abilities: roleAbilities('owner'),
    bridge: partly<ShellBridge>({ setShellReport: () => {}, onShellCommand: () => () => {} }),
    agentStatus,
    onAgentStatus: () => () => {},
    artifactId,
    window,
  });
  const heard: CommentsUiState[] = [];
  return { ui: await comments.ui({ change: (state) => void heard.push(state) }), heard };
}

const boxOf = async (ui: CommentsUi, anchor: string, sendToAgent?: boolean): Promise<boolean | undefined> => {
  await ui.set({ composer: null });
  return (await ui.set({ composer: { anchor, at: { x: 10, y: 10 }, ...(sendToAgent === undefined ? {} : { sendToAgent }) } })).composer?.sendToAgent;
};

it('opens a comment as the person last left the box on this sheet, unless the page says how', async () => {
  const { ui } = await sheetComments('one');
  assert.equal(await boxOf(ui, 'A1'), false);
  useComments.getState().setSendNew(true, true);
  assert.equal(await boxOf(ui, 'A2'), true);
  assert.equal(await boxOf(ui, 'A3', false), false);
  assert.equal(await boxOf(ui, 'A4'), true, 'what the page says is for that comment alone');
  // The box moves with its cells: what was ticked meanwhile stays.
  useComments.getState().setSendNew(false);
  assert.equal((await ui.set({ composer: { anchor: 'A4', at: { x: 40, y: 10 } } })).composer?.sendToAgent, false);

  const other = await sheetComments('two');
  assert.equal(await boxOf(other.ui, 'A1'), false, 'another sheet has a choice of its own');
  assert.equal(await boxOf(other.ui, 'A2', true), true);
});

it('never opens ticked with no agent to send to', async () => {
  useComments.getState().setSendNew(true, true);
  const { ui } = await sheetComments('one', agent(false));
  assert.equal(await boxOf(ui, 'A1'), false);
  assert.equal(await boxOf(ui, 'A2', true), false);
});

it('tells how large the composer is, and nothing once it is closed', async () => {
  const { ui, heard } = await sheetComments('one');
  await boxOf(ui, 'A1');
  useCommentCards.setState({ size: { width: 300, height: 120 } });
  assert.deepEqual(heard.at(-1)?.composer?.size, { width: 300, height: 120 });
  useCommentCards.setState({ size: null });
  assert.equal(heard.at(-1)?.composer?.size, undefined);
  await ui.set({ composer: null });
});

it('asks for the agent only for a comment that is meant for it', async () => {
  const patches: CommentsUiPatch[] = [];
  const ui: CommentsUi = {
    set: async (patch) => (patches.push(patch), { comments: {}, composer: null }),
    focus: async () => true,
    exitMode: async () => true,
    release: () => {},
  };
  const page: PageApi = partly<PageApi>({ use: async () => partly<PageComments>({ available: true, ui: async () => ui }) as never });
  const comments = createHostComments(() => page, (fault) => assert.fail(String(fault)));
  comments.start({ told: () => {}, pointedAt: () => {}, picked: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const box = { anchor: 'A1', at: { x: 1, y: 2 }, label: 'A1', sheetNumber: 1 };
  comments.openBox({ ...box, isForAgent: false });
  comments.openBox({ ...box, isForAgent: true });
  assert.deepEqual(patches.map(({ composer }) => composer && 'sendToAgent' in composer && composer.sendToAgent), [false, true]);
});

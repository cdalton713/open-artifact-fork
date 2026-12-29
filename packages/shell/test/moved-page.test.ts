/**
 * The service started again: a tab left open runs on an address where nothing saves any more. The Shell asks for the
 * page's new address and opens it there by itself, unless something the person did would be lost.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { ApiError } from '../src/lib/api.ts';
import { lookForPage, type MovedPageEnv } from '../src/shell/moved-page.ts';
import { useShell } from '../src/shell/store.ts';

const OLD = 'http://127.0.0.1:4801/slides/before/';
const NEW = 'http://127.0.0.1:4801/slides/after/';
const boot: ShellBoot = {
  id: 'art_1', url: 'open-artifacts://artifact/art_1', title: 'Deck', type: 'slides', typeTitle: 'Slides', root: '/tmp/deck',
  page: OLD, pageUrl: OLD, pageKind: 'server', problem: null, empty: false, prompt: null, owner: null, agentName: 'Agent', userName: 'me', version: '1',
};
const initial = useShell.getState();

let answers: (ShellBoot | Error | (() => ShellBoot))[] = [];
let asked = 0;
let waited: number[] = [];
let opened = 0;
let reloads = 0;
let view = false;
let full = false;
let leaveFullScreen = (): void => undefined;
const env: MovedPageEnv = {
  boot: async (id) => {
    assert.equal(id, 'art_1');
    asked += 1;
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer() : answer;
  },
  wait: async (ms) => void waited.push(ms),
  opened: () => void (opened += 1),
  reload: () => void (reloads += 1),
  asView: () => view,
  fullScreen: () => full,
  windowed: () => new Promise((resolve) => (leaveFullScreen = () => ((full = false), resolve()))),
};

beforeEach(() => {
  answers = [{ ...boot, page: NEW, pageUrl: NEW }];
  asked = 0;
  waited = [];
  opened = 0;
  reloads = 0;
  view = false;
  full = false;
  useShell.getState().setBoot(boot);
});
afterEach(() => useShell.setState(initial, true));

const page = (): string | null | undefined => useShell.getState().boot?.page;

test('a page at an address from before the restart opens at its new one by itself', async () => {
  await lookForPage(env);
  assert.deepEqual([page(), opened, reloads, useShell.getState().pageMoved], [NEW, 1, 0, null]);
});

test('the same address: nothing happens, also when only its query or fragment differs', async () => {
  const gen = useShell.getState().bootGen;
  answers = [boot, { ...boot, page: `${OLD}?lang=ko#s2` }];
  await lookForPage(env);
  await lookForPage(env);
  assert.deepEqual([useShell.getState().bootGen, asked], [gen, 2]);
});

test('work that is not saved stays on screen, with a line that offers to load the page again', async () => {
  for (const report of [{ saved: 'unsaved' }, { saved: 'waiting' }, { saved: 'saving' }, { saved: 'reconnecting', leaveLosesWork: true }] as const) {
    useShell.getState().setBoot(boot);
    useShell.setState({ report });
    await lookForPage(env);
    assert.deepEqual([page(), useShell.getState().pageMoved], [OLD, { upgraded: false }], JSON.stringify(report));
    // Saved later or not, the page goes only when the person says so.
    useShell.setState({ report: { saved: 'saved' } });
    assert.equal(page(), OLD);
  }
  useShell.getState().setBoot({ ...boot, page: NEW });
  assert.equal(useShell.getState().pageMoved, null, 'the line goes with the old page');
});

test('a page that fills the screen is not taken away, and nothing is said over it: it opens again after', async () => {
  full = true;
  const looked = lookForPage(env);
  while (!asked) await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([page(), useShell.getState().pageMoved, opened], [OLD, null, 0]);
  leaveFullScreen();
  await looked;
  assert.deepEqual([page(), opened, asked], [NEW, 1, 2], 'the address is asked for once more: the one found may have ended');
});

test('once it was said, nobody asks again: the page keeps trying its old address every two seconds', async () => {
  useShell.setState({ report: { saved: 'unsaved' } });
  for (let i = 0; i < 3; i++) await lookForPage(env);
  assert.deepEqual([page(), asked], [OLD, 1]);
});

test('another version of the service loads the whole Shell again, except in a view an app opened', async () => {
  answers = [{ ...boot, page: NEW, version: '2' }];
  await lookForPage(env);
  assert.deepEqual([page(), reloads], [OLD, 1]);

  view = true;
  await lookForPage(env);
  assert.deepEqual([page(), reloads], [NEW, 1]);

  view = false;
  useShell.getState().setBoot(boot);
  useShell.setState({ report: { saved: 'unsaved' } });
  await lookForPage(env);
  assert.deepEqual([reloads, useShell.getState().pageMoved], [1, { upgraded: true }]);
});

test('it goes on asking while the service is not ready, and never shows that as a problem', async () => {
  answers = [new Error('no'), { ...boot, page: null, problem: 'The type server did not start.' }, { ...boot, page: NEW }];
  await lookForPage(env);
  assert.deepEqual([page(), asked, waited, useShell.getState().bootError], [NEW, 3, [1_000, 2_000], null]);

  useShell.getState().setBoot(boot);
  answers = [new Error('no')];
  asked = 0;
  await lookForPage(env);
  assert.deepEqual([page(), asked], [OLD, 7], 'it gives up after a minute, with the page as it was');
});

test('what a call of the page hears: open where it is, somewhere else or nowhere, or not known yet', async () => {
  answers = [boot];
  assert.equal(await lookForPage(env), 'open');
  answers = [new Error('no'), boot];
  assert.equal(await lookForPage(env), 'open');
  answers = [new Error('no')];
  assert.equal(await lookForPage(env), 'later');
  useShell.setState({ report: { saved: 'unsaved' } });
  answers = [{ ...boot, page: NEW }];
  assert.equal(await lookForPage(env), 'gone');
  assert.equal(await lookForPage(env), 'gone', 'it was said that the page moved');
  useShell.getState().setBoot(boot);
  assert.equal(await lookForPage(env), 'gone', 'the page opened at its new address: this one has ended');
});

test('an artifact that is gone is not asked for again', async () => {
  answers = [new ApiError('not_found', 'gone', 404)];
  assert.equal(await lookForPage(env), 'gone');
  assert.deepEqual([page(), asked], [OLD, 1]);
});

test('a page whose opening failed while the service was away opens', async () => {
  useShell.getState().setBoot({ ...boot, page: null, problem: 'Could not open.' }, null, true);
  await lookForPage(env);
  assert.deepEqual([page(), useShell.getState().canRetry], [NEW, false]);
});

test('nobody asks for a page that is just being opened, on a site, of a type server, or in the trash', async () => {
  for (const [given, more] of [
    [{ ...boot, page: null, pending: true }, {}],
    [{ ...boot, cloud: {} as NonNullable<ShellBoot['cloud']> }, {}],
    [{ ...boot, typeServer: { role: 'viewer' } as NonNullable<ShellBoot['typeServer']> }, {}],
    [boot, { trashed: 'Deck' }],
  ] as const) {
    useShell.getState().setBoot(given as ShellBoot);
    useShell.setState(more);
    await lookForPage(env);
  }
  assert.equal(asked, 0);
});

test('one look at a time, and an answer for a page that was opened again meanwhile is dropped', async () => {
  const again = { ...boot, page: 'http://127.0.0.1:4801/slides/third/' };
  answers = [() => (useShell.getState().setBoot(again), { ...boot, page: NEW })];
  await Promise.all([lookForPage(env), lookForPage(env)]);
  assert.deepEqual([page(), asked], [again.page, 1]);
});

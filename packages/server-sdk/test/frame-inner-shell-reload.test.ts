/**
 * The inner shell (client/shell.ts) as a new version of the page loads: the last one stays in front until the new one
 * has something to look at, a page is given the time its person's input method needs, and the page hears which request
 * the person waits for.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { innerShell, turns, type InnerShellOptions, type Shell } from './inner-shell-vm.ts';

/** A clock the test moves on. */
function clock() {
  let now = 0;
  let last = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms = 0): unknown => (due.set(++last, { at: now + ms, fn }), last),
      clearTimeout: (id: unknown): void => void due.delete(id as number),
    },
    /** `ms` pass. */
    pass(ms: number): void {
      now += ms;
      for (const [id, { at, fn }] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (at > now || !due.delete(id)) continue;
        fn();
      }
    },
  };
}

/** A page that is up, and the clock. */
async function up(options: InnerShellOptions = {}): Promise<{ shell: Shell; pass: (ms: number) => void }> {
  const { timers, pass } = clock();
  const shell = await innerShell({}, { ...options, timers });
  shell.page({ __frame_connect: true });
  shell.page({ __frame_ready: true });
  await turns();
  return { shell, pass };
}
const changed = (shell: Shell, ver: string): void => shell.streams[0].onmessage({ data: JSON.stringify({ t: 'files', ver, paths: ['index.html'] }) });
/** The files change, and the page has taken down what it puts back: the new version starts to load. */
async function next(shell: Shell, pass: (ms: number) => void, ver = 'v2'): Promise<void> {
  changed(shell, ver);
  pass(0);
  await turns();
  const asked = shell.toPage.findLast((m) => m.__frame_hot_capture);
  if (asked) shell.page({ __frame_hot_state: true, gen: asked.gen });
  await turns();
}
/** Which of the page's frames are there, by their versions. */
const versions = (shell: Shell): string[] => shell.frames().filter((frame) => !frame.removed).map((frame) => /\/_f\/([^/]+)\//.exec(String(frame.src))![1]!);

describe('the version a change of the files brings', () => {
  it('is behind the last one until it has drawn', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    assert.deepEqual(versions(shell), ['v1', 'v2']);
    shell.toPage.length = 0;
    shell.page({ __frame_connect: true });
    pass(1000);
    assert.deepEqual(versions(shell), ['v1', 'v2'], 'one that only started is still blank');
    assert.equal(shell.toPage.some((m) => m.__frame_in_front), false);
    assert.equal(shell.toPage.findLast((m) => m.__frame_init).__frame_init.inFront, false);
    shell.page({ __frame_drawn: true });
    assert.deepEqual(versions(shell), ['v2']);
    assert.equal(shell.toPage.at(-1).__frame_in_front, true);
    shell.page({ __frame_connect: true });
    assert.equal(shell.toPage.findLast((m) => m.__frame_init).__frame_init.inFront, true, 'a page that loads itself again');
  });

  it('comes to the front when it is ready, or after six seconds, without having drawn', async () => {
    const ready = await up();
    await next(ready.shell, ready.pass);
    ready.shell.page({ __frame_connect: true });
    ready.shell.page({ __frame_ready: true });
    assert.deepEqual(versions(ready.shell), ['v2']);

    const slow = await up();
    await next(slow.shell, slow.pass);
    slow.shell.page({ __frame_connect: true });
    slow.pass(5900);
    assert.deepEqual(versions(slow.shell), ['v1', 'v2']);
    slow.pass(200);
    assert.deepEqual(versions(slow.shell), ['v2']);
  });

  it('waits behind it while it puts its own state back (`hot.ready`)', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    shell.page({ __frame_connect: true });
    shell.page({ __frame_reveal_hold: true });
    shell.page({ __frame_drawn: true });
    shell.page({ __frame_ready: true });
    assert.deepEqual(versions(shell), ['v1', 'v2']);
    shell.page({ __frame_reveal_ready: true });
    assert.deepEqual(versions(shell), ['v2']);
  });

  it('comes to the front once its state is back, though something in it still loads', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    shell.page({ __frame_connect: true });
    shell.page({ __frame_reveal_hold: true });
    shell.page({ __frame_drawn: true });
    shell.page({ __frame_reveal_ready: true });
    assert.deepEqual(versions(shell), ['v2']);
  });

  it('comes to the front as its load ends when it says nothing at all', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    shell.frames().at(-1).fire('load');
    assert.deepEqual(versions(shell), ['v2']);
  });

  it('gives way to a later one, with the page the person sees still in front and not asked again', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    shell.page({ __frame_connect: true });
    shell.toPage.length = 0;
    await next(shell, pass, 'v3');
    assert.deepEqual(versions(shell), ['v1', 'v3']);
    assert.equal(shell.toPage.some((m) => m.__frame_hot_capture), false);
  });

  it('is told apart from a page that is on the screen and still loads: that one is asked what it keeps', async () => {
    const { shell, pass } = await up();
    await next(shell, pass);
    shell.page({ __frame_connect: true });
    shell.page({ __frame_drawn: true });
    shell.toPage.length = 0;
    changed(shell, 'v3');
    await turns();
    assert.equal(shell.toPage.filter((m) => m.__frame_hot_capture).length, 1);
  });
});

describe('a page whose files change while the person composes text', () => {
  it('has a quarter of a second to answer, and one and three quarters when it says it waits', async () => {
    const quick = await up();
    changed(quick.shell, 'v2');
    await turns();
    quick.pass(250);
    assert.deepEqual(versions(quick.shell), ['v1', 'v2']);

    const { shell, pass } = await up();
    changed(shell, 'v2');
    await turns();
    const { gen } = shell.toPage.findLast((m) => m.__frame_hot_capture);
    shell.page({ __frame_hot_held: true, gen });
    pass(1700);
    assert.deepEqual(versions(shell), ['v1']);
    shell.page({ __frame_hot_state: true, gen });
    assert.deepEqual(versions(shell), ['v1', 'v2'], 'as soon as it is done');

    const never = await up();
    changed(never.shell, 'v2');
    await turns();
    never.shell.page({ __frame_hot_held: true, gen: never.shell.toPage.findLast((m) => m.__frame_hot_capture).gen });
    never.pass(1750);
    assert.deepEqual(versions(never.shell), ['v1', 'v2']);
  });
});

describe('the request the person waits for', () => {
  const asked = (shell: Shell): unknown[] => shell.toPage.filter((m) => m.__frame_asked).map((m) => m.id);
  /** What init said of it: a page's own script may start after a message has come. */
  const atStart = (shell: Shell): unknown => shell.toPage.findLast((m) => m.__frame_init).__frame_init.asked;

  it('is told to the page as the Shell names it, and to each new version', async () => {
    const { shell, pass } = await up({ outer: true });
    assert.deepEqual([asked(shell), atStart(shell)], [[], undefined], 'a Shell that did not greet says nothing of it');
    shell.outer({ openArtifacts: 'chrome_hello', draws: [], asked: 'r1' });
    assert.deepEqual(asked(shell), ['r1']);
    await next(shell, pass);
    shell.page({ __frame_connect: true });
    assert.equal(atStart(shell), 'r1');
    shell.outer({ openArtifacts: 'chrome_hello', draws: [] });
    assert.equal(asked(shell).at(-1), null);
  });
});

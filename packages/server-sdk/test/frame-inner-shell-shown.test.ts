/**
 * What the inner shell (client/shell.ts) tells the page of being shown, in a vm (`inner-shell-vm.ts`): an app that put
 * the artifact away and keeps it loaded (`shown: false` in the Shell's hello) is not a browser tab in the background.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { innerShell, turns, type Shell } from './inner-shell-vm.ts';

const visible = (shell: Shell): unknown[] => shell.toPage.filter((m) => m.__frame_host_visible).map((m) => m.__frame_host_visible);

describe('an artifact its app puts away', () => {
  it('is told to the page as it changes, and in its init when it loads away', async () => {
    const shell = await innerShell({}, { outer: true });
    shell.page({ __frame_connect: true });
    await turns();
    assert.deepEqual(visible(shell), [{ visible: true, shown: true }]);
    assert.equal(shell.toPage.find((m) => m.__frame_init).__frame_init.hostShown, true);
    shell.outer({ openArtifacts: 'chrome_hello', draws: [] });
    await turns();
    assert.equal(visible(shell).length, 1, 'an app that says nothing of it shows it');
    shell.outer({ openArtifacts: 'chrome_hello', draws: [], shown: false });
    shell.outer({ openArtifacts: 'chrome_hello', draws: [], shown: false, theme: { scheme: 'dark' } });
    await turns();
    assert.deepEqual(visible(shell).slice(1), [{ visible: false, shown: false }], 'once, not with each hello');
    shell.page({ __frame_connect: true });
    await turns();
    const init = shell.toPage.filter((m) => m.__frame_init).at(-1).__frame_init;
    assert.deepEqual([init.hostVisible, init.hostShown], [false, false], 'a page that loads again meanwhile');
    shell.outer({ openArtifacts: 'chrome_hello', draws: [] });
    await turns();
    assert.deepEqual(visible(shell).at(-1), { visible: true, shown: true });
  });
});

describe('a window the page asks for', () => {
  const asked = { __frame_nav: true, url: 'https://prices.example.test/list', newTab: true, windowOpen: true };
  const opened = async (session: Record<string, unknown>, message: Record<string, unknown>): Promise<unknown[]> => {
    const shell = await innerShell({}, { outer: true, session });
    shell.page({ __frame_connect: true });
    shell.page(message);
    await turns();
    return shell.anchors().map((a) => a.href);
  };

  it('is opened by the shell only for a page whose frame may open none', async () => {
    assert.deepEqual(await opened({ sandbox: 'allow-scripts allow-same-origin' }, asked), ['https://prices.example.test/list']);
    assert.deepEqual(await opened({}, asked), [], 'the browser opened it already, or blocked it');
    assert.deepEqual(await opened({}, { ...asked, windowOpen: undefined }), ['https://prices.example.test/list'], 'a link');
  });
});

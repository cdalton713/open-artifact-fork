/**
 * The keyboard between the inner shell (client/shell.ts) and its page, in a vm (`inner-shell-vm.ts`): the shortcuts the
 * page hands over, printing with one of them, the Escape that is the comments', the focus that stopped at the shell,
 * and when the page says where the person's selection is.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { innerShell, turns, type InnerShellOptions, type Shell } from './inner-shell-vm.ts';

const COMMENT_KEY = { id: 'toggle_comment_mode', key: 'KeyC', alt: true, skipInEditable: true };
const PAGE = { key: 'page', canExport: true, comments: { available: true, count: 0 }, grants: [], configs: {}, capabilities: {} };

const open = async ({ session, ...opts }: InnerShellOptions = {}): Promise<Shell> => {
  const shell = await innerShell({}, { outer: true, session: { ...PAGE, ...session }, ...opts });
  shell.page({ __frame_connect: true });
  await turns();
  return shell;
};
const hostKeys = (shell: Shell): unknown => shell.toPage.find((m) => m.__frame_init)?.__frame_init.hostKeys;
const prints = (shell: Shell): number => shell.toPage.filter((m) => m.__frame_chrome_cmd && m.cmd === 'export' && m.format === 'print').length;
/** What the shell leaves for after the browser has moved the focus. */
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));

describe('the print shortcut in a page', () => {
  it('is handed over for a page the shell can print: Cmd+P on a Mac, Ctrl+P elsewhere', async () => {
    assert.deepEqual(hostKeys(await open({ navigator: { platform: 'MacIntel' } })), [COMMENT_KEY, { id: 'print', key: 'p', meta: true }]);
    assert.deepEqual(hostKeys(await open({ navigator: { platform: 'Win32' } })), [COMMENT_KEY, { id: 'print', key: 'p', ctrl: true }]);
  });

  it('stays the browser’s where the page may not be exported, and in a page inside another', async () => {
    assert.deepEqual(hostKeys(await open({ session: { canExport: false } })), [COMMENT_KEY]);
    assert.deepEqual(hostKeys(await open({ query: { open_artifacts_embed: '1' } })), [COMMENT_KEY]);
  });

  it('prints the page once, while the page has the keyboard', async () => {
    const shell = await open();
    shell.page({ __frame_host_key: true, id: 'print' });
    await turns();
    assert.equal(prints(shell), 0, 'the page does not have it');
    shell.focusFrame(true);
    shell.page({ __frame_host_key: true, id: 'print' });
    shell.page({ __frame_host_key: true, id: 'print' });
    shell.page({ __frame_host_key: true, id: 'save' });
    await turns();
    assert.equal(prints(shell), 1);
  });
});

describe('an Escape in the page', () => {
  it('ends comment mode, and only the next one is the board’s', async () => {
    const shell = await open();
    shell.focusFrame(true);
    const left = (): number => shell.toOuter.filter((m) => m.openArtifacts === 'embed_escape').length;
    const escape = (): void => {
      shell.page({ __frame_embed_escape: true });
      shell.page({ __frame_escape: true });
    };
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    escape();
    assert.equal(left(), 0);
    escape();
    assert.equal(left(), 1);
  });
});

describe('the focus that stopped at the shell', () => {
  const returned = (shell: Shell): number => shell.toPage.filter((m) => m.__frame_return_focus === true).length;

  it('goes on to the page, which hears that the person is back', async () => {
    const shell = await open();
    shell.focusWindow(true);
    assert.equal(returned(shell), 0, 'not while it may still be on its way');
    await settle();
    assert.equal(returned(shell), 1);
  });

  it('does not when the page itself has it by then', async () => {
    const shell = await open();
    shell.focusWindow(true);
    shell.focusWindow(false);
    await settle();
    assert.equal(returned(shell), 0);
  });
});

describe('the page’s selection', () => {
  const asked = (shell: Shell): unknown => shell.toPage.findLast((m) => '__frame_selected_ask' in m)?.__frame_selected_ask;

  it('is asked for once a page that takes comments shows', async () => {
    const shell = await open();
    shell.page({ __frame_ready: true });
    await turns();
    assert.equal(asked(shell), true);
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: true });
    assert.equal(asked(shell), false, 'comment mode has its own way');
    shell.outer({ openArtifacts: 'chrome_cmd', cmd: 'comments_mode', on: false });
    assert.equal(asked(shell), true);
  });

  it('is not in another type’s editor, without comments, or in a page inside another', async () => {
    for (const opts of [{ session: { key: 'slides' } }, { session: { comments: { available: false, count: 0 } } }, { query: { open_artifacts_embed: '1' } }]) {
      const shell = await open(opts);
      shell.page({ __frame_ready: true });
      await turns();
      assert.notEqual(asked(shell), true);
    }
  });
});

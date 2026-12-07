/** What a server tells the owner's Shell of its computer (`ShellBoot.computer`). */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasScreen, shellComputer } from '../src/index.ts';

test('a Mac or a Windows computer has a screen; elsewhere only with a display', () => {
  assert.equal(hasScreen('darwin', {}), true);
  assert.equal(hasScreen('win32', {}), true);
  assert.equal(hasScreen('linux', {}), false);
  assert.equal(hasScreen('linux', { DISPLAY: ':0' }), true);
  assert.equal(hasScreen('linux', { WAYLAND_DISPLAY: 'wayland-0' }), true);
  assert.equal(hasScreen('freebsd', { DISPLAY: '' }), false);
});

test('the computer says its system, its screen and, when set, where exports go', () => {
  assert.deepEqual(shellComputer('linux', {}), { platform: 'linux', screen: false });
  assert.deepEqual(shellComputer('darwin', {}), { platform: 'darwin', screen: true });
  assert.deepEqual(shellComputer('darwin', { OPEN_ARTIFACTS_DOWNLOADS: 'browser' }), { platform: 'darwin', screen: true, downloads: 'browser' });
  assert.deepEqual(shellComputer('linux', { OPEN_ARTIFACTS_DOWNLOADS: ' Folder ' }), { platform: 'linux', screen: false, downloads: 'folder' });
  // Anything else is not a choice: the Shell decides as if it were unset.
  assert.deepEqual(shellComputer('linux', { OPEN_ARTIFACTS_DOWNLOADS: 'yes', DISPLAY: ':1' }), { platform: 'linux', screen: true });
});

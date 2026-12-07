/** Where the owner's exports go: the serving computer's Downloads folder, or this browser's own download. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { browserPlatform, savesInBrowser, type BrowserSide } from '../src/shell/export-place.ts';

const UA = {
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  chromeOs: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

type Boot = Pick<ShellBoot, 'computer' | 'typeServer' | 'cloud'>;
const here: BrowserSide = { hostname: '127.0.0.1', platform: 'darwin', appView: false };
const mac: Boot = { computer: { platform: 'darwin', screen: true } };
const server: Boot = { computer: { platform: 'linux', screen: false } };

describe('browserPlatform', () => {
  it('names the system as the computer would, or a name no computer has', () => {
    assert.equal(browserPlatform(UA.windowsEdge), 'win32');
    assert.equal(browserPlatform(UA.macChrome), 'darwin');
    assert.equal(browserPlatform(UA.linuxFirefox), 'linux');
    assert.equal(browserPlatform(UA.android), 'android');
    assert.equal(browserPlatform(UA.iphone), 'ios');
    assert.equal(browserPlatform(UA.chromeOs), 'chromeos');
    assert.equal(browserPlatform('curl/8.7.1'), null);
    assert.equal(browserPlatform(''), null);
  });
});

describe('savesInBrowser', () => {
  it('keeps the folder for the person at the computer', () => {
    assert.equal(savesInBrowser(mac, here), false);
    assert.equal(savesInBrowser(mac, { ...here, hostname: 'localhost' }), false);
    assert.equal(savesInBrowser({ computer: { platform: 'linux', screen: true } }, { ...here, platform: 'linux' }), false);
    // A browser whose system cannot be told is no sign of another device.
    assert.equal(savesInBrowser(mac, { ...here, platform: null }), false);
  });

  // 2026-11-30 (#79): an export from a Windows browser landed in the Downloads folder of the Linux server it reached
  // through a forwarded port, where the person could not open it.
  it('saves in the browser when the computer has no screen', () => {
    assert.equal(savesInBrowser(server, { hostname: '127.0.0.1', platform: 'win32', appView: false }), true);
    assert.equal(savesInBrowser(server, { hostname: 'localhost', platform: 'linux', appView: false }), true);
  });

  it('saves in the browser on another system than the computer', () => {
    assert.equal(savesInBrowser(mac, { ...here, platform: 'win32' }), true);
    assert.equal(savesInBrowser(mac, { ...here, platform: 'ios' }), true);
    // A Linux inside Windows, or a container on a Mac: its folder is not the one the person opens.
    assert.equal(savesInBrowser({ computer: { platform: 'linux', screen: true } }, { ...here, platform: 'win32' }), true);
  });

  it('saves in the browser at an address that is not this computer', () => {
    assert.equal(savesInBrowser(mac, { ...here, hostname: '192.168.1.20' }), true);
    assert.equal(savesInBrowser(mac, { ...here, hostname: 'box.tailnet.ts.net' }), true);
    assert.equal(savesInBrowser(mac, { ...here, hostname: 'art-1.frame.localhost' }), false);
  });

  it("keeps the folder in an agent app's view, which may drop a download", () => {
    assert.equal(savesInBrowser(server, { hostname: '127.0.0.1', platform: 'win32', appView: true }), false);
    assert.equal(savesInBrowser(mac, { ...here, platform: 'win32', appView: true }), false);
  });

  it('takes what the computer was told, in a view too', () => {
    const browser: Boot = { computer: { platform: 'darwin', screen: true, downloads: 'browser' } };
    const folder: Boot = { computer: { platform: 'linux', screen: false, downloads: 'folder' } };
    assert.equal(savesInBrowser(browser, here), true);
    assert.equal(savesInBrowser(browser, { ...here, appView: true }), true);
    assert.equal(savesInBrowser(folder, { hostname: '10.0.0.5', platform: 'win32', appView: false }), false);
  });

  it('leaves a guest, a cloud host and an older server as they were', () => {
    const away: BrowserSide = { hostname: '127.0.0.1', platform: 'win32', appView: false };
    assert.equal(savesInBrowser({}, away), false);
    assert.equal(savesInBrowser({ ...server, typeServer: { role: 'editor' } }, away), false);
    assert.equal(savesInBrowser({ ...server, typeServer: { role: 'owner' } }, away), true);
    assert.equal(savesInBrowser({ ...server, cloud: {} as NonNullable<ShellBoot['cloud']> }, away), false);
  });
});

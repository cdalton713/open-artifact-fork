/**
 * Where the owner's exports go when this computer's own Shell is open: the Downloads folder of the computer that
 * serves it (the page's server saves the file and says where), or this browser's own download.
 *
 * The folder is right while the person sits at that computer. A browser on another device reaches the same Shell as
 * the owner too (a forwarded port, a proxy in front of the daemon), and a file saved there lands on a disk the person
 * cannot open. The server cannot tell the two apart, so the Shell does, from what is certain:
 *
 *  - the computer has no screen (a server, a container): nobody looks at a page there;
 *  - this browser runs on another operating system than the computer (which also covers a Linux inside Windows or a
 *    container on a desktop: their Downloads folder is not the one the person opens);
 *  - the Shell's address is not this computer's loopback (a proxy that gives it a name on the network).
 *
 * Inside an agent app's view (framed, or opened with a view ticket) the folder stays: such views often drop a download
 * without a word, and the app is told where the file went (`saved_file`). Where none of the signs shows (the same
 * system on both ends of a tunnel), `OPEN_ARTIFACTS_DOWNLOADS=browser` in the daemon's environment says it, and
 * `folder` turns the rule off; either is taken as said, in a view too.
 *
 * Pure: the caller reads the browser.
 */

import type { ShellBoot } from '@openartifactsai/protocol';
import { isLoopbackHost } from '../lib/site-models.ts';

/** What the Shell reads from its own browser. */
export interface BrowserSide {
  /** The Shell's host name (`location.hostname`). */
  hostname: string;
  /** The browser's operating system as Node would name it, or null when it cannot be told ({@link browserPlatform}). */
  platform: string | null;
  /** The Shell is in an agent app's view: framed by another window, or opened with a view ticket. */
  appView: boolean;
}

/**
 * The operating system in a user agent, in Node's names where it has one (`win32`, `darwin`, `linux`), else a name of
 * its own (`android`, `ios`, `chromeos`: never the computer's), or null. A tablet that asks for desktop pages says
 * it is a Mac, and reads as one.
 */
export function browserPlatform(userAgent: string): string | null {
  if (/\bAndroid\b/i.test(userAgent)) return 'android';
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return 'ios';
  if (/\bCrOS\b/.test(userAgent)) return 'chromeos';
  if (/\bWindows\b/i.test(userAgent)) return 'win32';
  if (/\b(Macintosh|Mac OS X)\b/.test(userAgent)) return 'darwin';
  if (/\bLinux\b/i.test(userAgent)) return 'linux';
  return null;
}

/** Whether the page's `downloads` saves in this browser instead of the serving computer's folder. */
export function savesInBrowser(boot: Pick<ShellBoot, 'computer' | 'typeServer' | 'cloud'>, side: BrowserSide): boolean {
  const computer = boot.computer;
  // A cloud host has its own rule; a guest's page never saves on the computer; an older server says nothing.
  if (boot.cloud || !computer || (boot.typeServer && boot.typeServer.role !== 'owner')) return false;
  if (computer.downloads) return computer.downloads === 'browser';
  if (side.appView) return false;
  if (!computer.screen) return true;
  if (side.platform !== null && side.platform !== computer.platform) return true;
  return !isLoopbackHost(side.hostname);
}

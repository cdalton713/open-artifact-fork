import { shell } from 'electron';
import { appLinkTarget, externalTarget } from './navigation.ts';
import type { Log } from './types.ts';

/**
 * The one place the desktop app opens a link in the system browser. Callers (`tabs`, the artifact window, a view's
 * `setWindowOpenHandler`, the sign-in approval page) do not check the scheme themselves. A link that is not http(s)
 * is refused, and the log line never carries the userinfo or the query.
 */
export function openExternal(url: string, log: Log, { testMode = false } = {}): boolean {
  const target = externalTarget(url);
  if (!target) {
    log('blocked external');
    return false;
  }
  log(`external ${target.log}`);
  if (!testMode) void shell.openExternal(target.href);
  return true;
}

/**
 * The one place the desktop app opens another app by a link: Grok Bot, with a message for the person to send
 * (`appLinkTarget`), and nothing else. Resolves to whether the system found an app for it; what that app then does is
 * not known here. The log line never carries the message.
 */
export async function openAppLink(url: string, log: Log, { testMode = false } = {}): Promise<boolean> {
  const target = appLinkTarget(url);
  if (!target) {
    log('blocked app link');
    return false;
  }
  log(`app link ${target.log}${testMode ? ' (test mode: not opened)' : ''}`);
  if (testMode) return true;
  try {
    await shell.openExternal(target.href);
    return true;
  } catch {
    // The system's reason may repeat the link, message and all.
    log(`app link ${target.log}: no app opened it`);
    return false;
  }
}

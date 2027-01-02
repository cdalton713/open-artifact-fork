/**
 * The page's {@link PageHost} over the DSH app: sessions are opened and started with the app's own navigation (a new
 * one to make an artifact gets `/open-artifacts <type or template> …` in its input; from a type's start form, the
 * artifact is made first and the new session gets the words that have it adopt the artifact), an artifact shows in its
 * session's right sidebar Browser (the desktop app's), and thumbnails come from the desktop app's Browser guests.
 */
import type { PageHost } from '@openartifactsai/library-page';
import type { OpenAnswer } from '../shared/routes.ts';
import { startArtifact } from './api.ts';
import { isStore, linkState, openInSidebar, service, sidebarBrowser, type ClientContext, type SessionsSnapshot, type UiWorkspace, type WorkspacesSnapshot } from './host.ts';
import { onAnotherDevice, pendingWindow, type PendingWindow } from './remote.ts';
import { captureThumbnail, desktopBrowser } from './thumbnails.ts';
import { isDshKey, type DshTranslate } from './words.ts';

/**
 * What the input of a new session holds: the `/open-artifacts` skill word with the type, which makes the app load the
 * skill (src/server/skill.ts), then the start of a sentence for the person to finish. Made from a library folder's
 * page (`into`), it also tells the agent to file the artifact there (`library_folder`): before the sentence, so the
 * sentence still ends where the person goes on typing. `name`: the type's id, or the entry of a template installed from
 * a marketplace (`translate@open-artifacts`), as every line given to a person names it.
 */
export function promptFor(name: string, title: string, t: DshTranslate, into?: string | null): string {
  const key = `prompt.${name}`;
  const sentence = isDshKey(key) ? t(key) : t('prompt.generic', { type: title });
  return `/open-artifacts ${name} ${into ? `${t('prompt.folder', { folder: into })} ` : ''}${sentence}`;
}

/** Copies text, with the old way when the page is not focused or the app refuses the clipboard. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    if (!done) throw new Error('the clipboard refused it');
  }
}

/** A store's snapshot, when the service has one. */
function snapshot<T>(ctx: Pick<ClientContext, 'get'>, name: string): T | undefined {
  const list = service<{ list?: unknown }>(ctx, name)?.list;
  return isStore<T>(list) ? list.getSnapshot() : undefined;
}

/** Shows a URL in a window: the one opened already, or a new one. */
function showInWindow(url: string, pending: PendingWindow | null): void {
  if (pending) pending.go(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

/** The page's host over a DSH client context. */
export function pageHost(ctx: Pick<ClientContext, 'get'>, t: DshTranslate): PageHost {
  const nav = () => service<UiWorkspace>(ctx, 'uiWorkspace');
  const browser = desktopBrowser();
  let storage: Storage | null = null;
  try {
    storage = typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Storage blocked: the layout choice lasts the visit.
  }
  return {
    canCreate: () => typeof nav()?.startSession === 'function',
    create(type, into, start) {
      const workspace = nav();
      if (typeof workspace?.startSession !== 'function') return;
      // From its start form: the artifact is made first, its request waiting for the session that adopts it; the new
      // session starts with the words that have it adopt the artifact. A failure is the page's to say.
      if (type !== undefined && start) {
        return startArtifact(type.id, into, start).then((made) => {
          workspace.startSession!(undefined, { prompt: made.prompt || promptFor(type.entry ?? type.id, type.title, t, into), whenDraftExists: 'append' });
          if (made.failed.length) throw new Error(`Not added to ${made.title || type.title}: ${made.failed.join('; ')}`);
        });
      }
      // Added after anything already typed in the new session's input, as the app's own prompts are.
      if (type === undefined) workspace.startSession();
      else workspace.startSession(undefined, { prompt: promptFor(type.entry ?? type.id, type.title, t, into), whenDraftExists: 'append' });
    },
    away: onAnotherDevice,
    pendingWindow,
    async show(answer: OpenAnswer, pending) {
      const workspace = nav();
      const reachable =
        typeof workspace?.openSession === 'function' &&
        linkState(answer.sessionId, snapshot<SessionsSnapshot>(ctx, 'sessions'), snapshot<WorkspacesSnapshot>(ctx, 'workspaces')) === 'available';
      if (!reachable) {
        showInWindow(answer.url, pending);
        return { sessionGone: true };
      }
      workspace.openSession!(answer.sessionId);
      // The right sidebar's Browser is the desktop app's; elsewhere (and if the tab never shows) a window.
      const sidebar = pending === null ? sidebarBrowser(ctx) : undefined;
      const shown = sidebar !== undefined && (await openInSidebar(sidebar, answer.sessionId, answer.url));
      if (!shown) showInWindow(answer.url, pending);
      return { sessionGone: false };
    },
    copy: copyText,
    ...(browser ? { capture: (url: string, type: string, signal: AbortSignal) => captureThumbnail(browser, url, type, signal) } : {}),
    visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    storage,
  };
}

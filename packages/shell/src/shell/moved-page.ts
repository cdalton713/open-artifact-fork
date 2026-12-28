/**
 * The page's address after the service started again.
 *
 * A page server gives each page an address of its own (`/<type>/<token>/`) and forgets it when it ends, so a tab left
 * open over a restart runs on an address where nothing loads or saves any more. The Shell notices (the daemon's event
 * stream opened again, or the page's own server said it does not have the page open) and asks for the address as it is
 * now. The same one: nothing happened. Another one: the page opens there by itself when it has nothing that would be
 * lost; else it stays as it is and a line at the top says so (`PageEndedNotice.tsx`), so the person can keep what they
 * wrote first. A deck being presented is looked at again once it no longer fills the screen.
 *
 * The Shell itself stays: a view an app opened has its host behind a ticket that is used once. Only a service of another
 * version loads the whole Shell again, and not in such a view (its app opens it anew).
 */

import type { ShellBoot } from '@openartifactsai/protocol';
import { ApiError } from '../lib/api.ts';
import { finishedBoot } from './model.ts';
import { nothingUnsaved } from './saved.ts';
import { useShell } from './store.ts';

/** The waits before each look, while the service is still starting or cannot open the page yet. */
const WAITS = [0, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** What a look needs of the Shell and the browser (`actions.ts`). */
export interface MovedPageEnv {
  /** Opens the artifact's page now: never an answer from a moment ago. */
  boot(id: string): Promise<ShellBoot>;
  wait(ms: number): Promise<void>;
  /** The page opened at its new address: the rest of the Shell reads the artifact again. */
  opened(): void;
  /** Loads the whole Shell again. */
  reload(): void;
  /** An app opened this Shell as a view of its own. */
  asView(): boolean;
  /** The page fills the screen (a deck being presented): it is not taken away under its audience. */
  fullScreen(): boolean;
  /** Resolves once nothing fills the screen any more. */
  windowed(): Promise<void>;
}

/** The same page of the same server: the address without what the Shell or a link adds to it. */
function samePage(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  const [one, other] = [new URL(a, 'http://localhost'), new URL(b, 'http://localhost')];
  return one.origin === other.origin && one.pathname === other.pathname;
}

let looking: Promise<void> | null = null;

/** Asks where the page is now, and opens it there or says that it moved. One look at a time; it never shows a problem. */
export function lookForPage(env: MovedPageEnv): Promise<void> {
  return (looking ??= look(env).finally(() => (looking = null)));
}

async function look(env: MovedPageEnv): Promise<void> {
  for (const ms of WAITS) {
    if (ms) await env.wait(ms);
    const { boot, bootGen, trashed, pageMoved } = useShell.getState();
    // A site signs an address anew each time, a type server's own Shell has nobody to ask, and once it was said that
    // the page moved, only the person opens it again.
    if (!boot || boot.pending || boot.cloud || boot.typeServer || trashed || pageMoved) return;
    let next: ShellBoot;
    try {
      next = finishedBoot(await env.boot(boot.id), boot);
    } catch (error) {
      // Not in the library any more: what is on screen is all there is.
      if (error instanceof ApiError && error.code === 'not_found') return;
      continue;
    }
    // The page was opened again meanwhile (the frame was refused, or the person pressed Try again).
    if (useShell.getState().bootGen !== bootGen) return;
    if (next.problem) continue;
    if (!boot.problem && samePage(next.page, boot.page)) return;
    if (env.fullScreen()) {
      await env.windowed();
      return look(env);
    }
    moved(boot, next, env);
    return;
  }
}

function moved(boot: ShellBoot, next: ShellBoot, env: MovedPageEnv): void {
  const upgraded = next.version !== boot.version && !env.asView();
  if (boot.page && !nothingUnsaved()) {
    useShell.setState({ pageMoved: { upgraded } });
    return;
  }
  if (upgraded) return env.reload();
  useShell.getState().setBoot(next);
  env.opened();
}

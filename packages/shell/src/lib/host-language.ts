/**
 * The language an app says for the pages it shows: on their address (`?lang=`), in its `host_hello`, or both. The words
 * of a page are chosen as it loads, so a page in another language loads again, once nothing in it would be lost. What
 * the app said is kept for this view (its session storage): the pages it goes on to, and the artifacts it shows inside
 * itself, follow. A person's own tab keeps nothing: there `?lang=` is that one page's.
 */
import { VIEW_TICKET_PARAM, sameLanguage, withLanguage } from '@openartifactsai/protocol';
import { SAID_LANGUAGE_KEY, addressLanguage, viewerLanguage } from './language.ts';

/** What of a window tells who shows the page. */
export interface ShownWindow {
  parent?: unknown;
  location?: { search?: string; origin?: string; ancestorOrigins?: ArrayLike<string> };
  sessionStorage?: { setItem(key: string, value: string): void };
}

/** Whether another artifact shows this page inside itself (an embed, a board's card): the app speaks to that one. */
export function insideArtifact(win: ShownWindow = globalThis as ShownWindow): boolean {
  if (win.parent === undefined || win.parent === win) return false;
  const params = new URLSearchParams(win.location?.search ?? '');
  if (params.has('open_artifacts_embed') || params.has('open_artifacts_card')) return true;
  return Array.from(win.location?.ancestorOrigins ?? []).includes(win.location?.origin ?? '');
}

function keep(language: string, win: ShownWindow): void {
  try {
    win.sessionStorage?.setItem(SAID_LANGUAGE_KEY, language);
  } catch {
    // Storage that is turned off: the address of each page still says it.
  }
}

/** Keeps the language on the address of a page an app shows (framed, or a view it opened). Call it before the page's own frames load. */
export function keepSaidLanguage(win: ShownWindow = globalThis as ShownWindow): void {
  const language = addressLanguage(win);
  if (language === null || insideArtifact(win)) return;
  const framed = win.parent !== undefined && win.parent !== win;
  if (framed || new URLSearchParams(win.location?.search ?? '').has(VIEW_TICKET_PARAM)) keep(language, win);
}

export interface LanguageFollowerEnv {
  /** The language the page was shown in. */
  told: string;
  /** Keeps it for the pages this view goes on to. */
  keep?(language: string): void;
  /** Whether the page can load again now: nothing in it would be lost, and it does not fill the screen. */
  free(): boolean;
  /** Listens to what {@link free} depends on; returns a function that stops. */
  onChange(listener: () => void): () => void;
  /** Loads the page again in `language`. */
  load(language: string): void;
}

/**
 * Follows what the app says: `undefined` is no opinion, and changes nothing. The last word counts, so an app that
 * switches back before the page could load again leaves it as it is.
 */
export function createLanguageFollower(env: LanguageFollowerEnv): (language: string | null | undefined) => void {
  let wanted: string | null = null;
  let stop: (() => void) | null = null;
  const settle = (): void => {
    if (wanted !== null && !env.free()) {
      stop ??= env.onChange(settle);
      return;
    }
    stop?.();
    stop = null;
    if (wanted === null) return;
    const language = wanted;
    wanted = null;
    env.load(language);
  };
  return (language) => {
    if (!language) return;
    (env.keep ?? ((said) => keep(said, globalThis as ShownWindow)))(language);
    wanted = sameLanguage(language, env.told) ? null : language;
    settle();
  };
}

/** The home page follows at once: nothing typed in it waits to be saved. */
export const followHomeLanguage = createLanguageFollower({
  told: viewerLanguage(),
  free: () => true,
  onChange: () => () => {},
  load: (language) => location.replace(withLanguage(location.href, language)),
});

/** Loads the page again in the language the person chose in Settings: one on its address would stand over the choice. */
export function loadInChoice(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has('lang')) return location.reload();
  url.searchParams.delete('lang');
  location.replace(url);
}

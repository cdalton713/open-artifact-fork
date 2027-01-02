/**
 * The language the pages speak: the one said for this page (`?lang=` on its address, or what the app that shows it
 * said before: `host-language.ts`), over the person's choice, over the browser's. The daemon writes its `language`
 * setting on the pages it serves (`<html data-ui-language>`); a site keeps the choice in this browser. Small on purpose:
 * the script that watches the app load is built with it.
 */
import type { UiLanguage } from '@openartifactsai/protocol';
import { languageTagOf } from '@openartifactsai/protocol/language';

export const LANGUAGE_ATTRIBUTE = 'data-ui-language';
export const LANGUAGE_KEY = 'open-artifacts:language';
/** Where a view keeps the language its app said (session storage). */
export const SAID_LANGUAGE_KEY = 'open-artifacts:app-language';

/** The choices, in the order the settings list them. */
export const LANGUAGES = ['en', 'zh-CN', 'pt-BR', 'ko'] as const satisfies readonly UiLanguage[];

/** What of a window the language is read from. */
export interface LanguageSource {
  document?: { documentElement?: { getAttribute?(name: string): string | null } | null };
  localStorage?: { getItem(key: string): string | null };
  navigator?: { language?: string };
  location?: { search?: string };
  sessionStorage?: { getItem?(key: string): string | null };
}

const known = (value: string | null | undefined): UiLanguage | null => LANGUAGES.find((language) => language === value) ?? null;

/** The language the person chose, or null: the browser's. */
export function chosenLanguage(win: LanguageSource = globalThis as LanguageSource): UiLanguage | null {
  const written = known(win.document?.documentElement?.getAttribute?.(LANGUAGE_ATTRIBUTE));
  if (written) return written;
  try {
    return known(win.localStorage?.getItem(LANGUAGE_KEY));
  } catch {
    // Storage that is turned off throws: no choice kept here.
    return null;
  }
}

/** Keeps a choice in this browser (a site's page); null forgets it. Throws where storage is turned off. */
export function keepLanguage(language: UiLanguage | null, win: { localStorage?: Pick<Storage, 'setItem' | 'removeItem'> } = globalThis): void {
  if (language === null) win.localStorage?.removeItem(LANGUAGE_KEY);
  else win.localStorage?.setItem(LANGUAGE_KEY, language);
}

/** The language the page's address names (`?lang=`), or null. */
export const addressLanguage = (win: Pick<LanguageSource, 'location'> = globalThis as LanguageSource): string | null =>
  languageTagOf(new URLSearchParams(win.location?.search ?? '').get('lang')) ?? null;

/** The language the app that shows this view said, or null: it said none, or no app shows it. */
export function appLanguage(win: LanguageSource = globalThis as LanguageSource): string | null {
  try {
    return languageTagOf(win.sessionStorage?.getItem?.(SAID_LANGUAGE_KEY)) ?? null;
  } catch {
    return null;
  }
}

/** The language said for this page, one the pages have no words for too; null leaves it to the person's choice. */
export const saidLanguage = (win: LanguageSource = globalThis as LanguageSource): string | null => addressLanguage(win) ?? appLanguage(win);

/** The language the viewer reads. */
export const viewerLanguage = (win: LanguageSource = globalThis as LanguageSource): string => saidLanguage(win) ?? chosenLanguage(win) ?? (win.navigator?.language || 'en');

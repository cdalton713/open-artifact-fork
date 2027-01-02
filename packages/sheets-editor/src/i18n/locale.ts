/**
 * The language the page is shown in. A language has one pack, `public/locales/<tag>.json`, holding the editor's own
 * messages by their ids and, by their English words, what the shared controls say and the words of the function list.
 */
import { setKitLanguage } from '@openartifactsai/editor-kit/language';
import { readEditorLanguage, setUiLanguage, uiFormat, uiLocale, uiText, type HostLanguage } from '@openartifactsai/ui/language';
import { setActiveSheetLocale } from './messages.ts';

export const SHEETS_LANGUAGES = ['zh-Hans', 'ko-KR'] as const;

/** Reads the pack the page's address asks for. It must end before the editor's modules make their first words. */
export async function loadLanguage(): Promise<void> {
  const host = (window as Window & { openArtifactsSheetsLanguage?: HostLanguage }).openArtifactsSheetsLanguage;
  const active = await readEditorLanguage(host, SHEETS_LANGUAGES);
  if (!Object.keys(active.messages).length) return;
  setUiLanguage(active);
  setKitLanguage({ uiText, uiFormat, uiLocale });
  setActiveSheetLocale({ tag: active.lang, translations: new Map(Object.entries(active.messages)) });
  document.documentElement.lang = active.lang;
}

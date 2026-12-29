/** The language the page is shown in: one pack per language, `public/locales/<tag>.json`, keyed by the English words. */
import { setKitLanguage } from '@openartifactsai/editor-kit/language';
import { readEditorLanguage, setUiLanguage, uiFormat, uiLocale, uiText, type HostLanguage } from '@openartifactsai/ui/language';

export const DOCS_LANGUAGES = ['zh-Hans', 'ko-KR', 'pt-BR'] as const;

/** Reads the pack the page's address asks for. It must end before the editor's modules make their first words. */
export async function loadLanguage(): Promise<void> {
  const host = (window as Window & { openArtifactsDocsLanguage?: HostLanguage }).openArtifactsDocsLanguage;
  const active = await readEditorLanguage(host, DOCS_LANGUAGES);
  if (!Object.keys(active.messages).length) return;
  setUiLanguage(active);
  setKitLanguage({ uiText, uiFormat, uiLocale });
  document.documentElement.lang = active.lang;
  document.title = uiText('Doc');
}

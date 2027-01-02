/**
 * Settings → Language: the language of the home page, the toolbar and the editors, over the browser's. The host keeps
 * the choice ({@link LanguageControl}) and shows the pages in it.
 */
import { useState } from 'react';
import type { UiLanguage } from '@openartifactsai/protocol';
import { usePageEnv } from '../env.tsx';
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSelect } from './primitives.tsx';

/** Each language by its own name, so that it is found whatever the page speaks now. */
const NAMES: Record<UiLanguage, string> = { en: 'English', 'zh-CN': '简体中文', 'pt-BR': 'Português (Brasil)', ko: '한국어' };

export function LanguageSection() {
  const { t, settings } = usePageEnv();
  const control = settings?.language;
  const [chosen, setChosen] = useState<UiLanguage | null>(control?.current ?? null);
  const [error, setError] = useState('');
  if (!control) return null;
  const choose = (value: string): void => {
    const next = (value || null) as UiLanguage | null;
    const before = chosen;
    setChosen(next);
    setError('');
    control.choose(next).catch((reason: unknown) => {
      setChosen(before);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  };
  return (
    <SettingsGroup>
      <SettingsRow label={t('languageLabel')} hint={t('languageHint')} labelFor="oa-set-language">
        <SettingsSelect
          id="oa-set-language"
          value={chosen ?? ''}
          options={[{ value: '', label: t('languageBrowser') }, ...Object.entries(NAMES).map(([value, label]) => ({ value, label }))]}
          onChange={choose}
        />
      </SettingsRow>
      {error && <SettingsNote tone="danger">{error}</SettingsNote>}
    </SettingsGroup>
  );
}

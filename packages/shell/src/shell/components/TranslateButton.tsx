/**
 * Translate in the bar: shown when the page is in another language than the viewer's and can be translated.
 * It reads Translate (Try again after a translator that was not ready), shows the download and the translation as
 * they go, then Show original. Hidden for now: see {@link OFFER_TRANSLATE}.
 */

import { Button } from '@openartifactsai/ui';
import { locale, t } from '../../lib/i18n.ts';
import { translateButton } from '../model.ts';
import { viewerLanguage } from '../../lib/language.ts';
import { OFFER_TRANSLATE, showOriginal, translatePage, useTranslate } from '../translate.ts';

/** The name of the language `tag` in the Shell's own language. */
function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

const percentText = (percent: number): string => new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100);

export function TranslateButton() {
  const view = useTranslate();
  const viewer = viewerLanguage();
  const button = OFFER_TRANSLATE ? translateButton(view, viewer) : null;
  if (!button) return null;
  if (button.kind === 'busy') {
    const label = button.percent === null ? t(button.key) : t(`${button.key}Percent`, { percent: percentText(button.percent) });
    return (
      <Button data-translate-button="" size="sm" variant="secondary" disabled>
        {label}
      </Button>
    );
  }
  if (button.kind === 'revert') {
    return (
      <Button data-translate-button="" size="sm" variant="secondary" onClick={showOriginal}>
        {t('translateShowOriginal')}
      </Button>
    );
  }
  const language = languageName(viewer);
  return (
    <Button
      data-translate-button=""
      size="sm"
      variant="secondary"
      aria-label={t(button.retry ? 'translateRetryTo' : 'translateTo', { language })}
      onClick={() => void translatePage()}
    >
      {t(button.retry ? 'translateTryAgain' : 'translate')}
    </Button>
  );
}

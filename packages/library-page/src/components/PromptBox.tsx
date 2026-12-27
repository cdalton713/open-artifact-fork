/**
 * The prompt in a template's details, with Copy prompt at its top, where it is in reach whatever the prompt's length,
 * and the output language for the agent (gallery/template-prompt.ts) under it. Copy takes exactly what is shown, so the
 * person can add their request here or say it to their agent after pasting. {@link CopyPrompt}, its button, is also a
 * card's and the quick look's (gallery/TemplateCard.tsx) and the start form's (StartFrame.tsx), whose prompt says what
 * the form was filled in with.
 *
 * The box is left out of where a dialog puts the keyboard when it opens (`data-no-autofocus`, Dialog.tsx).
 */
import { useEffect, useId, useState } from 'react';
import { changePromptLanguage, templatePrompt } from '../gallery/template-prompt.ts';
import type { Translate } from '../i18n.ts';
import { PROMPT_LANGUAGES, readPromptLanguage, savePromptLanguage, type PromptLanguage } from '../languages.ts';
import { Icon, ICON } from '../look.tsx';

/** How long the button says Copied. */
const COPIED_MS = 2000;

/** Copies `text`, and says Copied for a moment, or until the text is another. */
export function CopyPrompt({ text, label, named, disabled, t, onCopy, className = 'oa-btn', testId = 'template-prompt-copy' }: {
  text: string;
  label: string;
  /** What it copies, by name, for a screen reader: where several are on the page. */
  named?: string;
  disabled?: boolean;
  t: Translate;
  onCopy(text: string): Promise<boolean>;
  className?: string;
  testId?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [text]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      data-copied={copied || undefined}
      aria-label={copied ? undefined : named}
      title={named}
      disabled={disabled || text.trim() === ''}
      onClick={() => void onCopy(text).then((done) => done && setCopied(true))}
    >
      <Icon d={copied ? ICON.tick : ICON.copy} size={14} />
      <span className="oa-btn-text">{copied ? t('template.copied') : label}</span>
    </button>
  );
}

export interface PromptBoxProps {
  name: string;
  url: string;
  t: Translate;
  /** Under the box: what to do with it. */
  hint: string;
  disabled?: boolean;
  /** Copies `text`, what is in the box now: true once it is copied. */
  onCopy(text: string): Promise<boolean>;
}

export function PromptBox({ name, url, t, hint, disabled, onCopy }: PromptBoxProps) {
  const id = useId();
  const [language, setLanguage] = useState(readPromptLanguage);
  const [edited, setEdited] = useState<string | null>(null);
  const text = edited ?? templatePrompt(t, name, url, language);
  function chooseLanguage(next: PromptLanguage) {
    setEdited(changePromptLanguage(t, { name, url }, text, language, next));
    setLanguage(next);
    savePromptLanguage(next);
  }
  return (
    <div className="oa-prompt" data-testid="template-prompt" data-no-autofocus="true">
      <div className="oa-prompt-head">
        <label className="oa-prompt-title" htmlFor={id}>{t('template.promptTitle')}</label>
        <CopyPrompt text={text} label={t('start.copy')} disabled={disabled} t={t} onCopy={onCopy} />
      </div>
      <textarea
        id={id}
        className="oa-prompt-text"
        data-testid="template-prompt-text"
        value={text}
        rows={4}
        dir="auto"
        spellCheck={false}
        onChange={(event) => setEdited(event.target.value)}
      />
      <div className="oa-prompt-footer">
        <p className="oa-prompt-hint" data-testid="template-prompt-hint">{hint}</p>
        <label className="oa-prompt-language" title={t('template.languageHint')}>
          {t('template.outputLanguage')}
          <select data-testid="template-prompt-language" disabled={disabled} value={language} onChange={(event) => chooseLanguage(event.target.value as PromptLanguage)}>
            <option value="">{t('template.autoLanguage')}</option>
            {Object.entries(PROMPT_LANGUAGES).map(([code, label]) => <option key={code} value={code} lang={code}>{label}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

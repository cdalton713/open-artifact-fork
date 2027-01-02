/**
 * "Make a template": the person says in a sentence what each artifact made with it should be, and copies the prompt
 * that has their agent make the whole template (`/open-artifacts new-template`, the skill's
 * `reference/new-template.md`): the agent picks its id, the built-in type it builds on and what it asks for, writes it,
 * checks it and makes one example. The page writes nothing itself. Below, the other ways: Save as template… on an
 * artifact's card, and the form (New type on a built-in type), for a person who sets it up themself.
 *
 * Templates' "Make your own template" opens it, and so does the line at the head of Settings → Types → New type.
 */
import { useEffect, useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { useSettings } from '../settings/shared.tsx';
import { makeTemplatePrompt } from './make-template.ts';

/** The dialog. `onForm`: "Set it up myself", the New type form on a built-in type. */
export function MakeTemplateDialog({ onClose, onForm }: { onClose(): void; onForm(): void }) {
  const { t } = useSettings();
  const [what, setWhat] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const ready = what.trim().length > 0;
  const prompt = makeTemplatePrompt(t, ready ? what : t('makeTemplate.placeholderShort'));

  return (
    <Dialog label={t('makeTemplate.title')} onClose={onClose} wide testId="make-template-dialog">
      <h2>{t('makeTemplate.title')}</h2>
      <p>{t('makeTemplate.text')}</p>
      <div className="oa-set-dialog-form">
        <label className="oa-set-field">
          <span className="oa-set-field-label">{t('makeTemplate.what')}</span>
          <textarea
            className="oa-set-input oa-set-textarea"
            autoFocus
            rows={3}
            name="what"
            data-testid="make-template-what"
            value={what}
            maxLength={2000}
            placeholder={t('makeTemplate.placeholder')}
            onChange={(event) => {
              setWhat(event.target.value);
              setCopied(false);
            }}
          />
          <span className="oa-set-hint">{t('makeTemplate.whatHint')}</span>
        </label>
        <div className="oa-set-field">
          <span className="oa-set-field-label">{t('makeTemplate.promptLabel')}</span>
          <div className="oa-set-copy" data-testid="make-template-prompt" data-ready={ready}>
            <code>{prompt}</code>
          </div>
          <span className="oa-set-hint">{t('makeTemplate.promptHint')}</span>
        </div>
        <div className="oa-set-field" data-testid="make-template-other">
          <span className="oa-set-field-label">{t('makeTemplate.other')}</span>
          <span className="oa-set-hint">{t('makeTemplate.fromArtifact')}</span>
          <span className="oa-set-hint">
            <button type="button" className="oa-glink" data-testid="make-template-form" onClick={onForm}>
              {t('makeTemplate.form')}
            </button>
            {' · '}
            <a className="oa-glink" href={t('makeTemplate.guideUrl')} target="_blank" rel="noopener noreferrer">
              {t('makeTemplate.guide')}
            </a>
          </span>
        </div>
      </div>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.close')}
        </button>
        <button
          type="button"
          className="oa-btn"
          data-primary="true"
          data-testid="make-template-copy"
          disabled={!ready}
          onClick={() => {
            void navigator.clipboard?.writeText(prompt).then(() => setCopied(true), () => {});
          }}
        >
          {copied ? t('copied') : t('makeTemplate.copy')}
        </button>
      </div>
    </Dialog>
  );
}

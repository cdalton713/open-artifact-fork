/**
 * What a start form sits in, the same for a type that is installed (StartDialog.tsx) and for an official template that
 * is installed as it starts (gallery/TemplateUse.tsx).
 *
 * On a wide page two columns: the template on the left (its picture, the types it makes, its version and license, what
 * it takes and what it gives, its details, and the line that starts it from any conversation, which follows the form as
 * it is filled in), the form on the right, and under it who takes the work (StartTarget.tsx) with the button that goes
 * on. Beside that button, always in reach: Copy prompt, what the form makes of itself so far, for the person to paste
 * into any agent themself; nothing is made or installed by it. Picking "Copy prompt" among who takes the work is
 * something else: it turns the button into Copy, and the artifact is made first, so what was typed is never lost. In a
 * side panel of a conversation there is no one to pick: the button starts it in that conversation.
 *
 * On a host that only makes the artifact (no `startTargets`, store.ts) there is no one to pick: the form keeps its two
 * buttons, Copy the prompt and Start.
 *
 * On a narrow page (a side panel) it takes the whole page: back and the name, the picture and one line on the template,
 * the form, and the target with its button at the foot.
 */
import { useId, type ReactNode, type RefObject } from 'react';
import type { Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { commandName, startCommand } from '../start-command.ts';
import { startFilesOf, startTakes } from '../start-form.ts';
import { usePage } from '../store.ts';
import { Dialog } from './Dialog.tsx';
import { PanelBar, useNarrow } from './Panel.tsx';
import { CopyPrompt } from './PromptBox.tsx';
import { StartFields, type StartFormHandle } from './StartFields.tsx';
import { StartTargetPicker, targetNote, type StartTargetForm } from './StartTarget.tsx';

export interface StartFrameProps {
  form: StartFormHandle;
  /** Who takes the work; null on a host that only makes the artifact. */
  to: StartTargetForm | null;
  t: Translate;
  /** The dialog's name for a screen reader, and its and its button's test ids. */
  label: string;
  testId: string;
  submitId: string;
  /** The form itself, for the caller to find its fields in. */
  root: RefObject<HTMLFormElement | null>;
  /** The gallery's card it was opened from, by key: on the form as `data-gallery-start`. */
  cardKey?: string;
  /** The template's name, and what is under it: whose it is unless a bar says so, the types it makes, its version (`TemplateTags`). */
  name: string;
  tags(marked: boolean): ReactNode;
  /** Beside the name in a narrow page's bar (Official). */
  mark?: ReactNode;
  /** Its picture, with an icon of `size` px when it has none. */
  picture(size: number): ReactNode;
  /** Opens its details; left out for a type that has none. */
  onDetails?: () => void;
  /** Under the buttons: what pressing them does besides (an install). */
  foot?: ReactNode;
  /** What is going on now, on the button, which waits; '' when nothing is. */
  busy: string;
  /** What went wrong, in words. */
  error: ReactNode;
  /** The two buttons of a host that only makes the artifact, and what the prompt's hint says there. */
  only: { copy: string; submit: string; hint: string; onCopy(text: string): Promise<boolean> };
  onSubmit(): void;
  onClose(): void;
}

/** The line that starts it from any conversation, following the form, with its Copy. */
function CommandBox({ form, t }: { form: StartFormHandle; t: Translate }) {
  const copyPrompt = usePage((s) => s.copyPrompt);
  const id = useId();
  const command = startCommand(t, form.view, form.state, commandName(form.url));
  return (
    <section className="oa-start-command" data-testid="start-command" aria-labelledby={id}>
      <div className="oa-start-command-head">
        <h3 id={id}>{t('start.command')}</h3>
        <CopyPrompt text={command.text} label={t('start.commandCopy')} t={t} onCopy={(text) => copyPrompt(text)} testId="start-command-copy" />
      </div>
      <pre className="oa-start-command-text" data-testid="start-command-text" dir="auto" tabIndex={0} aria-labelledby={id}>
        {command.text}
      </pre>
      {command.files.length > 0 && (
        <p className="oa-start-command-files" data-testid="start-command-files">
          {t('start.commandFiles')}
        </p>
      )}
    </section>
  );
}

export function StartFrame({ form, to, t, label, testId, submitId, root, cardKey, name, tags, mark, picture, onDetails, foot, busy, error, only, onSubmit, onClose }: StartFrameProps) {
  const narrow = useNarrow();
  const copyPrompt = usePage((s) => s.copyPrompt);
  const showToast = usePage((s) => s.showToast);
  const copying = to?.target?.kind === 'copy';
  const here = to?.target?.kind === 'here';
  const waiting = !!busy || (to !== null && !to.ready);
  const submit = (
    <button type="submit" className="oa-btn" data-primary="true" data-testid={submitId} disabled={waiting}>
      {busy || (to ? t(copying ? 'start.submitCopy' : here ? 'start.submitHere' : 'start.submit') : only.submit)}
    </button>
  );
  const copy = async (text: string) => {
    const done = await copyPrompt(text);
    // Files cannot go with a text: said once it is copied, when the person is about to paste it.
    if (done && startFilesOf(form.view, form.state).length) showToast(t('start.filesNotCopied'));
    return done;
  };
  const promptCopy = to ? (
    <CopyPrompt text={form.prompt} label={t('start.copy')} t={t} onCopy={copy} />
  ) : (
    <CopyPrompt text={form.prompt} label={only.copy} disabled={!!busy} t={t} onCopy={only.onCopy} />
  );
  // Beside the button that goes on; not where that button copies it too, nor in a conversation that takes it itself.
  const beside = !to || (!copying && !here);
  const fields = <StartFields form={form} t={t} hint={to ? t('start.promptHintTo') : only.hint} copy={beside ? undefined : promptCopy} />;
  const picker = to && !here && <StartTargetPicker form={to} t={t} disabled={!!busy} />;
  const note = to && (
    <p className="oa-target-note" role="status" data-testid="start-target-note">
      {targetNote(to, t)}
      {to.target?.kind === 'link' && to.target.pluginMissing && (
        <>
          {' '}
          <a className="oa-link" data-testid="start-add-plugin" href={t('start.addPluginUrl')} target="_blank" rel="noopener noreferrer">
            {t('start.addPlugin')}
          </a>
        </>
      )}
    </p>
  );
  const send = {
    ref: root,
    noValidate: true,
    'data-gallery-start': cardKey,
    onSubmit: (event: { preventDefault(): void }) => {
      event.preventDefault();
      if (!waiting) onSubmit();
    },
  };

  const details = onDetails && (
    <button type="button" className="oa-glink oa-start-details" data-no-autofocus="" data-testid="start-details" onClick={onDetails}>
      {t('start.details')}
    </button>
  );

  if (narrow) {
    return (
      <Dialog label={label} onClose={onClose} wide panel testId={testId}>
        <form {...send} className="oa-start">
          <PanelBar title={name} onBack={onClose} t={t} mark={mark} />
          <div className="oa-pbody">
            <div className="oa-ppic">{picture(40)}</div>
            {tags(false)}
            {form.view.about && (
              <p className="oa-pline" data-testid="panel-line" dir="auto">
                {form.view.about}
              </p>
            )}
            {details}
            {fields}
          </div>
          <footer className="oa-pfoot">
            {error}
            {foot}
            {to ? (
              <>
                {picker}
                {beside ? (
                  <div className="oa-pfoot-row">
                    {promptCopy}
                    {submit}
                  </div>
                ) : (
                  submit
                )}
                {note}
              </>
            ) : (
              <div className="oa-pfoot-row">
                {promptCopy}
                {submit}
              </div>
            )}
          </footer>
        </form>
      </Dialog>
    );
  }

  const takes = startTakes(form.view);
  return (
    <Dialog label={label} onClose={onClose} wide testId={testId} className="oa-start-dialog">
      <form {...send} className="oa-start">
        <div className="oa-start-cols">
          <aside className="oa-start-side" data-no-autofocus="true">
            <div className="oa-start-pic">{picture(34)}</div>
            <div>
              <h2 dir="auto">{name}</h2>
              {tags(true)}
            </div>
            {(takes || form.view.about) && (
              <dl className="oa-start-facts">
                {takes && (
                  <>
                    <dt>{t('start.takes')}</dt>
                    <dd dir="auto">{takes}</dd>
                  </>
                )}
                {form.view.about && (
                  <>
                    <dt>{t('start.gives')}</dt>
                    <dd className="oa-start-about" dir="auto">
                      {form.view.about}
                    </dd>
                  </>
                )}
              </dl>
            )}
            {details}
            <CommandBox form={form} t={t} />
          </aside>
          <div className="oa-start-fields">
            <div className="oa-start-body">{fields}</div>
            <footer className="oa-start-foot">
              {error}
              <div className="oa-start-go" data-buttons={to ? undefined : 'two'}>
                {picker}
                {note}
                {beside && promptCopy}
                {submit}
              </div>
              {foot}
            </footer>
          </div>
        </div>
        <button type="button" className="oa-gdetail-close" aria-label={t('gallery.close')} data-testid="start-close" onClick={onClose}>
          <Icon d={ICON.clear} />
        </button>
      </form>
    </Dialog>
  );
}

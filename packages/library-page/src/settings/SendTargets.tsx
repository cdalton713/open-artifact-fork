/**
 * Settings → Send targets: the services a doc can be sent to from its Export page. One row per target (its service, how
 * it stands, its secrets by their last four characters or their variable, the callback address to register while it is
 * not signed in), with Sign in or out, Test, Edit, Remove and whether agents may send there; and the add-a-target steps: first where to (a service, or
 * a program of the person's own), then its settings, drawn from what the service asks for, with where its keys are
 * found, Test (unsaved) and Save. The bodies, the checks and the words for a failure are logic/send-targets.ts; a
 * secret leaves only in a `send.set` or `send.test` body, and none comes back.
 */
import { SEND_FORMATS, SEND_KEY_ENV, type SendError, type SendFormat, type SendListResponse, type SendSetting, type SendTargetView, type SendTestResult } from '@openartifactsai/protocol';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { Icon, ICON } from '../look.tsx';
import { joinCommandLine } from './logic/media-sources.ts';
import { keyKeptWords, sentences } from './logic/key-storage.ts';
import {
  newSendDraft,
  PROGRAM_SECRET,
  SEND_FORMAT_WORDS,
  SEND_PROGRAM,
  sendActions,
  sendAgentHints,
  sendCallbackOf,
  sendConsoleUrl,
  sendDefaultName,
  sendDraftOfView,
  sendDraftProblem,
  sendErrorDetail,
  sendErrorSetting,
  sendErrorWords,
  sendIpWhere,
  sendLabelHint,
  sendProgramSays,
  sendSaveRequest,
  sendSecretLines,
  sendSecretsStay,
  sendSecretWords,
  sendServiceAbout,
  sendServiceDocs,
  sendServiceHelp,
  sendServiceName,
  sendSettingWords,
  sendSignInAddress,
  sendSignInRefusal,
  sendSiteHost,
  sendSiteSays,
  sendStepOneProblem,
  sendTargetKind,
  sendTargetState,
  sendTargetTitle,
  sendTestRequest,
  sendText,
  withoutSecrets,
  withSendService,
  type SendDraftProblem,
  type SendTargetDraft,
} from './logic/send-targets.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from './primitives.tsx';
import { CopyBlock, errorCode, errorText, Loading, useRead, useSettings } from './shared.tsx';
import { Field } from './SourceForm.tsx';
import { ServiceLogo } from '../service-logo.tsx';

/**
 * The section: reads `send.list`, and again when the library changes (a sign-in that ended tells so). With `start`, a
 * service's id, it opens on the steps that add a target there.
 */
export function SendTargetsSection({ start }: { start?: string | undefined }) {
  const { t } = useSettings();
  const list = useRead<SendListResponse>('send.list');
  if (list.data) return <SendTargetsView key={start} list={list.data} reload={list.again} loadError={list.error} start={start} />;
  if (!list.error) return <Loading t={t} />;
  return <SettingsNote tone="danger">{t('sendCouldNotLoad', { error: list.error })}</SettingsNote>;
}

/** Props of {@link SendTargetsView}. */
export interface SendTargetsViewProps {
  list: SendListResponse;
  /** Reads `send.list` again. */
  reload(): void;
  /** Why the last read again failed ('' when it did not): the list shown is the one before. */
  loadError?: string;
  /** The service the steps open on, when they are to be open at first. */
  start?: string | undefined;
}

/** The targets, the steps and the removal's question. */
export function SendTargetsView({ list, reload, loadError = '', start }: SendTargetsViewProps) {
  const { api, t } = useSettings();
  const calls = sendActions(api);
  // `''`: adding one; a name: changing that target.
  const [steps, setSteps] = useState<string | null>(list.providers.some((service) => service.id === start) ? '' : null);
  const [removing, setRemoving] = useState<SendTargetView | null>(null);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const editing = steps ? (list.targets.find((target) => target.name === steps) ?? null) : null;

  const close = (saved: boolean) => {
    const back = editing ? `[data-send-target="${CSS.escape(editing.name)}"] [data-send-edit]` : '[data-send-add]';
    setSteps(null);
    if (saved) reload();
    // The button the steps were opened from is drawn again once they are gone.
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(back)?.focus());
  };
  const remove = (target: SendTargetView) => {
    setRemoving(null);
    if (steps === target.name) setSteps(null);
    setError('');
    calls.remove(target.name).then(reload, (failure: unknown) => setError(t('sendCouldNotChange', { error: errorText(failure) })));
  };
  const adding = steps === '';
  const title = (target: SendTargetView) => sendText(sendTargetTitle(target), t);
  return (
    <div ref={root}>
      <SettingsGroup data-testid="send-targets">
        {loadError && <SettingsRow detail={<SettingsNote tone="danger">{t('sendCouldNotLoad', { error: loadError })}</SettingsNote>} />}
        {list.targets.map((target) =>
          editing?.name === target.name ? (
            <div key={target.name} className="oa-set-row" data-send-target={target.name}>
              <SendTargetForm list={list} editing={target} onDone={close} />
            </div>
          ) : (
            <SendTargetRow key={target.name} target={target} list={list} reload={reload} onEdit={() => setSteps(target.name)} onRemove={() => setRemoving(target)} />
          ),
        )}
        {adding ? (
          <div className="oa-set-row">
            <SendTargetForm list={list} editing={null} service={start} onDone={close} />
          </div>
        ) : (
          <SettingsRow hint={list.targets.length ? undefined : t('sendNone')}>
            <SettingsButton data-send-add="" onClick={() => setSteps('')}>
              <Icon d={ICON.plus} size={12} />
              {t('sendAdd')}
            </SettingsButton>
          </SettingsRow>
        )}
        {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
      </SettingsGroup>
      {removing && (
        <Dialog label={t('sendRemoveConfirm', { target: title(removing) })} onClose={() => setRemoving(null)}>
          <h2>{t('sendRemoveConfirm', { target: title(removing) })}</h2>
          <p>{t('sendRemoveBody')}</p>
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={() => setRemoving(null)}>
              {t('dialog.cancel')}
            </button>
            <button type="button" className="oa-btn" data-danger="true" data-send-remove-confirm="" onClick={() => remove(removing)}>
              {t('modelsRemove')}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** A target: its name, its service and how it stands, its secrets, and what can be done with it. */
export function SendTargetRow({ target, list, reload, onEdit, onRemove }: { target: SendTargetView; list: SendListResponse; reload(): void; onEdit(): void; onRemove(): void }) {
  const { api, t } = useSettings();
  const calls = sendActions(api);
  const [busy, setBusy] = useState<'test' | 'signin' | 'signout' | 'agent' | null>(null);
  const agentId = useId();
  const [result, setResult] = useState<SendTestResult | null>(null);
  const [error, setError] = useState('');
  // The address of a sign-in under way: shown until the list says the person is signed in.
  const [waiting, setWaiting] = useState('');
  const title = sendText(sendTargetTitle(target), t);
  const kind = sendText(sendTargetKind(target, list.providers), t);
  const state = sendTargetState(target, t, list.providers);
  const secrets = sendSecretLines(target, t, list.providers);
  const callback = sendCallbackOf(target);
  const signedIn = target.signIn?.state === 'in';
  const host = sendSiteHost(list.providers.find((p) => p.id === target.provider), target.settings);
  useEffect(() => {
    if (signedIn) setWaiting('');
  }, [signedIn]);

  const run = async (what: 'test' | 'signin' | 'signout' | 'agent', call: () => Promise<void>, failed: (said: string, error: unknown) => string) => {
    if (busy) return;
    setBusy(what);
    setResult(null);
    setError('');
    try {
      await call();
    } catch (failure) {
      setError(failed(errorText(failure), failure));
    }
    setBusy(null);
  };
  const test = () => run('test', async () => setResult(await calls.test({ name: target.name })), (said) => said);
  const signIn = () =>
    run(
      'signin',
      async () => {
        const address = sendSignInAddress((await calls.signIn(target.name)).url);
        if (!address) throw new Error(t('sendSignInBadAddress'));
        setWaiting(address);
        // A browser that blocks it leaves the link below.
        window.open(address, '_blank', 'noopener,noreferrer');
      },
      (said, failure) => {
        const refusal = sendSignInRefusal(errorCode(failure));
        return refusal ? t(refusal) : t('sendCouldNotSignIn', { error: said });
      },
    );
  const signOut = () => run('signout', async () => void (await calls.signOut(target.name), reload()), (said) => t('sendCouldNotChange', { error: said }));

  const letAgents = (allowed: boolean) => run('agent', async () => void (await calls.letAgents(target.name, allowed), reload()), (said) => t('sendCouldNotChange', { error: said }));

  return (
    <SettingsRow
      data-send-target={target.name}
      data-state={state.state}
      label={
        <>
          <ServiceLogo service={target.provider} size={18} />
          {title}
          {target.name !== title && <span className="oa-set-muted"> {target.name}</span>}
        </>
      }
      hint={
        <>
          {kind !== title && `${kind} · `}
          <span data-send-state="" data-tone={state.state === 'ready' ? undefined : 'warning'}>
            {sendText(state.words, t)}
          </span>
        </>
      }
      detail={
        <>
          {target.command && <code className="oa-set-code">{joinCommandLine(target.command)}</code>}
          {secrets.length > 0 && (
            <span className="oa-set-hint oa-set-inline" data-send-secrets="">
              <Icon d={ICON.key} size={12} />
              {secrets.join(' · ')}
            </span>
          )}
          {callback && (
            <div className="oa-set-well" data-send-callback="">
              <span className="oa-set-field-label">{t('sendCallback')}</span>
              <span className="oa-set-hint">{t(callback.where)}</span>
              <CopyBlock text={callback.address} t={t} />
            </div>
          )}
          {waiting && !signedIn && (
            <div className="oa-set-form-actions" data-send-waiting="">
              <span className="oa-set-loading oa-set-push" role="status">
                <span className="oa-spinner" aria-hidden="true" />
                {t('sendSignInWaiting')}
              </span>
              <a className="oa-set-ext" href={waiting} target="_blank" rel="noopener noreferrer">
                {t('sendSignInOpen')}
                <Icon d={ICON.external} size={12} />
              </a>
              <SettingsButton variant="quiet" onClick={() => setWaiting('')}>
                {t('dialog.cancel')}
              </SettingsButton>
            </div>
          )}
          {/* A send that only makes a draft is an agent's anyway: nothing to say yes to. */}
          {target.agent && target.agent !== 'draft' && (
            <div className="oa-set-well oa-set-switch-line" data-send-agent={target.agent}>
              <span className="oa-set-row-text">
                <span className="oa-set-field-label" id={`${agentId}-label`}>
                  {t('sendAgent')}
                </span>
                <span className="oa-set-hint" id={`${agentId}-hint`}>
                  {sentences(...sendAgentHints(target).map((key) => t(key)))}
                </span>
              </span>
              <SettingsSwitch checked={target.agent !== 'refused'} disabled={!!busy || target.agent === 'access'} aria-labelledby={`${agentId}-label`} aria-describedby={`${agentId}-hint`} onChange={(allowed) => void letAgents(allowed)} />
            </div>
          )}
          <TestOutcome result={result} title={title} provider={target.provider} host={host} />
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
        </>
      }
    >
      {target.signIn && !signedIn && state.state !== 'incomplete' && (
        <SettingsButton data-send-signin="" disabled={!!busy} onClick={() => void signIn()}>
          {busy === 'signin' && <span className="oa-spinner" aria-hidden="true" />}
          {t(target.signIn.state === 'expired' ? 'sendSignInAgain' : 'sharingSignIn')}
        </SettingsButton>
      )}
      <SettingsButton variant="quiet" data-send-test="" aria-label={busy === 'test' ? undefined : `${t('modelsTest')}: ${title}`} disabled={!!busy} onClick={() => void test()}>
        {busy === 'test' && <span className="oa-spinner" aria-hidden="true" />}
        {busy === 'test' ? t('sourceTesting') : t('modelsTest')}
      </SettingsButton>
      <SettingsButton variant="quiet" data-send-edit="" aria-label={`${t('modelsEdit')}: ${title}`} onClick={onEdit}>
        {t('modelsEdit')}
      </SettingsButton>
      {signedIn && (
        <SettingsButton variant="quiet" data-send-signout="" disabled={!!busy} onClick={() => void signOut()}>
          {t('sharingSignOut')}
        </SettingsButton>
      )}
      <SettingsButton variant="danger" data-send-remove="" aria-label={`${t('modelsRemove')}: ${title}`} onClick={onRemove}>
        {t('modelsRemove')}
      </SettingsButton>
    </SettingsRow>
  );
}

/** How a test went. `host`: the target is a site of the person's, there. */
export function TestOutcome({ result, title, provider, host }: { result: SendTestResult | null; title: string; provider: string | undefined; host: string }) {
  const { t } = useSettings();
  if (!result) return null;
  if (!result.ok) return <SendFailure error={result.error} title={title} provider={provider} />;
  if (host) {
    const [answered, ...found] = sendSiteSays(result.site, host);
    return (
      <div className="oa-set-field" role="status" data-send-tested="" data-drafts={result.site?.drafts}>
        <SettingsNote tone="success">{sendText(answered!.words, t)}</SettingsNote>
        {found.map(({ words, care }) => (
          <SettingsNote key={words.key} tone={care ? 'warning' : 'info'}>
            {sendText(words, t)}
          </SettingsNote>
        ))}
      </div>
    );
  }
  const says = sendProgramSays(result.description, t);
  return (
    <SettingsNote tone="success" role="status" data-send-tested="">
      {provider !== undefined ? t('sendTestOk') : says ? t('sendTestProgramSays', { what: says }) : t('sendTestProgram')}
    </SettingsNote>
  );
}

/** What went wrong at the service, in the page's words; the address to allow with a copy button, when that is it. */
export function SendFailure({ error, title, provider }: { error: SendError | undefined; title: string; provider: string | undefined }) {
  const { t } = useSettings();
  if (!error) return <SettingsNote tone="danger">{t('sendErrorUpstream', { target: title })}</SettingsNote>;
  const setting = sendErrorSetting(error, provider);
  const about = { target: title, provider, ...(setting ? { setting: sendText(setting, t) } : {}) };
  const detail = sendErrorDetail(error, about);
  const ip = error.code === 'ip_not_allowed' ? error.data?.ip : undefined;
  return (
    <div className="oa-set-field" data-send-error={error.code}>
      <SettingsNote tone="danger">{sendText(sendErrorWords(error, about), t)}</SettingsNote>
      {error.code === 'ip_not_allowed' && <span className="oa-set-hint">{t(sendIpWhere(provider))}</span>}
      {ip && <CopyBlock text={ip} t={t} testId="send-ip" />}
      {detail && <span className="oa-set-hint oa-set-wrap">{detail}</span>}
    </div>
  );
}

/** Props of {@link SendTargetForm}. */
export interface SendTargetFormProps {
  list: SendListResponse;
  /** A saved target to change instead of adding one: its name stays, and so do its secrets unless others are given. */
  editing: SendTargetView | null;
  /** The service picked at first, instead of the first one. */
  service?: string | undefined;
  onDone(saved: boolean): void;
}

/** The add-a-target steps; changing a saved target starts at the second. Enter in a field goes on, or saves. */
export function SendTargetForm({ list, editing, service, onDone }: SendTargetFormProps) {
  const { api, t, lang } = useSettings();
  const calls = sendActions(api);
  const { providers } = list;
  const taken = list.targets.map((target) => target.name);
  const [draft, setDraft] = useState<SendTargetDraft>(() => (editing ? sendDraftOfView(editing, providers) : newSendDraft(list, service)));
  const [step, setStep] = useState<1 | 2>(editing ? 2 : 1);
  // A name the person typed stays; else it follows the service, or the site.
  const [named, setNamed] = useState(!!editing);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [problem, setProblem] = useState<SendDraftProblem | null>(null);
  const [result, setResult] = useState<SendTestResult | null>(null);
  const [failure, setFailure] = useState('');
  // Counts the changes, so that a test of what the form held before is not shown.
  const revision = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  const program = draft.service === SEND_PROGRAM;
  const info = providers.find((p) => p.id === draft.service);
  const serviceName = program ? t('sendServiceProgram') : info ? sendText(sendServiceName(info), t) : draft.service;
  const host = sendSiteHost(info, draft.settings);
  const shown = draft.label.trim() || host || serviceName;
  const title = editing ? t('sourceFormEditTitle', { source: sendText(sendTargetTitle(editing), t) }) : t('sendAddTitle');
  const stay = !!editing && sendSecretsStay(draft, editing, providers);

  // The keyboard goes to the step's first field.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('select, input:not([readonly]), textarea')?.focus({ preventScroll: !!editing });
  }, [step]);
  const point = (found: SendDraftProblem | null) => {
    setProblem(found);
    if (found) requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  };

  const change = (next: SendTargetDraft) => {
    revision.current++;
    setDraft(named ? next : { ...next, name: sendDefaultName(next.service, taken, sendSiteHost(providers.find((p) => p.id === next.service), next.settings)) });
    setProblem(null);
    setResult(null);
    setFailure('');
  };
  const choose = (service: string) => change(withSendService(draft, service, providers));
  const next = () => {
    const found = sendStepOneProblem(draft);
    point(found);
    if (!found) setStep(2);
  };
  const save = async () => {
    if (busy) return;
    const found = sendDraftProblem(draft, { providers, taken, editing });
    point(found);
    if (found) return;
    setBusy('save');
    setFailure('');
    try {
      await calls.save(sendSaveRequest(draft, editing, providers));
      // The secrets are saved: the form no longer holds them.
      setDraft(withoutSecrets);
      setBusy(null);
      onDone(true);
    } catch (error) {
      setBusy(null);
      setFailure(t('sourceCouldNotSave', { error: errorText(error) }));
    }
  };
  const test = async () => {
    if (busy) return;
    const found = sendDraftProblem(draft, { providers, taken, editing, forTest: true });
    point(found);
    if (found) return;
    setBusy('test');
    setResult(null);
    setFailure('');
    const tested = revision.current;
    try {
      const answer = await calls.test(sendTestRequest(draft, editing, providers));
      if (tested === revision.current) setResult(answer);
    } catch (error) {
      if (tested === revision.current) setFailure(errorText(error));
    }
    setBusy(null);
  };

  /** A field with what is wrong with it under it. `children` gets the attributes its control takes. */
  const field = (at: SendDraftProblem['at'], label: string, hint: string, control: (attributes: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined }) => ReactNode) => {
    const key = `${id}-${at.replace(/[^A-Za-z0-9]/g, '-')}`;
    const wrong = problem?.at === at ? sendText(problem.words, t) : '';
    return (
      <Field key={at} id={key} label={label} hint={hint || undefined}>
        {control({ id: key, 'aria-describedby': [wrong && `${key}-wrong`, hint && `${key}-hint`].filter(Boolean).join(' ') || undefined, 'aria-invalid': wrong ? true : undefined })}
        {wrong && (
          <SettingsNote tone="danger" id={`${key}-wrong`}>
            {wrong}
          </SettingsNote>
        )}
      </Field>
    );
  };
  const text = { className: 'oa-set-input', spellCheck: false, autoComplete: 'off' } as const;
  const secret = (name: string, at: SendDraftProblem['at'], label: string, more: string) => {
    const saved = editing?.secrets[name];
    const said = stay && saved ? sendSecretWords(saved) : null;
    // Its last characters, or its variable; or only that there is one. Entered again: once, when that is the problem.
    const keep = said ? (said.key ? t('sendSecretKeepPlain') : t('sendSecretKeep', { secret: said.text })) : saved && problem?.at !== at ? t('sendSecretAgain') : '';
    return field(at, label, sentences(more, keep, t(keyKeptWords(list.keys)), t('sendSecretHint', { example: '${NAME}' })), (attributes) => (
      <input
        {...attributes}
        {...text}
        type="password"
        data-1p-ignore=""
        data-lpignore="true"
        value={draft.secrets[name] ?? ''}
        placeholder={said?.text}
        onChange={(event) => change({ ...draft, secrets: { ...draft.secrets, [name]: event.target.value } })}
      />
    ));
  };
  const setting = (item: SendSetting) => {
    const words = sendSettingWords(draft.service, item);
    const label = sendText(words.label, t);
    const at = `setting:${item.name}` as const;
    if (item.secret) return secret(item.name, at, label, words.help ? sendText(words.help, t) : '');
    const kept = !!editing && Object.keys(editing.secrets).length > 0;
    const hint = [words.help ? sendText(words.help, t) : '', item.binds && kept ? t('sendBindsHint') : ''].filter(Boolean).join(' ');
    const set = (value: string) => change({ ...draft, settings: { ...draft.settings, [item.name]: value } });
    return field(at, label, hint, (attributes) =>
      item.choices ? (
        <SettingsSelect {...attributes} value={draft.settings[item.name] ?? ''} options={item.choices.map((choice) => ({ value: choice.id, label: sendText(words.choice(choice.id, choice.label), t) }))} onChange={set} />
      ) : (
        <input {...attributes} {...text} value={draft.settings[item.name] ?? ''} placeholder={item.placeholder} onChange={(event) => set(event.target.value)} />
      ),
    );
  };
  const about = program ? 'sendAboutProgram' : sendServiceAbout(draft.service);
  const link = info ? sendConsoleUrl(info, draft.settings) : '';
  const docs = sendServiceDocs(draft.service, lang);

  return (
    <form
      ref={form}
      className="oa-set-form"
      data-send-form=""
      data-step={step}
      data-editing={editing?.name}
      aria-label={title}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (step === 1) next();
        else void save();
      }}
    >
      <div className="oa-set-form-title">{title}</div>
      {step === 1 ? (
        <>
          {field('service', t('sendService'), about ? t(about) : '', (attributes) => (
            <SettingsSelect
              {...attributes}
              value={draft.service}
              options={[...providers.map((p) => ({ value: p.id, label: sendText(sendServiceName(p), t) })), { value: SEND_PROGRAM, label: t('sendServiceProgram') }]}
              onChange={choose}
            />
          ))}
          {program && (
            <>
              {field('command', t('mediaCommandLine'), t('mediaCommandHint'), (attributes) => (
                <input {...attributes} {...text} value={draft.command} onChange={(event) => change({ ...draft, command: event.target.value })} />
              ))}
              <FormatField id={`${id}-format`} value={draft.format} onChange={(format) => change({ ...draft, format })} />
            </>
          )}
          <div className="oa-set-form-actions">
            <SettingsButton onClick={() => onDone(false)}>{t('dialog.cancel')}</SettingsButton>
            <SettingsButton type="submit" variant="primary" data-send-next="">
              {t('mediaNext')}
            </SettingsButton>
          </div>
        </>
      ) : (
        <>
          <div className="oa-set-form-head">
            <span className="oa-set-hint">{program && !editing ? `${serviceName} · ${draft.command.trim()}` : serviceName}</span>
            {!editing && (
              <SettingsButton variant="quiet" data-send-back="" disabled={!!busy} onClick={() => setStep(1)}>
                {t('mediaBack')}
              </SettingsButton>
            )}
          </div>
          {!program && (sendServiceHelp(draft.service).length > 0 || link) && (
            <div className="oa-set-well" data-send-help="">
              {sendServiceHelp(draft.service).map((line) => (
                <span key={line} className="oa-set-hint">
                  {t(line)}
                </span>
              ))}
              {link && (
                <a className="oa-set-ext" href={link} target="_blank" rel="noopener noreferrer">
                  {t('sendHelpOpen')}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
              {docs && (
                <a className="oa-set-ext" href={docs.url} target="_blank" rel="noopener noreferrer" data-send-docs="">
                  {t(docs.label)}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
            </div>
          )}
          {program && editing && (
            <>
              {field('command', t('mediaCommandLine'), [t('mediaCommandHint'), editing.secrets[PROGRAM_SECRET] ? t('sendBindsHint') : ''].filter(Boolean).join(' '), (attributes) => (
                <input {...attributes} {...text} value={draft.command} onChange={(event) => change({ ...draft, command: event.target.value })} />
              ))}
              <FormatField id={`${id}-format`} value={draft.format} onChange={(format) => change({ ...draft, format })} />
            </>
          )}
          {info?.settings.map(setting)}
          {program && secret(PROGRAM_SECRET, `setting:${PROGRAM_SECRET}`, t('sendProgramKey'), t('sendProgramKeyHint', { variable: SEND_KEY_ENV }))}
          {program &&
            field('config', t('sendProgramSettings'), t('sendProgramSettingsHint'), (attributes) => (
              <textarea {...attributes} {...text} className="oa-set-textarea" rows={2} value={draft.config} onChange={(event) => change({ ...draft, config: event.target.value })} />
            ))}
          {field('label', t('sendLabel'), t(sendLabelHint(draft.service)), (attributes) => (
            <input {...attributes} className="oa-set-input" autoComplete="off" value={draft.label} placeholder={host || serviceName} onChange={(event) => change({ ...draft, label: event.target.value })} />
          ))}
          {field('name', t('sourceName'), t('sendNameHint'), (attributes) => (
            <input
              {...attributes}
              {...text}
              value={draft.name}
              readOnly={!!editing}
              maxLength={64}
              onChange={(event) => {
                setNamed(true);
                setProblem(null);
                setDraft({ ...draft, name: event.target.value });
              }}
            />
          ))}
          <TestOutcome result={result} title={shown} provider={program ? undefined : draft.service} host={host} />
          {failure && <SettingsNote tone="danger">{failure}</SettingsNote>}
          <div className="oa-set-form-actions">
            <SettingsButton className="oa-set-push" data-send-form-test="" disabled={!!busy} onClick={() => void test()}>
              {busy === 'test' && <span className="oa-spinner" aria-hidden="true" />}
              {busy === 'test' ? t('sourceTesting') : t('modelsTest')}
            </SettingsButton>
            <SettingsButton disabled={busy === 'save'} onClick={() => onDone(false)}>
              {t('dialog.cancel')}
            </SettingsButton>
            <SettingsButton type="submit" variant="primary" data-send-save="" disabled={!!busy}>
              {busy === 'save' ? t('sourceSaving') : t('sourceSave')}
            </SettingsButton>
          </div>
        </>
      )}
    </form>
  );
}

/** The format a program takes. */
function FormatField({ id, value, onChange }: { id: string; value: SendFormat; onChange(format: SendFormat): void }) {
  const { t } = useSettings();
  return (
    <Field id={id} label={t('sendProgramFormat')}>
      <SettingsSelect id={id} value={value} options={SEND_FORMATS.map((format) => ({ value: format, label: t(SEND_FORMAT_WORDS[format]) }))} onChange={(format) => onChange(format as SendFormat)} />
    </Field>
  );
}

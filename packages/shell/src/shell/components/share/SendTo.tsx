/**
 * "Send to" on the Export page: a row for each place this artifact can be sent to (Settings → Send targets), the
 * services to connect (on the page with the rest), and the page a row opens in the panel: the form, then how far the send
 * is, then what it made. What it shows is decided in `send.ts`; the form and the send are in the store, so closing the panel loses neither.
 */

import type { SendError, SendField, SendRun, SendTargetView } from '@openartifactsai/protocol';
import { SEND_PROVIDERS, sendLength } from '@openartifactsai/protocol';
import { ServiceLogo } from '@openartifactsai/library-page';
import { sendAgentHints, sendCallbackOf, sendDraftsOf, sendErrorDetail, sendErrorSetting, sendErrorWords, sendIpWhere, sendServiceName, sendTargetKind, sendTargetState, sendTargetTitle, sendText, sentences } from '@openartifactsai/library-page/settings';
import { SwitchInput, TextArea, TextInput, cn } from '@openartifactsai/ui';
import { Check, CircleCheck, Copy, ExternalLink, FileText, ImagePlus, LoaderCircle, Newspaper, Plus, Send, SquareTerminal, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../../../lib/api.ts';
import { ago, copyText } from '../../../lib/format.ts';
import { t, type MessageKey } from '../../../lib/i18n.ts';
import { openExternal } from '../../bridge.ts';
import { cancelSend, changeSend, leaveSendPage, letAgentsSend, openSendPage, openSendSettings, sendAsNew, signInSend, startSend, uploadSendPicture } from '../../send-actions.ts';
import { canUpdate, docTabs, draftRisk, draftUnsure, earlyProblem, errorField, fieldWords, formPart, fromDoc, keptFiles, lookAt, noteGroups, openWords, partsOf, PUBLISH, remediesOf, resultLink, resultWords, sendView, shownFields, shownRun, stepShare, stepWords, type SendForm, type SendPart, type SendRemedy, type SendState, type Words } from '../../send.ts';
import { useBoot, useShell } from '../../store.ts';
import { OPENS, PanelBody, PanelHeader, PanelLine, PanelRow, RowGroup } from './PanelRows.tsx';
import { PanelButton } from './parts.tsx';

const said = (words: Words): string => ('key' in words ? t(words.key) : words.text);
const titleOf = (target: SendTargetView): string => sendText(sendTargetTitle(target), t);

/** A place's mark: the service's logo, or a terminal for a program. */
function TargetIcon({ target }: { target: SendTargetView }) {
  return target.provider === undefined ? <SquareTerminal className="size-[18px]" /> : <ServiceIcon service={target.provider} article={target.format === 'article'} />;
}

function ServiceIcon({ service, article }: { service: string; article: boolean }) {
  const Icon = article ? Newspaper : FileText;
  return <ServiceLogo service={service} fallback={<Icon className="size-[18px]" />} />;
}

// ---- the rows of the Export page and the one behind it -------------------------------------------------------------

/** The line under a target's name: the send that runs, what is missing, the last send, or what it is. */
function rowLine(send: SendState, target: SendTargetView): { text: string; tone?: 'warning' } {
  const run = shownRun(send, target.name);
  if (run?.state === 'running') return { text: said(stepWords(run)) };
  const stands = sendTargetState(target, t);
  if (stands.state !== 'ready') return { text: sendText(stands.words, t), tone: 'warning' };
  if (run?.state === 'failed') return { text: t('sendOutFailed'), tone: 'warning' };
  const last = send.parts[send.tab]?.last[target.name];
  if (last) return { text: t('sendOutLast', { when: ago(last.at) }) };
  const kind = sendText(sendTargetKind(target), t);
  return { text: kind === titleOf(target) ? (target.leaves === 'draft' ? t('sendOutToDrafts') : '') : kind };
}

/** The places set up for this artifact, each opening its page. */
export function SendRows() {
  const send = useShell((state) => state.send);
  const list = useRef<HTMLDivElement>(null);
  const { targets, left } = send;
  // Back from a target's page: its row has the keyboard again.
  useEffect(() => {
    if (left === null) return;
    [...(list.current?.querySelectorAll<HTMLElement>('[data-send-row]') ?? [])].find((row) => row.dataset.sendRow === left)?.focus();
    useShell.getState().updateSend((state) => (state.left === null ? state : { ...state, left: null }));
  }, [left]);
  return (
    <div ref={list}>
      {targets?.map((target) => {
        const line = rowLine(send, target);
        const running = send.runs[target.name]?.state === 'running';
        return (
          <PanelRow
            key={target.name}
            icon={running ? <LoaderCircle className="size-[18px] animate-spin" /> : <TargetIcon target={target} />}
            trailing={OPENS}
            data-send-row={target.name}
            onClick={() => openSendPage(target.name)}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span dir="auto" className="truncate">
                {titleOf(target)}
              </span>
              {line.text ? <span className={cn('text-note font-normal', line.tone === 'warning' ? 'text-warning' : 'text-fg-muted')}>{line.text}</span> : null}
            </span>
          </PanelRow>
        );
      })}
    </div>
  );
}

/** The services no target goes to yet, each with Connect; then a target of any kind, a program of the person's too. */
export function ConnectGroup({ targets }: { targets: readonly SendTargetView[] }) {
  const heading = useId();
  return (
    <RowGroup id={heading} label={t('exportConnect')} data-send-connect="">
      {SEND_PROVIDERS.filter((service) => !targets.some((target) => target.provider === service.id)).map((service) => {
        const name = sendText(sendServiceName(service), t);
        return (
          <PanelLine
            key={service.id}
            icon={<ServiceIcon service={service.id} article={service.format === 'article'} />}
            action={
              <PanelButton variant="soft" data-send-connect-to={service.id} aria-label={t('exportConnectTo', { service: name })} onClick={() => openSendSettings(service.id)}>
                {t('exportConnectButton')}
              </PanelButton>
            }
          >
            {name}
          </PanelLine>
        );
      })}
      <PanelRow dashed icon={<Plus className="size-[18px]" />} trailing={<ExternalLink className="size-[18px] shrink-0" />} data-send-add="" onClick={() => openSendSettings()}>
        <span className="min-w-0 flex-1 truncate">{t('sendOutAdd')}</span>
      </PanelRow>
    </RowGroup>
  );
}

// ---- a target's page ------------------------------------------------------------------------------------------------

/** The page of the target `target`, in the Export page's place. */
export function SendPage({ target }: { target: SendTargetView }) {
  const send = useShell((state) => state.send);
  const page = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = titleOf(target);
  const shown = sendView(send, target, t);
  // The page is new to whoever opened it, and so is each thing it turns into: its heading has the keyboard, unless a
  // field of the form is what is wrong. In a layout effect, before the dialog gives the keyboard back to its box.
  const { view } = shown;
  const atField = shown.view === 'form' && !!errorField(shown.error, target);
  useLayoutEffect(() => {
    if (page.current) page.current.scrollTop = 0;
    if (!atField) heading.current?.focus({ preventScroll: true });
    // Only when the page changes, not when a field turns out wrong while the person fills it in.
  }, [target.name, view]);
  const news = shown.view === 'running' ? said(stepWords(shown.run)) : shown.view === 'done' ? t(resultWords(shown.run, target), { target: title }) : '';
  return (
    <>
      <PanelHeader title={t('sendOutTitle', { target: title })} headingRef={heading} onBack={leaveSendPage} back={{ 'data-send-back': '' }} />
      <PanelBody ref={page} data-send-page={target.name} data-send-view={view}>
        {/* Here from the start, so that each step and the end are read out. */}
        <span role="status" aria-live="polite" className="sr-only">
          {news}
        </span>
        {shown.view === 'running' ? (
          <Progress run={shown.run} busy={send.busy[target.name] === 'cancel'} />
        ) : shown.view === 'done' ? (
          <Result run={shown.run} target={target} title={title} />
        ) : shown.view === 'blocked' ? (
          <Blocked target={target} title={title} words={sendText(shown.state.words, t)} signIn={shown.state.state !== 'incomplete'} error={shown.error} />
        ) : (
          <Form target={target} title={title} error={shown.error} />
        )}
      </PanelBody>
    </>
  );
}

/** Signing in from the page: the button, then the way back to the address while the browser has it. */
function SignIn({ target, primary }: { target: SendTargetView; primary?: boolean }) {
  const url = useShell((state) => state.send.signIns[target.name]);
  const busy = useShell((state) => state.send.busy[target.name] === 'signin');
  return (
    <PanelButton variant={primary ? 'primary' : 'secondary'} data-send-signin="" aria-busy={busy || undefined} disabled={busy} icon={busy ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined} onClick={() => (url ? openExternal(url) : void signInSend(target.name))}>
      {t(url || target.signIn?.state === 'expired' ? 'sendSignInAgain' : 'signIn')}
    </PanelButton>
  );
}

/** What is said while a sign-in waits for the browser. */
function SignInWaits({ target }: { target: SendTargetView }) {
  const url = useShell((state) => state.send.signIns[target.name]);
  return (
    <p role="status" className="m-0 mt-2 text-note text-fg-muted empty:hidden">
      {url ? t('sendSignInWaiting') : ''}
    </p>
  );
}

function Blocked({ target, title, words, signIn, error }: { target: SendTargetView; title: string; words: string; signIn: boolean; error: SendError | null }) {
  const waits = useShell((state) => state.send.signIns[target.name] !== undefined);
  return (
    <div className="mt-3">
      <div className="rounded-[14px] bg-surface-2 p-4">
        <p className="m-0 flex gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0 break-words">{words}</span>
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {signIn ? <SignIn target={target} primary /> : null}
          <PanelButton variant={signIn ? 'secondary' : 'primary'} data-send-settings="" onClick={() => openSendSettings()}>
            {t('sendOutSettings')}
          </PanelButton>
        </div>
        <SignInWaits target={target} />
        {signIn && !waits && sendCallbackOf(target) ? <p className="m-0 mt-2 text-note text-fg-muted">{t('sendOutCallback')}</p> : null}
      </div>
      {error ? <Failure error={error} target={target} title={title} remedies={false} /> : null}
    </div>
  );
}

// ---- a failure ------------------------------------------------------------------------------------------------------

function CopyIp({ ip }: { ip: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <PanelButton
      variant="primary"
      data-send-ip={ip}
      icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      onClick={() => void copyText(ip).then(setCopied)}
    >
      {copied ? t('copied') : t('sendOutCopyIp', { ip })}
    </PanelButton>
  );
}

/** What went wrong with a send as a whole, and what helps. */
function Failure({ error, target, title, remedies = true }: { error: SendError; target: SendTargetView; title: string; remedies?: boolean }) {
  const part = useShell((state) => formPart(state.send, target.name));
  const { provider, name } = target;
  const setting = sendErrorSetting(error, provider);
  const about = { target: title, provider, ...(setting ? { setting: sendText(setting, t) } : {}) };
  const there = lookAt(target, part, error);
  const detail = sendErrorDetail(error, about);
  const button = (remedy: SendRemedy, first: boolean): ReactNode => {
    const variant = first ? 'primary' : 'secondary';
    switch (remedy) {
      case 'signin':
        return <SignIn key={remedy} target={target} primary={first} />;
      case 'settings':
        return (
          <PanelButton key={remedy} variant={variant} data-send-settings="" onClick={() => openSendSettings()}>
            {t('sendOutSettings')}
          </PanelButton>
        );
      case 'ip':
        return <CopyIp key={remedy} ip={error.data?.ip ?? ''} />;
      case 'force':
        return (
          <PanelButton key={remedy} variant={variant} data-send-force="" onClick={() => void startSend(name, { force: true })}>
            {t('sendOutForce')}
          </PanelButton>
        );
      case 'new':
        return (
          <PanelButton key={remedy} variant={variant} data-send-new="" onClick={() => sendAsNew(name)}>
            {t('sendOutNew')}
          </PanelButton>
        );
      case 'look':
        return (
          <PanelButton key={remedy} variant={variant} data-send-look={there} icon={<ExternalLink className="size-3.5" />} onClick={() => openExternal(there)}>
            {t('sendOutLook')}
          </PanelButton>
        );
    }
  };
  const helps = remedies ? remediesOf(error, { there, setting: !!setting }) : [];
  // It is under a long form: seen without looking for it.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: a browser may answer a promise, which is no cleanup.
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  return (
    <div ref={box} role="alert" data-send-error={error.code} className="mt-3 rounded-[14px] border border-line bg-surface-2 p-3">
      <p className="m-0 flex gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-danger" />
        <span className="min-w-0 break-words">{sendText(sendErrorWords(error, about), t)}</span>
      </p>
      {error.code === 'ip_not_allowed' ? <p className="m-0 mt-1.5 text-note text-fg-muted">{t(sendIpWhere(provider))}</p> : null}
      {detail ? <p className="m-0 mt-1.5 break-words text-note text-fg-muted">{detail}</p> : null}
      {helps.length ? <div className="mt-2.5 flex flex-wrap gap-2">{helps.map((remedy, index) => button(remedy, index === 0))}</div> : null}
      {helps.includes('signin') ? <SignInWaits target={target} /> : null}
    </div>
  );
}

// ---- the form -------------------------------------------------------------------------------------------------------

/** A field's label with its counter, the control, and what is wrong with it or its hint. */
function Row({ id, label, count, max, hint, error, children }: { id: string; label: string; count?: number | undefined; max?: number | undefined; hint?: string | undefined; error?: string | undefined; children: ReactNode }) {
  const long = count !== undefined && max !== undefined && count > max;
  // How far an address is from a limit of a thousand says nothing, until it is near.
  const counts = count !== undefined && max !== undefined && (max <= 500 || count > max * 0.8);
  return (
    <div className="mt-3.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="min-w-0 break-words text-note font-medium">
          {label}
        </label>
        {counts ? (
          <span id={`${id}-count`} className={cn('shrink-0 text-note tabular-nums', long ? 'text-danger' : 'text-fg-muted')}>
            {t(long ? 'sendOutCountLong' : 'sendOutCount', { count, max })}
          </span>
        ) : null}
      </div>
      {children}
      {error ? (
        <div id={`${id}-error`} role="alert" className="mt-1.5 text-note text-danger">
          {error}
        </div>
      ) : null}
      {hint ? (
        <div id={`${id}-hint`} className="mt-1.5 text-note text-fg-muted">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

/** What a control is described by: its error, its hint and, once it is too long, its counter. */
const describedBy = (id: string, { error, hint, long }: { error?: string | undefined; hint?: string | undefined; long?: boolean }): string | undefined =>
  [error && `${id}-error`, hint && `${id}-hint`, long && `${id}-count`].filter(Boolean).join(' ') || undefined;

/** What is wrong with a field, called by its label. */
function wrongWords(error: SendError, target: SendTargetView, title: string, field: string): string {
  const about = { target: title, provider: target.provider, field };
  return [sendText(sendErrorWords(error, about), t), sendErrorDetail(error, about)].filter(Boolean).join(' ');
}

const SELECT_CLASS = 'h-7 w-full min-w-0 rounded-control border border-line bg-surface-2 px-2 text-sm! text-fg outline-none focus:border-accent';

function Form({ target, title, error }: { target: SendTargetView; title: string; error: SendError | null }) {
  const send = useShell((state) => state.send);
  const form = send.forms[target.name];
  const part = formPart(send, target.name);
  const id = useId();
  const box = useRef<HTMLFormElement>(null);
  const at = errorField(error, target);
  // What is wrong with a field takes the keyboard there.
  useEffect(() => {
    if (error && at) box.current?.querySelector<HTMLElement>(`[data-send-field="${CSS.escape(at)}"], [data-send-switch="${CSS.escape(at)}"] [role="switch"]`)?.focus();
  }, [error, at]);
  if (!form) return null;
  const { name } = target;
  const change = (field: string, value: string | boolean): void => void changeSend(name, field, value);
  const parts = partsOf(docTabs(send), target);
  const busy = send.busy[name] !== undefined;
  const last = part?.last[name];
  const kept = keptFiles(send, name);
  /** What is wrong with a field, by its label. */
  const wrong = (field: string, label: string): string | undefined => (error && at === field ? wrongWords(error, target, title, label) : undefined);
  const titleError = wrong('title', t('sendOutFieldTitle'));
  const risk = part ? draftRisk(target, form) : null;
  const titleLong = target.titleMax !== undefined && sendLength(form.title.trim()) > target.titleMax;
  return (
    <form
      ref={box}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void startSend(name);
      }}
    >
      {parts.length ? (
        <Row id={`${id}-tab`} label={t('sendOutTab')}>
          <select id={`${id}-tab`} data-send-field="tab" className={SELECT_CLASS} value={form.tab} onChange={(event) => change('tab', event.target.value)}>
            {parts.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name ?? t('sendOutWhole')}
              </option>
            ))}
          </select>
        </Row>
      ) : null}
      {part ? (
        <>
          <Row id={`${id}-title`} label={t('sendOutFieldTitle')} count={sendLength(form.title.trim())} max={target.titleMax} error={titleError}>
            <TextInput
              id={`${id}-title`}
              data-send-field="title"
              dir="auto"
              autoComplete="off"
              value={form.title}
              aria-invalid={!!titleError || titleLong || undefined}
              aria-describedby={describedBy(`${id}-title`, { error: titleError, long: titleLong })}
              className={cn('h-7 text-sm!', (titleError || titleLong) && 'border-danger')}
              onChange={(event) => change('title', event.target.value)}
            />
          </Row>
          {shownFields(target, form).map((field) => (
            <Field key={field.name} id={`${id}-${field.name}`} target={target} title={title} field={field} form={form} part={part} busy={send.busy[name] === 'upload'} error={wrong(field.name, said(fieldWords(target, field, form).label))} onChange={(value) => change(field.name, value)} />
          ))}
          <Mode target={target} form={form} part={part} name={`${id}-mode`} onChange={(mode) => change('mode', mode)} />
          {target.leaves === 'draft' ? <p className="m-0 mt-3.5 text-note text-fg-muted">{t('sendOutToDrafts')}</p> : null}
          {form.mode === 'update' && sendDraftsOf(target) ? (
            <p className="m-0 mt-3.5 text-note text-fg-muted" data-send-stays="">
              {t('sendOutUpdateStays')}
            </p>
          ) : null}
        </>
      ) : error ? null : (
        <p role="status" className="m-0 mt-3.5 flex items-center gap-2 text-fg-muted">
          <LoaderCircle className="size-4 animate-spin" />
          {t('sendOutReading')}
        </p>
      )}
      {error && !at ? <Failure error={error} target={target} title={title} /> : null}
      {risk === 'unknown' ? (
        <p id={`${id}-risk`} data-send-risk={risk} className="m-0 mt-3.5 flex gap-2 rounded-[14px] bg-surface-2 p-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0 break-words">{t('sendOutDraftUnknown')}</span>
        </p>
      ) : null}
      {kept ? (
        <p data-send-kept={kept} className="m-0 mt-3.5 text-note text-fg-muted">
          {t('sendOutKept', { count: kept })}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        {last?.url ? (
          <PanelButton variant="ghost" className="-ml-2.5" icon={<ExternalLink className="size-3.5" />} onClick={() => openExternal(last.url ?? '')}>
            {t('sendOutOpenLast')}
          </PanelButton>
        ) : (
          <span />
        )}
        {/* As it is, it would be refused again: the button in the failure is the one to press. */}
        <PanelButton type="submit" variant={error?.code === 'remote_changed' || error?.code === 'previous_gone' ? 'secondary' : 'primary'} data-send-go="" aria-busy={send.busy[name] === 'start' || undefined} aria-describedby={risk ? `${id}-${risk === 'no' ? `${PUBLISH}-hint` : 'risk'}` : undefined} disabled={busy || !part || risk === 'no'} icon={send.busy[name] === 'start' ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}>
          {t('sendOutGo')}
        </PanelButton>
      </div>
      <AgentLeave target={target} busy={busy} />
    </form>
  );
}

/**
 * Whether agents may send there too when the person asks them to: theirs to say, once for each target. Nothing where a
 * send only makes a draft, which an agent may make anyway.
 */
function AgentLeave({ target, busy }: { target: SendTargetView; busy: boolean }) {
  const id = useId();
  const { name, agent } = target;
  if (!agent || agent === 'draft') return null;
  return (
    <div className="mt-4 border-t border-line pt-2.5" data-send-agent={agent}>
      <label className="flex min-h-9 cursor-default items-center gap-3 py-1">
        <span className="min-w-0 flex-1 font-medium">{t('sendAgent')}</span>
        <SwitchInput checked={agent !== 'refused'} disabled={busy || agent === 'access'} aria-label={t('sendAgent')} aria-describedby={`${id}-hint`} onChange={(allowed) => void letAgentsSend(name, allowed)} />
      </label>
      <div id={`${id}-hint`} className="text-note text-fg-muted">
        {sentences(...sendAgentHints(target).map((key) => t(key)))}
      </div>
    </div>
  );
}

function Field({ id, target, title, field, form, part, busy, error: refused, onChange }: { id: string; target: SendTargetView; title: string; field: SendField; form: SendForm; part: SendPart; busy: boolean; error?: string | undefined; onChange: (value: string | boolean) => void }) {
  const words = fieldWords(target, field, form);
  const label = said(words.label);
  const hint = sentences(words.hint ? said(words.hint) : '', fromDoc(field, target, form, part) ? t('sendOutFromDoc') : '') || undefined;
  const value = form.fields[field.name];
  // Told as soon as the person goes on to something else, not while they write.
  const [writing, setWriting] = useState(false);
  const early = writing ? null : earlyProblem(field, form);
  const error = refused ?? (early ? wrongWords(early, target, title, label) : undefined);
  if (field.type === 'switch') {
    // Why nothing can be sent yet is told here, where it is changed.
    const stops = field.name === PUBLISH && draftRisk(target, form) === 'no';
    return (
      <div className="mt-2.5" data-send-switch={field.name}>
        <label className="flex min-h-9 cursor-default items-center gap-3 py-1">
          <span className="min-w-0 flex-1 font-medium">{label}</span>
          <SwitchInput checked={value === true} aria-label={label} aria-describedby={hint ? `${id}-hint` : undefined} onChange={onChange} />
        </label>
        {error ? (
          <div role="alert" className="text-note text-danger">
            {error}
          </div>
        ) : null}
        {hint ? (
          <div id={`${id}-hint`} className={cn('text-note', stops ? 'text-warning' : 'text-fg-muted')} data-send-risk={stops ? 'no' : undefined}>
            {hint}
          </div>
        ) : null}
      </div>
    );
  }
  if (field.type === 'picture') return <PictureField id={id} name={target.name} field={field} label={label} hint={hint} none={words.none} value={String(value ?? '')} part={part} busy={busy} error={error} onChange={onChange} />;
  const text = String(value ?? '');
  if (field.type === 'choice') {
    return (
      <Row id={id} label={label} hint={hint} error={error}>
        <select id={id} data-send-field={field.name} className={SELECT_CLASS} value={text} aria-invalid={!!error || undefined} aria-describedby={describedBy(id, { error, hint })} onChange={(event) => onChange(event.target.value)}>
          {field.required && text ? null : <option value="">—</option>}
          {(field.choices ?? []).map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </Row>
    );
  }
  const long = field.maxLength !== undefined && sendLength(text.trim()) > field.maxLength;
  const shared = {
    id,
    'data-send-field': field.name,
    dir: 'auto' as const,
    value: text,
    'aria-required': field.required || undefined,
    'aria-invalid': !!error || long || undefined,
    'aria-describedby': describedBy(id, { error, hint, long }),
  };
  return (
    <Row id={id} label={label} count={sendLength(text.trim())} max={field.maxLength} hint={hint} error={error}>
      {field.type === 'textarea' ? (
        <TextArea {...shared} rows={3} autosize className={cn('max-h-40', (error || long) && 'border-danger')} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <TextInput
          {...shared}
          {...(field.format === 'url' ? { inputMode: 'url' as const, placeholder: 'https://' } : {})}
          autoComplete="off"
          className={cn('h-7 text-sm!', (error || long) && 'border-danger')}
          onFocus={() => setWriting(true)}
          onBlur={() => setWriting(false)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Row>
  );
}

/** A picture: one of the doc's, one uploaded, or none (which for some covers is the first in the text: `none` says so). */
function PictureField({ id, name, field, label, hint, none, value, part, busy, error, onChange }: { id: string; name: string; field: SendField; label: string; hint?: string | undefined; none: MessageKey; value: string; part: SendPart; busy: boolean; error?: string | undefined; onChange: (value: string) => void }) {
  const boot = useBoot();
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  const { pictures } = part.facts;
  const takesFirst = none === 'sendOutCoverFirst';
  const first = takesFirst ? pictures[0] : undefined;
  const wrong = error || problem;
  const tiles = [
    { ref: '', label: t(none), src: first ? api.sendPictureUrl(boot.id, first.ref) : '' },
    ...pictures.map((picture, index) => ({ ref: picture.ref, label: picture.alt || t('sendOutCoverPicture', { n: index + 1 }), src: api.sendPictureUrl(boot.id, picture.ref) })),
    // Uploaded here, or picked before from a doc that has changed since.
    ...(value && !pictures.some((picture) => picture.ref === value) ? [{ ref: value, label: t('sendOutCoverChosen'), src: api.sendPictureUrl(boot.id, value) }] : []),
  ];
  return (
    <div className="mt-3.5">
      <div id={`${id}-label`} className="mb-1.5 text-note font-medium">
        {label}
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} aria-invalid={!!wrong || undefined} aria-describedby={describedBy(id, { error: wrong, hint })} className="-m-1 grid max-h-[212px] grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-4">
        {tiles.map((tile) => (
          <label
            key={tile.ref || 'none'}
            title={tile.label}
            className="relative flex h-[60px] cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-2 text-center text-note text-fg-muted has-[:checked]:border-accent has-[:checked]:ring-1 has-[:checked]:ring-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent"
          >
            <input type="radio" name={id} value={tile.ref} checked={value === tile.ref} aria-label={tile.label} data-send-field={value === tile.ref ? field.name : undefined} data-send-picture={tile.ref} className="absolute inset-0 m-0 cursor-pointer opacity-0" onChange={() => onChange(tile.ref)} />
            {tile.src ? <img src={tile.src} alt="" loading="lazy" draggable={false} className={cn('pointer-events-none size-full object-cover', !tile.ref && 'opacity-35')} /> : null}
            {tile.ref ? null : <span className={cn('pointer-events-none px-1.5 leading-4', tile.src && 'absolute inset-x-0 text-fg')}>{tile.label}</span>}
            {value === tile.ref ? (
              <span aria-hidden className="pointer-events-none absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-accent text-accent-fg">
                <Check className="size-3" />
              </span>
            ) : null}
          </label>
        ))}
      </div>
      <div className="mt-2">
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          data-send-upload=""
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = '';
            if (!picked) return;
            setProblem('');
            void uploadSendPicture(name, field.name, picked).then((message) => setProblem(message ?? ''));
          }}
        />
        <PanelButton variant="soft" aria-busy={busy || undefined} disabled={busy} icon={busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />} onClick={() => file.current?.click()}>
          {t(busy ? 'sendOutCoverUploading' : 'sendOutCoverUpload')}
        </PanelButton>
      </div>
      {wrong ? (
        <div id={`${id}-error`} role="alert" className="mt-1.5 text-note text-danger">
          {wrong}
        </div>
      ) : null}
      {hint || (takesFirst && !pictures.length) ? (
        <div id={`${id}-hint`} className="mt-1.5 text-note text-fg-muted">
          {hint ?? t('sendOutCoverEmpty')}
        </div>
      ) : null}
    </div>
  );
}

/** Sent there before: the last one again, or a new one. A service that always makes a new one says so. */
function Mode({ target, form, part, name, onChange }: { target: SendTargetView; form: SendForm; part: SendPart; name: string; onChange: (mode: SendForm['mode']) => void }) {
  const last = part.last[target.name];
  if (!canUpdate(target, part)) return target.provider !== undefined && target.update !== 'replace' ? <p className="m-0 mt-3.5 text-note text-fg-muted">{t('sendOutAlwaysNew')}</p> : null;
  const choices = [
    { mode: 'update' as const, label: t('sendOutUpdate'), hint: t('sendOutUpdateHint', { when: ago(last?.at) }) },
    { mode: 'new' as const, label: t('sendOutNew'), hint: t('sendOutNewHint') },
  ];
  return (
    <div role="radiogroup" aria-labelledby={`${name}-label`} className="mt-3.5">
      <div id={`${name}-label`} className="mb-1.5 text-note font-medium">
        {t('sendOutMode')}
      </div>
      <div className="-mx-2">
        {choices.map(({ mode, label, hint }) => (
          <label key={mode} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5', form.mode === mode ? 'bg-accent-soft' : 'hover:bg-hover')}>
            <input type="radio" name={name} value={mode} checked={form.mode === mode} aria-describedby={`${name}-${mode}`} className="mt-[3px] size-3.5 shrink-0 accent-accent" onChange={() => onChange(mode)} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{label}</span>
              <span id={`${name}-${mode}`} className="text-note text-fg-muted">
                {hint}
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

// ---- a send ---------------------------------------------------------------------------------------------------------

function Progress({ run, busy }: { run: SendRun; busy: boolean }) {
  const share = stepShare(run);
  const step = said(stepWords(run));
  return (
    <div className="mt-3 rounded-[14px] bg-surface-2 p-4">
      <div className="flex items-center gap-2.5">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-fg-muted" />
        <span className="min-w-0 flex-1 break-words">{step}</span>
        {share === null ? null : <span className="shrink-0 text-note tabular-nums text-fg-muted">{t('sendOutStepCount', { done: run.done ?? 0, total: run.total ?? 0 })}</span>}
      </div>
      <div
        role="progressbar"
        aria-label={step}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(share === null ? {} : { 'aria-valuenow': Math.round(share * 100) })}
        className="mt-3 h-1 overflow-hidden rounded-full bg-line"
      >
        <div className={cn('h-full rounded-full bg-accent transition-[width]', share === null && 'w-1/3 animate-pulse')} style={share === null ? undefined : { width: `${share * 100}%` }} />
      </div>
      <p className="m-0 mt-3 text-note text-fg-muted">{t('sendOutGoesOn')}</p>
      <div className="mt-3">
        <PanelButton data-send-cancel="" disabled={busy} aria-busy={busy || undefined} onClick={() => void cancelSend(run.to)}>
          {t(busy ? 'sendOutCancelling' : 'sendOutCancel')}
        </PanelButton>
      </div>
    </div>
  );
}

function Result({ run, target, title }: { run: SendRun; target: SendTargetView; title: string }) {
  const link = resultLink(run, target);
  const groups = noteGroups(run.result?.notes ?? []);
  return (
    <div className="mt-3">
      <div className="rounded-[14px] bg-surface-2 p-4">
        <p className="m-0 flex gap-2">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
          <span className="min-w-0 break-words">{t(resultWords(run, target), { target: title })}</span>
        </p>
        {draftUnsure(run, target) ? (
          <p className="m-0 mt-2 flex gap-2" data-send-unsure="">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <span className="min-w-0 break-words">{t('sendOutDraftLook')}</span>
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {link ? (
            <PanelButton variant="primary" data-send-open={link} icon={<ExternalLink className="size-3.5" />} onClick={() => openExternal(link)}>
              {t(openWords(run, target))}
            </PanelButton>
          ) : null}
          <PanelButton data-send-again="" onClick={() => useShell.getState().updateSend((state) => ({ ...state, putAway: { ...state.putAway, [target.name]: run.id } }))}>
            {t('sendOutAgain')}
          </PanelButton>
        </div>
      </div>
      {groups.map((group) => (
        <div key={group.code} data-send-notes={group.code} className="mt-3.5">
          <h3 className="m-0 mb-1 text-note font-medium">{t(group.title)}</h3>
          <ul className="m-0 list-disc pl-5 text-fg-muted">
            {group.lines.map((line) => {
              const what = said(line.what);
              return <li key={what}>{line.count > 1 ? t('sendOutNoteLine', { what, count: line.count }) : what}</li>;
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

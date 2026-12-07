/**
 * The "Ask agent" pane beside the page: the owner session's state, what was
 * sent from here, and a box whose messages go to that session
 * (`artifacts.ask`).
 *
 * On a cloud host no session owns the artifact: the pane says what the host says of the owner's agent (a linked
 * computer connected or away, an MCP client used lately, or none), and, once sent, whether it has the request now.
 *
 * On this computer, an artifact no session owns (made on the home page, a folder opened) has nobody to send to yet, so
 * the message box hands it over instead: under it is the picker of who gets it (`HandOver.tsx`), the sessions online
 * (the one picked gets the artifact, what is in the box and what was sent before, `artifacts.assign`) and the apps that
 * start a new session for it (`artifacts.start`), and its Hand over button takes the place of Send. With nobody to
 * pick, what is sent waits, and the pane offers the prompt that has a session take it over. An empty artifact is
 * handed over the same way here as on its own page (`Stage.tsx`), with what it should be; the pane opens by itself
 * beside that page (`askOpensByItself`).
 *
 * Once a session owns it, the same picker sits beside Send whenever there is someone else to pick: it starts on the
 * owner's session ("current session"), and picking another (a session online, a new one, one used lately) moves the
 * artifact there with what is in the box (`move`). So a request is never stuck with a session that is gone.
 */

import { Copy, Send, X } from 'lucide-react';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { MAX_ASK_BYTES, utf8Bytes } from '@openartifactsai/protocol';
import { Button, IconButton, isComposingKey } from '@openartifactsai/ui';
import { OwnerBadge } from '../../components/OwnerBadge.tsx';
import { ago, copyText } from '../../lib/format.ts';
import { cloudAskLine } from '../../lib/cloud.ts';
import { t, type MessageKey } from '../../lib/i18n.ts';
import { ask, showAsk } from '../actions.ts';
import { useAgentName, useCloudAgent, useOwner, useOwnerState, useRole } from '../hooks.ts';
import { takeOverText, withBrief, type Delivery, type HandOverChoices } from '../model.ts';
import { useBoot, useShell } from '../store.ts';
import { HandOverPicker, IdleApps, offersHandOver, useHandOverChoices } from './HandOver.tsx';

const DELIVERY: Record<Delivery, MessageKey> = { delivered: 'viaDelivered', drafted: 'viaDrafted', inbox: 'viaInbox', failed: 'viaFailed' };

/** The pane's heading lines for the owner's state. `handsOver`: nobody owns it, and there is someone to hand it to. */
function useStateLines(agent: string, handsOver: boolean): { state: string; note: string } {
  const owner = useOwner();
  const status = useOwnerState();
  const cloudAgent = useCloudAgent();
  const role = useRole();
  const empty = useShell((state) => !!state.boot?.empty);
  if (cloudAgent && status !== 'working') {
    const said = cloudAskLine(cloudAgent, role === 'owner');
    return { state: t(said.key, said.vars), note: '' };
  }
  if (cloudAgent) return { state: t('working', { agent: cloudAgent.name }), note: '' };
  // Nobody to hand it to: an empty artifact's page has the prompt to paste into a session, and the pane says so.
  if (!owner) return { state: t('noOwner'), note: t(handsOver ? 'noOwnerNotePick' : empty ? 'noOwnerNoteEmpty' : 'noOwnerNote') };
  // The harness's display name when its profile gives one, else its id as it is.
  const harness = owner.harnessTitle ?? owner.harness;
  if (status === 'working') return { state: t('working', { agent }), note: t('ownerNote', { harness }) };
  if (owner.live) return { state: t('agentIdle', { agent }), note: t('ownerNote', { harness }) };
  return { state: t('sessionOffline'), note: t('offlineNote', { agent, harness }) };
}

/** An artifact no session owns, with nobody to hand it to now: the prompt that has a session take it over. */
function TakeOverPrompt({ choices }: { choices: HandOverChoices }) {
  const boot = useBoot();
  const [status, setStatus] = useState('');
  const prompt = takeOverText(boot);
  return (
    <div data-testid="assign-none" className="mb-3.5">
      <p className="mb-1.5 mt-0 text-xs text-fg-muted">{t('noSessionsOnline')}</p>
      <textarea readOnly value={prompt} aria-label={t('copyTakeOver')} className="block min-h-20 w-full resize-y rounded-lg border border-line bg-surface-2 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg outline-none focus:border-accent" />
      <div className="mt-1.5 flex items-center gap-2">
        <Button
          size="md"
          icon={<Copy className="size-3.5" />}
          onClick={async () => {
            await copyText(prompt);
            setStatus(t('promptCopied'));
          }}
        >
          {t('copyTakeOver')}
        </Button>
        <span role="status" className="min-w-0 flex-1 text-xs text-fg-muted">
          {status}
        </span>
      </div>
      <IdleApps choices={choices} />
    </div>
  );
}

/** The ask pane. */
export function AskPane() {
  const agent = useAgentName();
  const sent = useShell((state) => state.sent);
  const status = useShell((state) => state.askStatus);
  const ownerStatus = useOwnerState();
  const cloudAgent = useCloudAgent();
  const owner = useOwner();
  const boot = useBoot();
  const role = useRole();
  // Picking who gets it is the owner's, on this computer. The session that has it now is not one to move it to.
  const local = !cloudAgent && !boot.cloud && role === 'owner';
  const assignable = local && !owner;
  const listed = useHandOverChoices(local);
  const ownerKey = owner?.session ? `${owner.harness}:${owner.session}` : null;
  const choices = listed && ownerKey ? { ...listed, sessions: listed.sessions.filter((s) => s.key !== ownerKey), recent: listed.recent.filter((s) => s.key !== ownerKey) } : listed;
  /** There is someone to pick: the box's button hands over (no owner), or sends to the owner unless another is picked. */
  const picks = local && offersHandOver(choices);
  const handsOver = picks && !owner;
  const { state, note } = useStateLines(agent, handsOver);
  // A cloud host's agent: its own words for the dot, and "waiting for the agent" (there is no session to wait for).
  const badgeLabel = cloudAgent && ownerStatus !== 'working' ? t(cloudAgent.state === 'online' ? 'statusConnected' : cloudAgent.state === 'none' ? 'statusNoAgent' : 'statusOffline') : undefined;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const statusId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  /** The picker's Hand over, for the Enter key in the box. */
  const handOverNow = useRef<(() => void) | null>(null);
  const log = useRef<HTMLOListElement>(null);
  // Counted as claude.ai's Ask box counts it: the trimmed text in UTF-8 bytes. A longer draft stays here to edit.
  const trimmed = text.trim();
  const tooLong = utf8Bytes(trimmed) > MAX_ASK_BYTES;
  const canSend = !busy && trimmed !== '' && !tooLong;

  // Opened by the person, the message box takes the focus; opened by the Shell, the page keeps it.
  useEffect(() => {
    if (useShell.getState().askByPerson) input.current?.focus();
  }, []);
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [sent.length]);

  const submit = async (): Promise<void> => {
    if (!canSend) return;
    setBusy(true);
    if (await ask(text, agent)) setText('');
    setBusy(false);
  };

  /**
   * What goes to the session with the artifact: what is in the box. An empty artifact's prompt (what to make, and how
   * to take it over) follows it, as on its page; a written one with nothing in the box is handed over as it is.
   */
  const handOverRequest = (): { text: string; shown: string } | null => {
    if (boot.empty && boot.prompt) return { text: withBrief(trimmed, boot.prompt), shown: trimmed || t('emptyHandOverShown') };
    return trimmed ? { text: trimmed, shown: trimmed } : null;
  };
  const send = (): void => {
    if (picks) handOverNow.current?.();
    else void submit();
  };
  const sendLabel = t(owner?.wakeMode === 'draft' ? 'sendToConversation' : 'sendToAgent', { agent });
  const placeholder = t(boot.empty && !owner ? 'emptyBrief' : 'askPlaceholder');

  return (
    <aside
      aria-label={t('ask', { agent })}
      className="flex w-[360px] max-w-full shrink-0 flex-col border-l border-line bg-surface max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-10 max-md:shadow-popup"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-1.5">
        <span className="min-w-0 flex-1 truncate font-medium">{agent}</span>
        <OwnerBadge state={ownerStatus} {...(badgeLabel ? { label: badgeLabel } : {})} />
        <IconButton label={t('hideAsk')} icon={<X className="size-4" />} size="lg" onClick={() => showAsk(false)} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3.5">
        <p className="mb-1 mt-0 font-medium">{state}</p>
        {note ? <p className="mb-3.5 mt-0 text-xs text-fg-muted">{note}</p> : <div className="mb-3.5" />}
        {assignable && choices && !handsOver && !boot.empty ? <TakeOverPrompt choices={choices} /> : null}
        <ol ref={log} className="m-0 flex list-none flex-col gap-2.5 p-0">
          {sent.map((message, index) => (
            <Fragment key={`${message.at}-${index}`}>
              <li className="max-w-[92%] self-end whitespace-pre-wrap break-words rounded-2xl bg-surface-2 px-3 py-2">
                {message.text}
                <span className="mt-0.5 block text-[11px] text-fg-muted">
                  {ago(message.at)} · {t(cloudAgent && message.delivery === 'inbox' ? 'viaWaitingAgent' : DELIVERY[message.delivery])}
                </span>
              </li>
              {message.answer ? (
                // Fork: the agent's answer over a site's MCP (`ArtifactComments answer`).
                <li className="max-w-[92%] self-start whitespace-pre-wrap break-words rounded-2xl border border-border px-3 py-2" data-ask-answer="">
                  {message.answer}
                  <span className="mt-0.5 block text-[11px] text-fg-muted">{cloudAgent?.name ?? agent}</span>
                </li>
              ) : null}
            </Fragment>
          ))}
        </ol>
      </div>
      <div className="p-3">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            ref={input}
            rows={3}
            value={text}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-invalid={tooLong || undefined}
            aria-describedby={tooLong ? statusId : undefined}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !isComposingKey(event.nativeEvent)) {
                event.preventDefault();
                send();
              }
            }}
            className="block max-h-[40vh] min-h-[72px] w-full resize-y rounded-xl border border-line bg-surface-2 px-3 py-2.5 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
          />
          {picks ? null : (
            <div className="mt-2 flex items-center gap-2">
              <span role="status" className={`min-w-0 flex-1 text-xs ${tooLong ? 'text-danger' : 'text-fg-muted'}`}>
                {tooLong ? <span id={statusId}>{t('askTooLong')}</span> : status}
              </span>
              <Button type="submit" size="lg" variant="primary" disabled={!canSend} icon={<Send className="size-3.5" />}>
                {sendLabel}
              </Button>
            </div>
          )}
          {/* Someone to pick: who gets it is chosen beside the button. Nobody owns it: sending is handing it over. */}
          {picks ? (
            <div className="mt-2.5">
              {tooLong ? (
                <p id={statusId} role="status" className="mb-1.5 mt-0 text-xs text-danger">
                  {t('askTooLong')}
                </p>
              ) : null}
              {owner ? null : <p className="mb-1.5 mt-0 text-xs font-medium">{t('assignTo')}</p>}
              <HandOverPicker
                choices={choices}
                testid="assign"
                request={handOverRequest}
                disabled={tooLong}
                onDone={() => setText('')}
                submitRef={handOverNow}
                {...(owner
                  ? { stay: { label: `${owner.harnessTitle ?? owner.harness} · ${t('currentSession')}`, button: sendLabel, send: () => void submit(), disabled: !canSend, status } }
                  : {})}
              />
              {owner ? null : <IdleApps choices={choices} />}
            </div>
          ) : null}
        </form>
      </div>
    </aside>
  );
}

/**
 * Handing an artifact no session owns to an agent: the sessions online now, the apps that can start a new session for
 * it, the apps that open with the message filled in for the person to send, and the sessions seen lately that the
 * daemon can wake through their app, in one picker (`artifacts.assign`, `artifacts.start`). For a new session the person also picks
 * the model and its reasoning effort, where the app lists them (`harnesses.models`). The empty artifact's page and the
 * Ask pane both show it.
 */

import type { HandedTo, SessionModelsResult } from '@openartifactsai/protocol';
import { Copy, ExternalLink, Send, UserCheck } from 'lucide-react';
import { useEffect, useState, type MutableRefObject } from 'react';
import { Button } from '@openartifactsai/ui';
import { api } from '../../lib/api.ts';
import { ago, copyText } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { handOver, type HandOverTo, type SentImages } from '../actions.ts';
import { browserPlatform } from '../export-place.ts';
import { handOverChoices, handOverPick, handOverValue, keepLastModel, lastModels, modelGroups, modelPick, offersAppDefault, opensAppsHere, type HandOverChoices, type ModelPick, type StartableApp } from '../model.ts';
import { useBoot, useShell } from '../store.ts';

export { offersHandOver } from '../model.ts';

/** Where the person's last model in each app is kept, when the browser lets a page keep anything. */
function kept(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * The models a new session of `app` can run on: `null` while the daemon is asked, none listed for an app that lists
 * none (or no app). Asked once per connection and page.
 */
function useSessionModels(app: StartableApp | null): SessionModelsResult | null {
  const adapter = app?.models ? app.adapter : null;
  const [lists, setLists] = useState<Record<string, SessionModelsResult>>({});
  useEffect(() => {
    if (!adapter) return;
    let live = true;
    void api.sessionModels(adapter).then((list) => live && setLists((had) => ({ ...had, [adapter]: list })));
    return () => {
      live = false;
    };
  }, [adapter]);
  return adapter ? (lists[adapter] ?? null) : { models: [] };
}

/**
 * Who the artifact can be handed to now, or `null` until the daemon said (or while `on` is false). Asked again on
 * every artifact refresh: sessions and apps come and go (`harness/changed`).
 */
export function useHandOverChoices(on = true): HandOverChoices | null {
  const artifact = useShell((state) => state.artifact);
  const computer = useShell((state) => state.boot?.computer?.platform);
  const [choices, setChoices] = useState<HandOverChoices | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.harnesses().then(
      (info) => live && setChoices(handOverChoices(info, opensAppsHere(computer, browserPlatform(navigator.userAgent)))),
      () => live && setChoices(handOverChoices(null)),
    );
    return () => {
      live = false;
    };
  }, [artifact, on, computer]);
  return on ? choices : null;
}

/** The picker's value for the session that owns the artifact (`stay`). */
const STAY = 'stay';

/** The connected agent apps with no session to pick: what to do to use one of them. */
export function IdleApps({ choices }: { choices: HandOverChoices | null }) {
  if (!choices?.idle.length) return null;
  return (
    <p data-testid="hand-over-idle" className="mb-0 mt-1.5 text-xs text-fg-muted">
      {t('appsNoSession', { apps: choices.idle.join(', ') })}
    </p>
  );
}

/**
 * The app that was opened with the message filled in, while no session has the artifact: the person still has to send it
 * there. Null once a session has it, and where the page is not this computer's.
 */
export function useHandedTo(): HandedTo | null {
  const boot = useBoot();
  const handedTo = useShell((state) => (state.artifact && !state.artifact.owner ? state.artifact.handedTo : undefined));
  return handedTo && !boot.cloud && !boot.typeServer ? handedTo : null;
}

/**
 * What the person does next while it waits there ({@link useHandedTo}): which app and when, a way to open it again, and
 * the prompt to copy, always: nothing here can tell whether the app came up. `prompt`: what is copied and filled in
 * again. `onOther`: shows who else can take it. `page`: it leads the empty artifact's page, not a card in the pane.
 */
export function HandedToNotice({ prompt, onOther, page = false, className = '' }: { prompt: string; onOther?: () => void; page?: boolean; className?: string }) {
  const handedTo = useHandedTo();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  if (!handedTo) return null;
  const size = page ? 'lg' : 'md';
  const again = async (): Promise<void> => {
    setBusy(true);
    setStatus(t('openingApp', { app: handedTo.title }));
    const failure = await handOver({ adapter: handedTo.id, label: handedTo.title, link: true }, prompt);
    setStatus(failure ?? useShell.getState().askStatus);
    setBusy(false);
  };
  return (
    <section data-testid="handed-to" className={`${page ? '' : 'rounded-lg border border-line bg-surface-2 px-3 py-2.5'} ${className}`}>
      {page ? <h2 className="mb-2 mt-0 text-base font-semibold">{t('handedToTitle', { app: handedTo.title })}</h2> : <p className="mb-0 mt-0 text-[13px] font-medium">{t('handedToTitle', { app: handedTo.title })}</p>}
      <p className={page ? 'mb-0 mt-0 text-fg-muted' : 'mb-0 mt-1 text-xs text-fg-muted'}>
        {t('handedToBody', { app: handedTo.title })} <span className="whitespace-nowrap">{ago(handedTo.at)}</span>
      </p>
      <div className={`flex flex-wrap items-center gap-2 ${page ? 'mt-3' : 'mt-2'}`}>
        <Button size={size} data-testid="handed-to-again" disabled={busy} icon={<ExternalLink className="size-3.5" />} onClick={() => void again()}>
          {t('handedToAgain')}
        </Button>
        {onOther ? (
          <Button size={size} data-testid="handed-to-other" icon={<UserCheck className="size-3.5" />} onClick={onOther}>
            {t('handedToOther')}
          </Button>
        ) : null}
        <Button size={size} data-testid="handed-to-copy" icon={<Copy className="size-3.5" />} onClick={async () => setStatus(t((await copyText(prompt)) ? 'promptCopied' : 'promptNotCopied'))}>
          {t('handedToCopy')}
        </Button>
      </div>
      <p role="status" className="mb-0 mt-1.5 text-xs text-fg-muted empty:hidden">
        {status}
      </p>
    </section>
  );
}

/**
 * The artifact was just started in the conversation beside this page, whose agent has not taken it yet: its words are
 * there, so there is no one to pick, and the prompt to copy is only for when nothing happens.
 */
export function useStartedHere(): boolean {
  const boot = useBoot();
  return useShell((state) => !!state.startNote?.here && !!state.artifact && !state.artifact.owner) && !boot.cloud && !boot.typeServer;
}

/** Keep the destination with the draft. Lists of available sessions and models are fetched only by visible pickers. */
export function useHandOverDraft() {
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [picked, setPicked] = useState<Record<string, ModelPick>>({});
  return { chosen, setChosen, busy, setBusy, status, setStatus, picked, setPicked };
}

/**
 * The picker and its Hand over button. `request`: what reaches the session with the artifact (`text`, with any `images`)
 * and what the pane's log says was sent (`shown`), read when the button is pressed; without it the session gets what waited.
 * `testid` names its parts for tests (`<testid>-box`, `-session`, `-button`; `-models`, `-model`, `-effort` for a new
 * session in an app that lists its models). `disabled`: what the person wrote cannot go as it is. `onDone`: it was
 * handed over (or a session was started for it). `submitRef` is given the button's action, for a box beside the picker
 * whose Enter key hands over too. An app that is only opened (`choices.links`) has nothing yet: what the person wrote
 * stays in the box, and `onDone` is not called.
 *
 * `stay`: the artifact has an owner session. It is the picker's first choice and the one it starts on; with it picked
 * the button is the form's own Send (`stay.button`, a submit button) and `stay.send` runs. Any other choice moves the
 * artifact to the session picked, with what is in the box.
 */
export function HandOverPicker({ draft, choices, request, testid, size = 'md', disabled = false, onDone, submitRef, stay }: {
  draft: ReturnType<typeof useHandOverDraft>;
  choices: HandOverChoices;
  request?: () => { text: string; shown: string; images?: SentImages } | null;
  testid: string;
  size?: 'md' | 'lg';
  disabled?: boolean;
  onDone?: () => void;
  submitRef?: MutableRefObject<(() => void) | null>;
  stay?: { key: string | null; label: string; button: string; send: () => void; disabled: boolean; status: string };
}) {
  const { chosen, setChosen, busy, setBusy, status, setStatus, picked, setPicked } = draft;
  const [defaults] = useState(() => lastModels(kept()));
  // An explicit choice of "current session" identifies that session even if the owner changes while hidden.
  const current = stay?.key ? handOverValue({ session: stay.key }) : STAY;
  const pick = stay && (!chosen || chosen === current) ? STAY : handOverPick(choices, chosen);
  const app = choices.apps.find((a) => handOverValue({ adapter: a.adapter }) === pick) ?? null;
  const link = choices.links.find((a) => handOverValue({ adapter: a.adapter }) === pick) ?? null;
  const models = useSessionModels(app);
  const selected = app && picked[app.harness];
  const on = modelPick(models, app ? selected ?? defaults[app.harness] : undefined);
  // Only a saved default may fall back silently. An explicit model or effort is part of the draft.
  const unavailable = !!(models && selected && (selected.model !== on.model || (selected.effort && selected.effort !== on.effort)));
  const efforts = models?.models.find((m) => m.id === on.model)?.efforts ?? [];
  const groups = modelGroups(models);
  const chooseTarget = (value: string): void => {
    if (unavailable && app) {
      const next = { ...picked };
      delete next[app.harness];
      setPicked(next);
    }
    setChosen(value === STAY ? current : value);
  };
  const choose = (next: Partial<ModelPick>): void => {
    if (!app) return;
    // Picking a model also selects the app, even when it was offered first by default.
    setChosen(pick);
    setPicked((had) => ({ ...had, [app.harness]: { ...on, ...next } }));
  };
  const target = (): HandOverTo | null => {
    const session = [...choices.sessions, ...choices.recent].find((s) => handOverValue({ session: s.key }) === pick);
    if (session) return { session: session.key, label: session.label };
    if (link) return { adapter: link.adapter, label: link.label, link: true };
    return app ? { adapter: app.adapter, label: app.label, ...(on.model ? { model: on.model, ...(on.effort ? { effort: on.effort } : {}) } : {}) } : null;
  };
  // Not while the app's models are still asked for: the session starts on what the person sees picked.
  const canSubmit = !busy && !disabled && !!pick && !!models && !unavailable;
  const submit = async (): Promise<void> => {
    const to = target();
    if (!to || !canSubmit) return;
    if (app && models.models.length) keepLastModel(kept(), app.harness, on);
    setBusy(true);
    setStatus(t(link ? 'openingApp' : 'adapter' in to ? 'startingSession' : 'assigning', { app: to.label }));
    const said = request?.();
    // Done, the artifact has its owner and this picker goes: the Ask pane says what happened. A new session that
    // takes the artifact over itself leaves the picker up meanwhile, so it says so here too.
    const failure = await handOver(to, said?.text ?? null, said?.shown, !!stay, said?.images);
    setStatus(failure ?? ('adapter' in to ? useShell.getState().askStatus : ''));
    setBusy(false);
    if (failure === null && !link) {
      // Moved: the picker is back on the owner, which is the one picked now.
      setChosen('');
      onDone?.();
    }
  };
  if (submitRef) submitRef.current = () => (pick === STAY ? stay?.send() : void submit());
  const fieldClass = `rounded-lg border border-line bg-surface-2 px-2 text-[13px] text-fg outline-none focus:border-accent ${size === 'lg' ? 'h-9' : 'h-8'}`;
  const sessions = choices.sessions.map((s) => (
    <option key={s.key} value={handOverValue({ session: s.key })}>
      {s.label}
    </option>
  ));
  const apps = choices.apps.map((a) => (
    <option key={a.adapter} value={handOverValue({ adapter: a.adapter })}>
      {t('assignNewSession', { app: a.label })}
    </option>
  ));
  const links = choices.links.map((a) => (
    <option key={a.adapter} value={handOverValue({ adapter: a.adapter })}>
      {t(a.pluginMissing ? 'assignOpenAppNoPlugin' : 'assignOpenApp', { app: a.label })}
    </option>
  ));
  // A session that is not online has no title the person gave it everywhere: when it was last heard from tells them apart.
  const recent = choices.recent.map((s) => (
    <option key={s.key} value={handOverValue({ session: s.key })}>
      {s.seenAt ? `${s.label} · ${ago(s.seenAt)}` : s.label}
    </option>
  ));
  const kinds = [sessions, apps, links, recent].filter((kind) => kind.length > 0).length + (stay ? 1 : 0);
  return (
    <div data-testid={`${testid}-box`}>
      <div className="flex items-center gap-2">
        <select
          data-testid={`${testid}-session`}
          aria-label={t(stay ? 'askTarget' : 'assignPick')}
          title={stay ? t('askTarget') : undefined}
          value={unavailable ? '' : pick}
          disabled={busy}
          onChange={(event) => chooseTarget(event.target.value)}
          className={`${fieldClass} min-w-0 flex-1`}
        >
          {(!pick || unavailable) && <option value="" disabled>{busy ? t('assigning') : t('assignUnavailable')}</option>}
          {/* Groups only when more than one kind is offered: one kind needs no heading. */}
          {stay ? <option value={STAY}>{stay.label}</option> : null}
          {kinds > 1 ? (
            <>
              {sessions.length ? <optgroup label={t('assignGroupSessions')}>{sessions}</optgroup> : null}
              {apps.length ? <optgroup label={t('assignGroupApps')}>{apps}</optgroup> : null}
              {links.length ? <optgroup label={t('assignGroupLinks')}>{links}</optgroup> : null}
              {recent.length ? <optgroup label={t('assignGroupRecent')}>{recent}</optgroup> : null}
            </>
          ) : (
            <>
              {sessions}
              {apps}
              {links}
              {recent}
            </>
          )}
        </select>
        {pick === STAY && stay ? (
          <Button type="submit" size={size} variant="primary" disabled={busy || stay.disabled} icon={<Send className="size-3.5" />}>
            {stay.button}
          </Button>
        ) : (
          <Button size={size} variant="primary" data-testid={`${testid}-button`} disabled={!canSubmit} icon={link ? <ExternalLink className="size-3.5" /> : <UserCheck className="size-3.5" />} onClick={() => void submit()}>
            {t(link ? 'openAppButton' : 'assignButton')}
          </Button>
        )}
      </div>
      {app?.models && !unavailable && (!models || models.models.length > 0) && (
        <div data-testid={`${testid}-models`} className="mt-1.5 flex items-center gap-2">
          <select
            data-testid={`${testid}-model`}
            aria-label={t('startModel')}
            title={t('startModel')}
            value={on.model}
            disabled={busy || !models}
            onChange={(event) => choose({ model: event.target.value, effort: '' })}
            className={`${fieldClass} min-w-0 flex-1`}
          >
            {!models && <option value="">{t('startModelsLoading')}</option>}
            {/* An app that names no default: the session can start on whatever the app itself would use. */}
            {offersAppDefault(models) && <option value="">{t('startModelDefault')}</option>}
            {groups.map(({ group, models: listed }) => {
              const options = listed.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ));
              return group && groups.length > 1 ? (
                <optgroup key={group} label={group}>
                  {options}
                </optgroup>
              ) : (
                options
              );
            })}
          </select>
          {efforts.length > 0 && (
            <select
              data-testid={`${testid}-effort`}
              aria-label={t('startEffort')}
              title={t('startEffort')}
              value={on.effort}
              disabled={busy}
              onChange={(event) => choose({ effort: event.target.value })}
              className={`${fieldClass} max-w-[45%] shrink-0`}
            >
              {efforts.map((e) => (
                <option key={e.id} value={e.id}>
                  {t('startEffortOption', { effort: e.label })}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {link ? <p className="mb-0 mt-1.5 text-xs text-fg-muted">{t('openAppHint', { app: link.label })}</p> : null}
      <p role="status" className="mb-0 mt-1.5 text-xs text-fg-muted">
        {pick === STAY && stay ? stay.status : status}
      </p>
    </div>
  );
}

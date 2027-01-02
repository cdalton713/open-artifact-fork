/**
 * What fills the Shell under its bar: the artifact page in its frame, the
 * empty state (hand the artifact to an agent), or the problem state.
 */

import { SHELL_FRAME_NAME, builtinStartOf } from '@openartifactsai/protocol';
import { Copy, ExternalLink, FilePlus, LoaderCircle, MessageSquare, MessagesSquare, Play, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, cn } from '@openartifactsai/ui';
import { OwnerBadge, StatusDot } from '../../components/OwnerBadge.tsx';
import { copyText } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { chosenLanguage, saidLanguage, viewerLanguage } from '../../lib/language.ts';
import { attachEmbedLayer, attachFrame, embedded, frameLoaded, passFocus } from '../bridge.ts';
import { ask, checkWritten, frameShown, markPhase, newSession, openOwnerSession, retryBoot, startBlank } from '../actions.ts';
import { placeToastsOver } from '../frame-toasts.ts';
import { useAgentName, useCloud, useMayAsk, useOpenOwnerMode, useOwnerState, useRole, useWorking } from '../hooks.ts';
import { COVER_FADE_MS, addressWithoutThread, pageAddress, pageOriginOf, withBrief } from '../model.ts';
import { alignSpin } from '../preboot.ts';
import { pageBehindDialog } from '../page-inert.ts';
import { snapshotOf } from '../snapshot.ts';
import { useBoot, useShell } from '../store.ts';
import { HandedToNotice, HandOverPicker, IdleApps, offersHandOver, useHandedTo, useHandOverChoices, useHandOverDraft, useStartedHere } from './HandOver.tsx';
import { modelText, openSessionLabel, sessionTip, useOwnerSession } from './OwnerSession.tsx';
import { RestrictedNotice } from './RestrictedNotice.tsx';
import { StartRequestText, useStartRequest } from './StartRequest.tsx';

/**
 * The page is on its way: the spinner of the page's skeleton (`index.html`), on the same clock, so one spinner turns
 * from the first paint until the page shows.
 */
export function PageLoading({ hiding = false }: { hiding?: boolean }) {
  return (
    <div
      role="status"
      data-shell-loading={hiding ? undefined : ''}
      aria-label={t('loading')}
      aria-hidden={hiding || undefined}
      className={cn(
        'absolute inset-0 flex items-center justify-center bg-canvas transition-opacity motion-reduce:transition-none',
        hiding && 'pointer-events-none opacity-0',
      )}
      style={{ transitionDuration: `${COVER_FADE_MS}ms` }}
    >
      <LoaderCircle ref={alignSpin} className="size-6 animate-spin text-fg-subtle motion-reduce:animate-none" />
    </div>
  );
}

const reducedMotion = (): boolean => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/**
 * The artifact page, in the frame named `open-artifacts-shell` with `open_artifacts_shell` and `open_artifacts_id` on its
 * address. The frame loads at once under a cover that fades when the page is ready.
 */
export function PageFrame() {
  const boot = useBoot();
  const ready = useShell((state) => state.pageReady);
  // A dialog of the Shell's own over the page: the page cannot take the focus from it.
  const behind = useShell(pageBehindDialog);
  const [covered, setCovered] = useState(true);
  // Computed once: the `comment` thread moves from the Shell's address to the page's.
  const src = useMemo(() => pageAddress(boot, location.href, embedded, viewerLanguage(), saidLanguage() !== null || chosenLanguage() !== null), [boot]);
  useEffect(() => {
    const rest = addressWithoutThread(location.href);
    if (rest) history.replaceState(history.state, '', rest);
  }, []);
  useEffect(() => {
    if (!ready) {
      setCovered(true);
      return;
    }
    frameShown();
    passFocus();
    const timer = setTimeout(() => setCovered(false), reducedMotion() ? 0 : COVER_FADE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  const origin = pageOriginOf(boot.page, location.href);
  const ref = useCallback((element: HTMLIFrameElement | null): void => {
    attachFrame(element, origin);
    placeToastsOver(element);
    if (element) markPhase('oa:frame-src');
  }, [origin]);
  const onLoad = (): void => {
    frameLoaded();
    markPhase('oa:frame-load');
  };
  if (!src) return null;
  const restricted = boot.pageKind === 'static' && Boolean(boot.sandbox);
  return (
    <>
      <iframe
        ref={ref}
        name={SHELL_FRAME_NAME}
        src={src}
        title={boot.title}
        // The devices past the browser's own prompt: the page's inner shell passes each to the page only once the
        // person allowed it (`device-shell.ts`).
        allow={restricted ? 'clipboard-read; clipboard-write; fullscreen; translator; language-detector' : 'clipboard-read; clipboard-write; fullscreen; screen-wake-lock; translator; language-detector; microphone; camera; display-capture; geolocation; accelerometer; gyroscope; magnetometer; midi'}
        // A restricted static type's page (installed, or a project not trusted yet): no popups, no top navigation, and
        // no microphone, camera or screen to record.
        sandbox={restricted ? boot.sandbox : undefined}
        onLoad={onLoad}
        inert={!ready || behind}
        className="absolute inset-0 size-full border-0 bg-surface"
      />
      {boot.cloud ? (
        // On a site, the artifacts the page shows in its elements, drawn over it by the Shell (`embed-overlay.ts`): the
        // page frame's box, taking no pointer itself, and hidden (under the cover) until the page shows.
        <div
          ref={attachEmbedLayer}
          data-embed-layer=""
          inert={!ready || behind}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={ready ? undefined : { visibility: 'hidden' }}
        />
      ) : null}
      {(!ready || covered) && <PageLoading hiding={ready} />}
    </>
  );
}

/** How often an empty artifact that has its session looks for its first file, ms. */
const WRITTEN_POLL_MS = 2000;

/** The empty artifact's prompt, to copy by hand, under `label`. */
function PromptToCopy({ label, prompt, onCopied }: { label: string; prompt: string; onCopied(copied: boolean): void }) {
  return (
    <>
      <p className="mb-1.5 mt-5 text-xs text-fg-muted">{label}</p>
      <textarea
        readOnly
        data-testid="empty-artifact-prompt"
        value={prompt}
        aria-label={t('emptyPrompt')}
        className="block min-h-24 w-full resize-y rounded-lg border border-line bg-surface-2 px-3 py-2.5 font-mono text-xs leading-relaxed text-fg outline-none focus:border-accent"
      />
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button
          size="lg"
          icon={<Copy className="size-3.5" />}
          onClick={async () => onCopied(await copyText(prompt))}
        >
          {t('copy')}
        </Button>
      </div>
    </>
  );
}

/**
 * Made but not written yet. The person says what it should be and hands it to an agent here: a session online now or
 * an app that starts one (`HandOver.tsx`: it gets the request and the take-over prompt), a new session through the
 * host, or by copying the prompt. Once a session has it, the page says so and shows the artifact as soon as its first
 * file is written. A type people start by hand (`BUILTIN_START.blank`) can also be started blank, in its editor.
 */
export function EmptyArtifact() {
  const boot = useBoot();
  const agent = useAgentName();
  // A cloud host has no folder to name and no session to start here.
  const cloud = !!useCloud();
  const role = useRole();
  const hostSessions = useShell((state) => !!state.host?.caps.sessions) && !cloud;
  const blank = !cloud && !boot.read_only && builtinStartOf(boot.type) === 'blank';
  // The library's record once it is read (it follows a hand-over), the boot's until then.
  const owner = useShell((state) => (state.artifact ? state.artifact.owner : state.boot?.owner) ?? null);
  const ownerLive = useShell((state) => (state.artifact?.owner ? !!(state.artifact.owner.live || state.artifact.owner.wakes || state.artifact.owner.working) : true));
  const working = useWorking();
  const ownerStatus = useOwnerState();
  const ownerSession = useOwnerSession();
  const openMode = useOpenOwnerMode();
  const harness = useShell((state) => state.artifact?.owner?.harnessTitle) ?? owner?.harness ?? '';
  // Handing over is the owner's, on this computer.
  const choices = useHandOverChoices(!cloud && !owner && role === 'owner');
  const draft = useHandOverDraft();
  const [status, setStatus] = useState('');
  const [starting, setStarting] = useState(false);
  // What the person says it should be goes before the hand-over prompt, so the agent has something to build. Started
  // from its type's form, the request made there says it instead (StartRequest.tsx), and the prompt has an agent adopt
  // the artifact, which hands it that request.
  const [brief, setBrief] = useState('');
  const start = useStartRequest();
  const startNote = useShell((state) => state.startNote);
  const handedTo = useHandedTo();
  const startedHere = useStartedHere();
  // The person wants another agent for it than the app that was opened: who there is shows as before.
  const [other, setOther] = useState(false);
  const prompt = start ? (boot.prompt ?? '') : withBrief(brief, boot.prompt ?? '');
  // A session has it: its first file may land at any moment, and the page then takes this state's place.
  useEffect(() => {
    if (!owner || cloud) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void checkWritten();
    }, WRITTEN_POLL_MS);
    return () => clearInterval(timer);
  }, [owner, cloud]);
  const startBlankButton = blank ? (
    <Button
      size="lg"
      data-testid="start-blank"
      icon={<FilePlus className="size-3.5" />}
      disabled={starting}
      onClick={async () => {
        setStarting(true);
        setStatus(t('startingBlank'));
        const failure = await startBlank();
        setStarting(false);
        setStatus(failure ?? '');
      }}
    >
      {t('startBlank')}
    </Button>
  ) : null;
  const said = (
    <p role="status" className="mt-2 text-xs text-fg-muted">
      {status}
    </p>
  );
  if (owner) {
    const appLabel = ownerSession?.app || harness || agent;
    const model = modelText(ownerSession);
    const cardDetails = [ownerSession?.title ? appLabel : null, model].filter(Boolean).join(' · ');
    const showSessionCard = !!(working || ownerLive || ownerSession?.title || model || openMode);
    return (
      <div data-testid="empty-artifact" data-owned="" data-working={working ? '' : undefined} className="max-w-2xl px-8 py-10">
        <h2 className="mb-2 mt-0 flex items-center gap-2 text-base font-semibold">
          {working ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
          ) : (
            <StatusDot state={ownerStatus} />
          )}
          <span>{t(working ? 'emptyOwnedWorkingTitle' : 'emptyOwnedTitle', { agent })}</span>
        </h2>
        <p className="mb-0 mt-0 text-fg-muted">
          {t(working ? 'emptyOwnedWorking' : ownerLive ? 'emptyOwnedBody' : 'emptyOwnedOffline', { agent, harness })}
        </p>
        {showSessionCard ? (
          <div
            data-testid="empty-owner-session"
            title={sessionTip(ownerSession)}
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <MessagesSquare className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-sm font-medium text-fg">{ownerSession?.title || appLabel}</p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
                  <OwnerBadge state={ownerStatus} />
                  {cardDetails ? <span className="truncate">{cardDetails}</span> : null}
                </div>
              </div>
            </div>
            {openMode ? (
              <Button
                size="md"
                variant="primary"
                data-testid="empty-open-session"
                icon={<ExternalLink className="size-3.5" />}
                onClick={() => void openOwnerSession()}
              >
                {openSessionLabel(openMode, appLabel)}
              </Button>
            ) : null}
          </div>
        ) : null}
        <PromptToCopy label={t('emptyOtherSession')} prompt={prompt} onCopied={(copied) => setStatus(t(copied ? 'promptCopied' : 'promptNotCopied'))} />
        {startBlankButton ? <div className="mt-2.5 flex flex-wrap gap-2">{startBlankButton}</div> : null}
        {blank ? <p className="mb-0 mt-2 text-xs text-fg-muted">{t('emptyOrBlank')}</p> : null}
        {said}
      </div>
    );
  }
  const offered = offersHandOver(choices);
  // The app that was opened is said by its own notice.
  const noted = startNote?.message && (startNote.failed || !handedTo) ? (
    <p data-testid="start-note" role={startNote.failed ? 'alert' : 'status'} className={`mb-3 mt-0 flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[13px] ${startNote.failed ? 'text-fg' : 'text-fg-muted'}`}>
      {startNote.failed ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /> : null}
      <span className="min-w-0 break-words">{startNote.message}</span>
    </p>
  ) : null;
  if ((handedTo || startedHere) && !other) {
    return (
      <div data-testid="empty-artifact" data-handed="" className="max-w-2xl px-8 py-10">
        {handedTo ? (
          <HandedToNotice page prompt={prompt} onOther={() => setOther(true)} className="mb-6" />
        ) : (
          <section data-testid="started-here" className="mb-6">
            <h2 className="mb-2 mt-0 text-base font-semibold">{t('startedHereTitle')}</h2>
            <p className="mb-3 mt-0 text-fg-muted">{t('startedHere')}</p>
            <Button size="lg" icon={<Copy className="size-3.5" />} onClick={async () => setStatus(t((await copyText(prompt)) ? 'promptCopied' : 'promptNotCopied'))}>
              {t('handedToCopy')}
            </Button>
            {said}
          </section>
        )}
        {noted}
        {start ? (
          <>
            <p className="mb-1.5 mt-0 text-sm font-medium">{t('handedToHas')}</p>
            <StartRequestText text={start.text} />
          </>
        ) : null}
        <p className="mb-0 mt-4 text-xs text-fg-muted">{t('handedToFoot')}</p>
      </div>
    );
  }
  return (
    <div data-testid="empty-artifact" className="max-w-2xl px-8 py-10">
      {start ? (
        <>
          <h2 className="mb-2 mt-0 text-base font-semibold">{t('startRequestTitle')}</h2>
          <p className="mb-3 mt-0 text-fg-muted">{t('startRequestBody', { type: boot.typeTitle })}</p>
          <p className="mb-1.5 mt-0 text-sm font-medium">{t('startRequestLabel')}</p>
          <div className="mb-3">
            <StartRequestText text={start.text} />
          </div>
        </>
      ) : (
        <>
          <h2 className="mb-2 mt-0 text-base font-semibold">{t('emptyTitle')}</h2>
          <p className="mb-3 mt-0 text-fg-muted">{cloud ? t('emptyBodyCloud', { type: boot.typeTitle }) : t('emptyBody', { type: boot.typeTitle, root: boot.root })}</p>
          <label htmlFor="empty-artifact-brief" className="mb-1.5 block text-sm font-medium">
            {t('emptyBrief')}
          </label>
          <textarea
            id="empty-artifact-brief"
            data-testid="empty-artifact-brief"
            autoFocus
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
            placeholder={t('emptyBriefPlaceholder')}
            className="mb-3 block min-h-20 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-sm leading-relaxed text-fg outline-none placeholder:text-fg-muted focus:border-accent"
          />
        </>
      )}
      {noted}
      <HandedToNotice prompt={prompt} className="mb-3" />
      {offered ? (
        <>
          <p className="mb-1.5 mt-0 text-sm font-medium">{t('assignTo')}</p>
          <HandOverPicker draft={draft} choices={choices} testid="empty-hand-over" size="lg" request={() => ({ text: prompt, shown: start?.text ?? (brief.trim() || t('emptyHandOverShown')) })} />
        </>
      ) : choices ? (
        <p data-testid="empty-no-session" className="mb-0 mt-0 text-xs text-fg-muted">
          {t(hostSessions ? 'emptyNoSessionsHost' : 'emptyNoSessions')}
        </p>
      ) : null}
      <IdleApps choices={choices} />
      {hostSessions || startBlankButton ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {hostSessions ? (
            <Button
              size="lg"
              variant={offered ? 'secondary' : 'primary'}
              icon={<Play className="size-3.5" />}
              onClick={() => {
                newSession(prompt);
                setStatus(t('sentToSession'));
              }}
            >
              {t('startSession', { agent })}
            </Button>
          ) : null}
          {startBlankButton}
        </div>
      ) : null}
      {blank ? <p className="mb-0 mt-2 text-xs text-fg-muted">{t('emptyOrBlank')}</p> : null}
      <PromptToCopy label={t(start ? 'startRequestPaste' : cloud ? 'emptyPasteCloud' : 'emptyOrPaste')} prompt={prompt} onCopied={(copied) => setStatus(t(copied ? 'promptCopied' : 'promptNotCopied'))} />
      {said}
    </div>
  );
}

/** The page cannot open: why, where its folder is, and a way to ask the agent to look. */
export function ProblemState() {
  const boot = useBoot();
  const agent = useAgentName();
  const status = useShell((state) => state.askStatus);
  const canRetry = useShell((state) => state.canRetry);
  const cloud = !!useCloud();
  // A snapshot view has no agent and no folder to name; only a cloud host hides Ask by role (elsewhere it shows as it always did).
  const snapshot = !!snapshotOf(boot);
  const askable = (useMayAsk() || !cloud) && !snapshot;
  const problem = boot.problem || t('noPage');
  return (
    <div className="max-w-2xl px-8 py-10">
      <h2 className="mb-2 mt-0 flex items-center gap-2 text-base font-semibold">
        <TriangleAlert className="size-4 text-warning" />
        {t('problemTitle')}
      </h2>
      <pre className="whitespace-pre-wrap break-words font-mono text-xs text-fg-muted">{problem}</pre>
      {cloud || snapshot ? null : <p className="text-xs text-fg-muted">{t('folder', { root: boot.root })}</p>}
      <div className="flex flex-wrap gap-2">
        {canRetry ? (
          <Button size="lg" variant="primary" icon={<RotateCw className="size-3.5" />} onClick={() => void retryBoot()}>
            {t('tryAgain')}
          </Button>
        ) : null}
        {askable ? (
          <Button size="lg" icon={<MessageSquare className="size-3.5" />} onClick={() => void ask(t('problemAsk', { problem }), agent)}>
            {t('askToLook', { agent })}
          </Button>
        ) : null}
      </div>
      <p role="status" className="mt-2 text-xs text-fg-muted">
        {status}
      </p>
    </div>
  );
}

/** A newer type release wrote the artifact: the page is view-only here, and how to update. */
function ReadOnlyNotice() {
  const boot = useBoot();
  const unknown = '?';
  return (
    <p role="status" className="m-0 flex shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 text-xs text-fg-muted">
      <TriangleAlert className="size-3.5 shrink-0 text-warning" />
      {t('readOnlyNewer', { type: boot.typeTitle, release: boot.type_release ?? unknown, version: boot.type_version ?? unknown })}
    </p>
  );
}

/** The page (or the spinner while it is being opened), or the empty or problem state. */
export function Stage() {
  const boot = useBoot();
  const gen = useShell((state) => state.bootGen);
  // A page made with someone else's template: the bar that says so (and lifts it) goes above it.
  const restricted = useShell((state) => !!state.artifact?.restricted);
  const content = boot.pending ? (
    <PageLoading />
  ) : boot.empty ? (
    <EmptyArtifact />
  ) : boot.problem || !boot.page ? (
    <ProblemState />
  ) : (
    <PageFrame key={gen} />
  );
  if ((boot.read_only || restricted) && !boot.pending) {
    return (
      <main className="relative flex min-w-0 flex-1 flex-col">
        {boot.read_only ? <ReadOnlyNotice /> : null}
        <RestrictedNotice />
        <div className="relative min-h-0 flex-1 overflow-auto">{content}</div>
      </main>
    );
  }
  return <main className="relative min-w-0 flex-1 overflow-auto">{content}</main>;
}

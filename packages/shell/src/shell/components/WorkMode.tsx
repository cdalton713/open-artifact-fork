/**
 * How the person works on a published artifact, in the menu under its title: on this computer's local copy or live on its
 * site, where the copy stands, the next step for it, and the switch between the two. The computer's page
 * ({@link CopyItems}) and the site's ({@link SiteItems}: its owner's, when a computer of theirs works with it too) say it
 * alike. Beside the title only live work shows, as an icon ({@link LiveIcon}); a local copy is the usual way and shows
 * nothing.
 */

import { ExternalLink, Laptop, LoaderCircle, Radio } from 'lucide-react';
import { MenuItem, MenuLinkItem, cn } from '@openartifactsai/ui';
import type { ReactNode } from 'react';
import { ownsOnSite, syncsLater } from '../../lib/cloud.ts';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { copyLine, copyNote, copyProblem, liveOnly, shownState } from '../../lib/local-copy.ts';
import { usualWayHere } from '../../lib/work-here.ts';
import { openExternal } from '../bridge.ts';
import { said, workOn } from '../copy-actions.ts';
import { useCloudAgent, useNow } from '../hooks.ts';
import { workLocalHere } from '../site-mode.ts';
import { useBoot, useShell } from '../store.ts';
import { nextStep } from './CopyStatus.tsx';

const ICON = 'size-3.5';

/** One sentence after the other; Chinese has no space between them. */
const sentences = (...all: string[]): string => all.join(' ').replaceAll('。 ', '。');

/** The site whose page this is, when it says to its owner that they work live: one of their computers has the artifact too. */
function useLiveSite(): string | null {
  const boot = useBoot();
  const agent = useCloudAgent();
  const here = useShell((state) => state.here);
  const computer = agent?.state === 'online' || agent?.state === 'offline';
  if (boot.typeServer || !ownsOnSite(boot) || !(here || computer)) return null;
  return boot.cloud?.siteName || location.host;
}

/** What the icon beside the title says of live work. */
export interface LiveMark {
  /** "Live editing · connected to Team site". */
  says: string;
  /** Its site cannot be reached, or the computer is signed out of it. */
  wrong: boolean;
  /** A switch runs, to live or away from it. */
  busy: boolean;
}

/** Live work, for the icon beside the title; `null` on a local copy, and for an artifact that is not published. */
export function useLiveMark(): LiveMark | null {
  const site = useLiveSite();
  const leaving = useShell((state) => state.leaving);
  const copy = useShell((state) => state.copy);
  const says = (what: string): string => `${t('localCopyLiveName')} · ${what}`;
  if (site) return { says: says(leaving ? t('siteModeSwitching') : t('localCopyLiveNow', { site })), wrong: false, busy: leaving };
  const line = copyLine(copy);
  if (!line || (copy.status?.mode !== 'live' && copy.running !== 'live')) return null;
  return { says: says(t(line.main.key, line.main.vars)), wrong: line.tone !== 'quiet', busy: copy.running !== null };
}

/** The icon after the title's words, in the menu's button, which says it to a screen reader. */
export function LiveIcon({ mark }: { mark: LiveMark }) {
  const Icon = mark.busy ? LoaderCircle : Radio;
  return (
    <span aria-hidden data-shell-live={mark.busy ? 'busy' : mark.wrong ? 'wrong' : 'on'} className={cn('shrink-0', mark.wrong ? 'text-warning' : 'text-accent')}>
      <Icon className={cn(ICON, mark.busy && 'animate-spin motion-reduce:animate-none')} />
    </span>
  );
}

/** The rows' first lines: how the person works on it and how it stands; under it what that means, or what went wrong. */
function Head({ icon, line, note, tone, problem }: { icon: ReactNode; line: string; note?: string; tone?: string; problem?: string }) {
  return (
    <div data-work-head="" className="flex max-w-72 items-start gap-2 px-2 py-1">
      <span className={cn('flex h-5 w-4 shrink-0 items-center justify-center', tone ?? 'text-fg-muted')}>{icon}</span>
      <span className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">
        <span className="font-medium">{line}</span>
        {note ? (
          <span data-copy-problem={problem} className={cn('block text-xs leading-4', tone ?? 'text-fg-muted')}>
            {note}
          </span>
        ) : null}
      </span>
    </div>
  );
}

const Said = ({ children, ...data }: { children: ReactNode; [data: `data-${string}`]: string }) => (
  <p className="m-0 max-w-72 py-1 pl-8 pr-2 text-xs leading-4 text-fg-muted" {...data}>
    {children}
  </p>
);

/** On the daemon's own page: where this computer's copy stands, the next step, the other way of working, the site's page. */
function CopyItems() {
  const copy = useShell((state) => state.copy);
  const now = useNow();
  const { status } = copy;
  if (!status) return null;
  const site = status.siteName;
  const state = shownState(copy)!;
  const live = status.mode === 'live';
  const running = state === 'syncing';
  const line = copyLine(copy);
  const synced = status.syncedAt ? t('localCopySyncedAt', { when: ago(status.syncedAt, now) }) : t('localCopyNeverSynced');
  const whole = [t(live ? 'localCopyLiveName' : 'localCopyName'), line ? t(line.main.key, line.main.vars) : null, !line || line.time ? synced : null].filter(Boolean).join(' · ');
  const problem = running ? null : copyProblem(status);
  // A copy of one's own that is well says no more than that; whose it is, and what live means, is said.
  const note = problem ? t(problem.key, problem.vars) : status.owner || live ? said(copyNote(status)) : status.policy === 'manual' ? t('localCopyManual') : undefined;
  // Live, and its site is away: the daemon can bring no newest version here to switch to.
  const refusal = liveOnly(status) ?? (live && state === 'offline' ? { key: 'localCopySwitchLater' as const, vars: { site } } : null);
  const step = nextStep(status, running);
  const Step = step.icon;
  const Mode = live ? Radio : Laptop;
  return (
    <>
      <Head icon={<Mode className={ICON} />} line={whole} {...(note && { note })} {...(problem && { tone: status.state === 'failed' ? 'text-danger' : 'text-warning', problem: status.state })} />
      {/* Live work syncs by itself; signed out, there is something to do. A sync shows here how it goes: the menu stays. */}
      {!live || state === 'signed_out' ? (
        <MenuItem
          icon={<Step className={cn(ICON, running && 'animate-spin motion-reduce:animate-none')} />}
          disabled={running}
          stays={step.kind === 'sync'}
          description={whole}
          onSelect={step.run}
          data={{ 'data-copy-step': step.kind }}
        >
          {running ? t('localCopySyncing') : step.label}
        </MenuItem>
      ) : null}
      {/* Somebody else's is worked on live on its page there, which the last row opens. */}
      {status.owner ? null : refusal ? (
        <Said data-work-refusal="">{t(refusal.key, refusal.vars)}</Said>
      ) : live ? (
        <MenuItem icon={<Laptop className={ICON} />} disabled={running} note={t('localCopyWayLocalNote', { site })} onSelect={() => void workOn('local')} data={{ 'data-work': 'local' }}>
          {t('localCopyWayLocal')}
        </MenuItem>
      ) : (
        <MenuItem icon={<Radio className={ICON} />} disabled={running} note={sentences(t('localCopyAtOnce'), t('localCopyWayLiveReturns'))} onSelect={() => void workOn('live')} data={{ 'data-work': 'live' }}>
          {t('localCopyWayLive')}
        </MenuItem>
      )}
      <MenuItem icon={<ExternalLink className={ICON} />} onSelect={() => openExternal(status.url)} data={{ 'data-copy-open-site': '' }}>
        {t('localCopyOpenSite', { site })}
      </MenuItem>
    </>
  );
}

/**
 * Opens the artifact on this computer, at the place shown now, from a page that was not told where the computer is: at
 * the address a daemon usually has, in a tab of its own, as nobody may answer there. The page it comes to asks before it
 * switches (`packages/daemon/src/work-here.ts`). On a phone, and in a frame, only words.
 */
function OpenHere({ id }: { id: string }) {
  const address = usualWayHere(window, id, location.hash);
  if (!address) return <Said data-work-elsewhere="">{t('siteModeElsewhere')}</Said>;
  return (
    <MenuLinkItem href={address} target="_blank" rel="noopener noreferrer" icon={<Laptop className={ICON} />} note={t('siteModeOpenHereNote')}>
      {t('siteModeOpenHere')}
    </MenuLinkItem>
  );
}

/** On the site's page: that the person works live, and the way back to a local copy on their computer. */
function SiteItems({ site }: { site: string }) {
  const boot = useBoot();
  const agent = useCloudAgent();
  const here = useShell((state) => state.here);
  const leaving = useShell((state) => state.leaving);
  const others = useShell((state) => state.report.peers?.length ?? 0);
  const now = useNow();
  return (
    <>
      <Head
        icon={<Radio className={ICON} />}
        line={`${t('localCopyLiveName')} · ${t('localCopyLiveNow', { site })}`}
        note={syncsLater(agent) ? t('siteModeCopy', { when: ago(agent.syncedAt, now) }) : t('localCopyAtOnce')}
      />
      {here ? (
        <MenuItem
          icon={<Laptop className={ICON} />}
          disabled={leaving}
          note={sentences(...(others ? [t(others === 1 ? 'siteModeOthersOne' : 'siteModeOthers', { count: others })] : []), t('siteModeNeeds'))}
          onSelect={() => void workLocalHere()}
          data={{ 'data-work': 'local' }}
        >
          {leaving ? t('siteModeSwitching') : t('localCopyWayLocal')}
        </MenuItem>
      ) : (
        <OpenHere id={boot.id} />
      )}
    </>
  );
}

/** The menu's rows for it, and what comes after them; nothing for an artifact that is not published. */
export function WorkItems({ after }: { after: ReactNode }) {
  const site = useLiveSite();
  const copied = useShell((state) => !!state.copy.status);
  if (!site && !copied) return null;
  return (
    <>
      {site ? <SiteItems site={site} /> : <CopyItems />}
      {after}
    </>
  );
}

/**
 * The mark beside the title that says how the person works on a published artifact: on this computer's local copy, or
 * live on its site. The computer's page (`CopyStatus.tsx`) and the site's (`SiteMode.tsx`) draw it alike and at the same
 * place, and its menu switches between the two. The name goes last as the bar narrows: first the time, then the state's
 * words (a number stays), and only a phone keeps the icon alone.
 */

import { ChevronDown, Laptop, LoaderCircle, Radio } from 'lucide-react';
import type { ReplicaMode } from '@openartifactsai/protocol';
import { Menu, MenuRadioGroup, MenuRadioItem, cn } from '@openartifactsai/ui';
import type { ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';
import type { CopyTone } from '../../lib/local-copy.ts';

const TONE: Record<CopyTone, string> = { quiet: 'text-fg-muted', attention: 'text-warning', danger: 'text-danger' };
const DOT: Record<CopyTone, string> = { quiet: 'bg-fg-muted', attention: 'bg-warning', danger: 'bg-danger' };

export interface ModeMarkProps {
  mode: ReplicaMode;
  /** A sync or a switch runs. */
  busy: boolean;
  /** The state in a few words, and the time after it. */
  main: string | null;
  time?: string | null;
  tone?: CopyTone;
  /** What a narrow bar keeps of the state: how many changes or conflicts wait. */
  count?: number | null;
  /** Why something went wrong, read out after the state. */
  problem?: string | undefined;
  /** The menu. */
  children: ReactNode;
}

export function ModeMark({ mode, busy, main, time = null, tone = 'quiet', count = null, problem, children }: ModeMarkProps) {
  const live = mode === 'live';
  const name = t(live ? 'localCopyLiveName' : 'localCopyName');
  const whole = [name, main, time].filter(Boolean).join(' · ');
  const Icon = busy ? LoaderCircle : live ? Radio : Laptop;
  const waits = tone !== 'quiet' || !!count;
  return (
    <Menu
      trigger={
        <button
          type="button"
          aria-label={`${whole}. ${t('localCopyMenu')}`}
          aria-description={problem}
          title={whole}
          className={cn(
            'relative inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent max-sm:size-8 max-sm:justify-center max-sm:border-transparent max-sm:bg-transparent max-sm:px-0',
            live ? 'border-transparent bg-accent-soft text-accent hover:brightness-95' : 'border-line bg-surface text-fg hover:bg-hover data-[popup-open]:bg-hover',
          )}
        >
          <Icon aria-hidden className={cn('size-3.5 shrink-0', busy && 'animate-spin motion-reduce:animate-none')} />
          <span className="shrink-0 font-medium max-sm:hidden">{name}</span>
          {main ? <span className={cn('truncate max-lg:hidden', live && tone === 'quiet' ? 'max-xl:hidden' : TONE[tone])}>{main}</span> : null}
          {time ? <span className="truncate text-fg-muted max-xl:hidden">{main ? `· ${time}` : time}</span> : null}
          {count ? <span className={cn('shrink-0 rounded-full bg-surface-2 px-1.5 text-[11px] leading-4 tabular-nums sm:max-lg:inline hidden', TONE[tone])}>{count}</span> : null}
          <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60 max-sm:hidden" />
          {waits ? <span aria-hidden className={cn('absolute right-1 top-1 size-1.5 rounded-full sm:hidden', DOT[tone])} /> : null}
        </button>
      }
    >
      <div className="w-[min(20rem,calc(100vw-2rem))]">{children}</div>
    </Menu>
  );
}

/** The menu's first lines: the whole state, and what it means or why something went wrong. */
export function ModeHead({ line, note, tone, state }: { line: string; note: string; tone?: Exclude<CopyTone, 'quiet'> | undefined; state?: string | undefined }) {
  return (
    <div className="px-2 pb-1.5 pt-1.5">
      <div className="font-medium first-letter:uppercase">{line}</div>
      <p className={cn('m-0 mt-0.5 text-xs leading-4 [overflow-wrap:anywhere]', tone ? TONE[tone] : 'text-fg-muted')} data-copy-problem={state}>
        {note}
      </p>
    </div>
  );
}

/** One way of working on the artifact, with what it means under it. */
function Way({ mode, name, note }: { mode: ReplicaMode; name: string; note: string }) {
  return (
    <MenuRadioItem value={mode} wrap>
      <span className="block">{name}</span>
      <span className="block text-xs leading-4 text-fg-muted">{note}</span>
    </MenuRadioItem>
  );
}

/** The two ways, the one used now checked: a press on the other switches. */
export function Ways({ mode, site, onPick }: { mode: ReplicaMode; site: string; onPick: (mode: ReplicaMode) => void }) {
  return (
    <MenuRadioGroup label={t('localCopyWay')} value={mode} onValueChange={(next: ReplicaMode) => onPick(next)}>
      <Way mode="local" name={t('localCopyWayLocal')} note={t('localCopyWayLocalNote', { site })} />
      <Way mode="live" name={t('localCopyWayLive')} note={mode === 'live' ? t('localCopyWayLiveNote', { site }) : `${t('localCopyWayLiveNote', { site })} ${t('localCopyWayLiveReturns')}`} />
    </MenuRadioGroup>
  );
}

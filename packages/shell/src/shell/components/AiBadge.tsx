/**
 * The AI mark in the bar: shown for an artifact from its first model call on, never for one that made none, so a
 * glance tells which pages use a model. `AI · <source> · 12 today · 34K tokens` (`AI · 12` on a narrow bar), moving
 * while a call runs. Pressing it opens the AI models panel.
 */

import { Sparkles } from 'lucide-react';
import { Tooltip, cn } from '@openartifactsai/ui';
import { locale, t } from '../../lib/i18n.ts';
import { useShell } from '../store.ts';
import { badgeOf, badgeText } from '../usage.ts';

export function AiBadge() {
  const summary = useShell((state) => state.usage);
  const live = useShell((state) => (state.boot ? state.sampleUsed[state.boot.id] : undefined));
  const models = useShell((state) => state.usageModels);
  const open = useShell((state) => state.usagePanelOpen);
  const badge = badgeOf(summary, live, models);
  if (!badge) return null;
  const text = badgeText(badge, t, locale);
  return (
    <Tooltip label={<span className="block max-w-72">{text.title}</span>}>
      <button
        type="button"
        data-shell-ai-badge=""
        data-running={badge.running ? '' : undefined}
        aria-label={`${text.full}. ${text.title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => useShell.getState().setUsagePanelOpen(true)}
        className={cn(
          'inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface-2 pl-2 pr-2.5 text-xs text-fg-muted outline-none',
          'hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent',
          badge.running && 'border-accent/50',
          open && 'bg-hover text-fg',
        )}
      >
        <span className="relative inline-flex shrink-0">
          <Sparkles className={cn('size-3.5 text-accent', badge.running && 'animate-pulse motion-reduce:animate-none')} />
          {badge.running ? (
            <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-1.5 animate-ping rounded-full bg-accent motion-reduce:animate-none" />
          ) : null}
        </span>
        <span className="font-semibold text-fg">{t('usageMark')}</span>
        <span aria-hidden="true" className="text-fg-subtle">·</span>
        <span className="max-w-[22rem] truncate max-md:hidden">{text.detail}</span>
        <span className="whitespace-nowrap tabular-nums md:hidden">{text.count}</span>
      </button>
    </Tooltip>
  );
}

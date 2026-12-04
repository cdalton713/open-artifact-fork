/**
 * The snapshot view's parts of the bar ({@link ShellBoot.snapshot}, `snapshot.ts`): the brand link, the read-only
 * mark, when the snapshot was updated, the embedding page's main action and its "more" menu. On a narrow bar the
 * brand, the mark and the main action keep only their icons (their names stay for screen readers) and the updated
 * time hides.
 */

import { Ellipsis, ExternalLink, LoaderCircle, Lock, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ArtifactsIcon } from '@open-artifact/library-page';
import { Button, IconButton, Menu, MenuItem, MenuLinkItem, cn } from '@open-artifact/ui';
import { t } from '../../lib/i18n.ts';
import { runSnapshotMain, runText, snapshotOf, updatedRefreshMs, updatedText, updatedTitle, useSnapshot } from '../snapshot.ts';
import { useShell } from '../store.ts';

/** The brand link at the bar's left: the embedding page's image, else the Open Artifact mark, and its label. */
export function SnapshotBrand() {
  const brand = useShell((state) => snapshotOf(state.boot)?.brand);
  const [failed, setFailed] = useState(false);
  if (!brand) return null;
  return (
    <a
      href={brand.href}
      aria-label={brand.label}
      title={brand.label}
      data-shell-snapshot-brand=""
      className="flex min-w-0 max-w-44 shrink-0 items-center gap-1.5 rounded px-1 py-0.5 text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
    >
      {brand.logoUrl && !failed ? (
        <img src={brand.logoUrl} alt="" referrerPolicy="no-referrer" className="h-5 w-auto max-w-24 shrink-0" onError={() => setFailed(true)} />
      ) : (
        <span className="text-accent"><ArtifactsIcon size={18} /></span>
      )}
      <span aria-hidden className="truncate text-[13px] font-medium text-fg-muted max-sm:hidden">{brand.label}</span>
    </a>
  );
}

/** The read-only mark: always on in a snapshot; its icon alone on a narrow bar. */
export function SnapshotReadOnly() {
  return (
    <span
      data-shell-snapshot-readonly=""
      title={t('snapshotReadOnlyTitle')}
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg-muted max-sm:px-1.5"
    >
      <Lock aria-hidden className="size-3" />
      <span className="max-sm:sr-only">{t('readOnly')}</span>
    </span>
  );
}

/** "Updated 27 minutes ago", read again as time passes; the full date and time on hover. Hidden on a narrow bar. */
export function SnapshotUpdated() {
  const updatedAt = useShell((state) => snapshotOf(state.boot)?.updatedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!updatedAt) return;
    const timer = setTimeout(() => setNow(Date.now()), updatedRefreshMs(updatedAt, now));
    return () => clearTimeout(timer);
  }, [updatedAt, now]);
  const text = updatedText(updatedAt, now);
  if (!updatedAt || !text) return null;
  return (
    <time
      dateTime={updatedAt}
      title={updatedTitle(updatedAt)}
      data-shell-snapshot-updated=""
      className="shrink-0 whitespace-nowrap text-xs text-fg-muted max-sm:hidden"
    >
      {text}
    </time>
  );
}

/** The embedding page's main action: idle, busy (with its progress) or failed (a press runs it again). */
export function SnapshotMain() {
  const main = useSnapshot((state) => state.main);
  const run = useSnapshot((state) => state.run);
  if (!main) return null;
  const text = runText(run, main.label);
  const busy = run.phase === 'busy';
  const failed = run.phase === 'failed';
  const icon = busy ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
    : failed ? <TriangleAlert aria-hidden className="size-4 text-danger" />
    : <span aria-hidden className="inline-flex size-4 items-center justify-center [&>svg]:size-4">{main.icon}</span>;
  return (
    <>
      <Button
        size="lg"
        variant={failed ? 'secondary' : 'primary'}
        data-shell-snapshot-main={run.phase}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        title={failed ? `${main.label}: ${text}` : text}
        className={cn('max-w-72 max-sm:w-8 max-sm:px-0', busy && 'cursor-progress')}
        icon={icon}
        onClick={() => void runSnapshotMain()}
      >
        <span className={cn('truncate max-sm:sr-only', failed && 'text-danger')}>{text}</span>
      </Button>
      <span role="status" className="sr-only">{busy || failed ? text : ''}</span>
    </>
  );
}

/** The "more" menu (⋯): the embedding page's links (each in a new tab) and actions. Null without rows. */
export function SnapshotMore() {
  const menu = useSnapshot((state) => state.menu);
  if (menu.length === 0) return null;
  return (
    <Menu align="end" trigger={<IconButton label={t('more')} title={t('more')} icon={<Ellipsis className="size-4" />} size="lg" noTooltip data-shell-snapshot-more="" />}>
      {menu.map((item, index) =>
        'href' in item ? (
          <MenuLinkItem key={index} href={item.href} target="_blank" rel="noopener noreferrer nofollow" icon={item.icon ?? <ExternalLink className="size-3.5" />}>
            {item.label}
          </MenuLinkItem>
        ) : (
          <MenuItem key={index} icon={item.icon} onSelect={() => item.run()}>
            {item.label}
          </MenuItem>
        ),
      )}
    </Menu>
  );
}

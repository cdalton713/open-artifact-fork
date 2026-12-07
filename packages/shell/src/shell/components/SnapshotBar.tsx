/**
 * The snapshot view's parts of the bar ({@link ShellBoot.snapshot}, `snapshot.ts`): the home link (an icon), the title
 * that opens a menu (when the snapshot was updated, then the embedding page's links, actions and separators), the
 * read-only mark, and the embedding page's main action. On a narrow bar the read-only mark and the main action's label
 * are only for screen readers, and the title truncates.
 */

import { ChevronDown, ExternalLink, House, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Menu, MenuItem, MenuLinkItem, MenuSeparator, Tooltip, cn } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { isSeparator, runSnapshotMain, runText, snapshotOf, updatedRefreshMs, updatedText, updatedTitle, useSnapshot } from '../snapshot.ts';
import { useShell } from '../store.ts';

/** The home link at the bar's left: an icon (the embedding page's small image, else a house), named by its label. */
export function SnapshotBrand() {
  const brand = useShell((state) => snapshotOf(state.boot)?.brand);
  const [failed, setFailed] = useState(false);
  if (!brand) return null;
  return (
    <Tooltip label={brand.label}>
      <a
        href={brand.href}
        aria-label={brand.label}
        data-shell-snapshot-brand=""
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        {brand.logoUrl && !failed ? (
          <img src={brand.logoUrl} alt="" referrerPolicy="no-referrer" className="size-5 object-contain" onError={() => setFailed(true)} />
        ) : (
          <House aria-hidden className="size-4" />
        )}
      </a>
    </Tooltip>
  );
}

/**
 * The title, which opens the snapshot view's menu: when the snapshot was updated (a line, not a row), then the
 * embedding page's rows. The title text is the button's whole text.
 */
export function SnapshotTitleMenu({ title }: { title: string }) {
  const updatedAt = useShell((state) => snapshotOf(state.boot)?.updatedAt);
  const menu = useSnapshot((state) => state.menu);
  return (
    <Menu
      align="start"
      trigger={
        <button
          type="button"
          title={title}
          data-shell-title=""
          data-shell-snapshot-menu=""
          className="inline-flex h-8 min-w-0 items-center gap-1 rounded-control px-2 font-medium text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent data-[popup-open]:bg-hover"
        >
          <span className="truncate">{title}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
        </button>
      }
    >
      {updatedAt ? <SnapshotUpdated updatedAt={updatedAt} /> : null}
      {updatedAt && menu.length > 0 ? <MenuSeparator /> : null}
      {menu.map((item, index) =>
        isSeparator(item) ? (
          <MenuSeparator key={index} />
        ) : 'href' in item ? (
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

/** The menu's first line: "Updated 27 minutes ago", read again as time passes; the full date and time on hover. */
function SnapshotUpdated({ updatedAt }: { updatedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), updatedRefreshMs(updatedAt, now));
    return () => clearTimeout(timer);
  }, [updatedAt, now]);
  const text = updatedText(updatedAt, now);
  if (!text) return null;
  return (
    <time
      dateTime={updatedAt}
      title={updatedTitle(updatedAt)}
      data-shell-snapshot-updated=""
      className="block cursor-default select-none whitespace-nowrap px-2 py-1 text-xs text-fg-muted"
    >
      {text}
    </time>
  );
}

/** The read-only mark: always on in a snapshot, as quiet text; only for screen readers on a narrow bar. */
export function SnapshotReadOnly() {
  return (
    <span data-shell-snapshot-readonly="" title={t('snapshotReadOnlyTitle')} className="shrink-0 whitespace-nowrap text-[13px] text-fg-muted max-sm:sr-only">
      {t('readOnly')}
    </span>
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

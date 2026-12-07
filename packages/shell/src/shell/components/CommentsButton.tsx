import { ChevronDown, MessageCircle } from 'lucide-react';
import type { ChromeCommand, ChromeReport } from '@openartifactsai/protocol';
import { Menu, MenuItem, Tooltip, cn } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { useShell } from '../store.ts';
import { actionOf, commentsButtonOf, countText, showsComments } from '../model.ts';

/**
 * The comments button: comment mode on and off, a filled bubble
 * while on ("Done commenting"), an outlined one with a dot while open
 * comments wait ("N open comments"), and a dot with ", new activity" while
 * the page says the viewer has comment news they have not looked at; and a
 * caret whose menu shows the comments list ("Show all comments N") or hides
 * it ("Hide comments"). Where the page's button only shows and hides the
 * list, it is one "Comments" button, filled while the list is open.
 */
export function CommentsButton({ comments, command, readOnly = false, disabled = false }: {
  comments: ChromeReport['comments'];
  command: (command: ChromeCommand) => void;
  readOnly?: boolean;
  disabled?: boolean;
}) {
  const selection = useShell(state => actionOf(state.report, 'comment_selection'));
  if (!comments || !showsComments({ comments })) return null;
  const listOnly = comments.listOnly === true;
  const { pressed, press, menu } = commentsButtonOf(comments, readOnly);
  const on = comments.on;
  const filled = listOnly ? pressed : on;
  const count = Math.max(0, comments.count || 0);
  const waiting = !listOnly && !on && count > 0;
  const unread = comments.unread === true;
  const said = listOnly ? t('comments') : on ? t('doneCommenting') : count === 1 ? t('openComment') : count > 0 ? t('openComments', { count: countText(count) }) : t('comments');
  const tip = unread ? t('newActivity', { label: said }) : said;
  return (
    <span data-comments-button="" className="inline-flex items-center">
      <Tooltip label={tip}>
        <button
          type="button"
          aria-label={t('comments')}
          aria-description={unread ? t('hasUnreadComments') : undefined}
          disabled={disabled}
          aria-pressed={pressed}
          data-comments-list-only={listOnly ? '' : undefined}
          className={cn(
            'inline-flex size-8 shrink-0 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-hover hover:text-fg',
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            filled && 'text-fg',
            listOnly && pressed && 'bg-hover',
          )}
          onClick={() => command(press)}
        >
          <span className="relative inline-flex">
            <MessageCircle className="size-4" fill={filled ? 'currentColor' : 'none'} />
            {waiting || unread ? <span aria-hidden data-comments-dot="" data-comments-unread={unread ? '' : undefined} className="absolute -right-0.5 -top-px size-1.5 rounded-full bg-accent ring-[1.5px] ring-surface" /> : null}
          </span>
        </button>
      </Tooltip>
      {menu && <Menu
        align="end"
        trigger={
          <button
            type="button"
            aria-label={t('commentOptions')}
            disabled={disabled}
            title={t('commentOptions')}
            className="-ml-0.5 inline-flex h-8 w-5 shrink-0 items-center justify-center rounded-control text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover"
          >
            <ChevronDown className="size-3" />
          </button>
        }
      >
        {selection && !readOnly && (
          <MenuItem disabled={selection.disabled} onSelect={() => command({ cmd: 'action', id: selection.id })}>
            {t('actionCommentSelection')}
          </MenuItem>
        )}
        {comments.open ? (
          <MenuItem onSelect={() => command({ cmd: 'comments_list', open: false })}>{t('hideComments')}</MenuItem>
        ) : (
          <MenuItem onSelect={() => command({ cmd: 'comments_list', open: true })}>
            <span className="flex items-center gap-6">
              <span className="flex-1">{t('showAllComments')}</span>
              {count ? <span className="text-xs text-fg-subtle">{countText(count)}</span> : null}
            </span>
          </MenuItem>
        )}
      </Menu>}
    </span>
  );
}

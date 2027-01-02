/** One message of a thread: who wrote it and when, its text (long ones folded), its reactions and what can be done with it. */
import type { CommentMessage, CommentThread } from '@openartifactsai/runtime';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, ChromeSubmenu, Tip } from '@openartifactsai/editor-kit/react';
import { ConfirmDialog, cn } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Check, Ellipsis, RotateCcw } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { assignThread, copyLink, editMessage, remove, removePlace, reply, resolve } from './actions.ts';
import { TargetAction } from './AgentTarget.tsx';
import { assignCandidates, assigneeOf } from './assign.ts';
import { Composer, Initial, useMentionCandidates } from './Composer.tsx';
import { useKeptEdit } from './kept.ts';
import { inlineOnly, parseCommentMarkdown } from './markdown.ts';
import { MarkdownBlocks, MarkdownInline, MentionChip } from './markdown-view.tsx';
import { splitMentions } from './mentions.ts';
import { ReactionButton, ReactionPills } from './Reactions.tsx';
import { canAskAgent, canComment, docComments, myName, setCommentUi, useCommentUi } from './store.ts';
import { canEditMessage, isReactionThread } from './threads.ts';
import { commentDate, commentTime } from './time.ts';
import { WaitingNote } from './WaitingNote.tsx';

/**
 * The text of a message: its Markdown drawn (marks, links, lists, quotes, code) and its @mentions marked; past a few
 * lines it folds behind "Show more". A comment too big or too deep for Markdown shows as plain text. `typed`: a person
 * wrote it, so its spaces and empty lines show too.
 */
export function MessageText({ text, typed, lines = 6 }: { text: string; typed: boolean; lines?: number }): ReactNode {
  const candidates = useMentionCandidates();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const names = candidates.map(candidate => candidate.name);
  const namesKey = names.join('\n');
  const blocks = useMemo(() => parseCommentMarkdown(text, namesKey ? namesKey.split('\n') : [], typed), [text, namesKey, typed]);
  const inline = blocks ? inlineOnly(blocks) : null;
  // Blocks (lists, quotes, code) fold by height; one run of text by lines, with its ellipsis.
  const byHeight = blocks !== null && inline === null;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || open) return;
    setLong(element.scrollHeight > element.clientHeight + 1);
  }, [text, lines, open, blocks]);
  const folded = open ? undefined : byHeight ? { maxHeight: lines * 20, overflow: 'hidden' } : { display: '-webkit-box', WebkitBoxOrient: 'vertical' as const, WebkitLineClamp: lines, overflow: 'hidden' };
  return (
    <div>
      <div ref={box} className={cn('break-words text-[13px] leading-5 text-chrome-fg', typed ? 'whitespace-pre-wrap' : 'whitespace-pre-line')} data-comment-markdown={blocks ? '' : undefined} style={folded}>
        {blocks === null ? (
          splitMentions(text, names).map((piece, index) => (piece.mention ? <MentionChip key={index} text={piece.text} /> : piece.text))
        ) : inline ? (
          <MarkdownInline nodes={inline} />
        ) : (
          <MarkdownBlocks blocks={blocks} />
        )}
      </div>
      {long || open ? (
        <button
          type="button"
          className="mt-0.5 text-[12px] font-medium text-chrome-muted hover:text-chrome-fg"
          onClick={event => {
            event.stopPropagation();
            setOpen(!open);
          }}
        >
          {open ? uiText('Show less') : uiText('Show more')}
        </button>
      ) : null}
    </div>
  );
}

export const JOINED_NOTE = uiText('joined without being asked');

/** "Assign to": the people the thread can be given to, the one who has it checked, and "Unassign" while someone does. */
function AssignMenu({ thread, me }: { thread: CommentThread; me: string }): ReactNode {
  const listed = useMentionCandidates()
    .filter(candidate => candidate.kind === 'person')
    .map(candidate => candidate.name);
  const current = assigneeOf(thread);
  const names = assignCandidates({ me, thread, listed, current });
  return (
    <ChromeSubmenu label={uiText('Assign to')}>
      {names.map(name => (
        <ChromeMenuItem key={name} checked={name === current} onSelect={() => name !== current && void assignThread(thread, name)}>
          {name === me ? uiFormat`${name} (you)` : name}
        </ChromeMenuItem>
      ))}
      {current !== null ? (
        <>
          <ChromeMenuSeparator />
          <ChromeMenuItem onSelect={() => void assignThread(thread, null)}>{uiText('Unassign')}</ChromeMenuItem>
        </>
      ) : null}
    </ChromeSubmenu>
  );
}

export interface MessageProps {
  thread: CommentThread;
  message: CommentMessage;
  /** The thread's first message: it carries the thread's actions. */
  root: boolean;
  /** The card is open: actions stay shown and the text is not folded as tightly. */
  open: boolean;
  /** Which place of the thread was clicked, when it has more than one live (it can be taken off those words). */
  removablePlace: string | null | undefined;
}

export function Message({ thread, message, root, open, removablePlace }: MessageProps): ReactNode {
  const me = myName();
  const editing = useCommentUi(state => state.editing?.thread === thread.id && state.editing.message === message.id);
  const editWaits = useKeptEdit(thread.id, message.id);
  const [draft, setDraft] = useState(message.text);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null);
  const commenting = canComment();
  const resolved = thread.status === 'resolved';
  const editable = canEditMessage(message, me, commenting);
  const deletable = docComments.canRemove(thread);
  const agent = message.author.kind === 'agent';
  const own = message.author.kind === 'person' && message.author.name === me;
  // 'You' is the name a viewer has when they have none: it is said, not repeated.
  const name = !own ? message.author.name : me === 'You' ? uiText('You') : uiFormat`${message.author.name} (you)`;

  const stopEditing = () => setCommentUi({ editing: null });
  const startEditing = () => {
    setDraft(message.text);
    setCommentUi({ editing: { thread: thread.id, message: message.id } });
  };

  return (
    <div className="group/message" data-comment-message={message.id}>
      <div className="flex items-center gap-1.5">
        <Initial name={message.author.name} agent={agent} size="md" />
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="truncate text-[13px] font-medium text-chrome-fg">{name}</span>
          {root && typeof thread.n === 'number' ? (
            <span className="shrink-0 text-[12px] font-medium tabular-nums text-chrome-muted" data-thread-number={thread.n}>
              #{thread.n}
            </span>
          ) : null}
          {agent && message.joined ? (
            <Tip label={uiText('No one @mentioned it: it answered a reply in a thread it was part of')} side="top">
              <span className="shrink-0 text-[12px] text-chrome-muted">{JOINED_NOTE}</span>
            </Tip>
          ) : null}
          <Tip label={commentDate(message.editedAt ?? message.at)} side="top">
            <span className="shrink-0 text-[12px] text-chrome-muted">
              {commentTime(message.at)}
              {message.editedAt ? uiText(' (edited)') : ''}
            </span>
          </Tip>
        </div>
        <div className={cn('flex shrink-0 items-center gap-0.5', !open && 'opacity-0 group-hover/message:opacity-100 focus-within:opacity-100')}>
          {root && open && commenting && !resolved && !isReactionThread(thread) && canAskAgent() ? <TargetAction thread={thread.id} /> : null}
          {commenting && !editing ? <ReactionButton thread={thread.id} message={message.id} /> : null}
          <ChromeMenu
            align="end"
            tip={{ label: uiText('More options'), side: 'top' }}
            trigger={
              <ChromeButton square aria-label={uiText('More options')} className="size-6 text-chrome-muted" onClick={event => event.stopPropagation()}>
                <Ellipsis className="size-3.5" />
              </ChromeButton>
            }
          >
            <ChromeMenuItem onSelect={() => void copyLink(thread)}>{uiText('Copy link')}</ChromeMenuItem>
            {editable ? <ChromeMenuItem onSelect={startEditing}>{uiText('Edit')}</ChromeMenuItem> : null}
            {root && removablePlace !== undefined && commenting && !resolved ? (
              <ChromeMenuItem onSelect={() => void removePlace(thread, removablePlace)}>{uiText('Remove from these words')}</ChromeMenuItem>
            ) : null}
            {root && resolved && commenting ? <ChromeMenuItem onSelect={() => void resolve(thread.id, false)}>{uiText('Reopen')}</ChromeMenuItem> : null}
            {root && commenting && !resolved && me && !isReactionThread(thread) ? <AssignMenu thread={thread} me={me} /> : null}
            {deletable ? (
              <>
                <ChromeMenuSeparator />
                <ChromeMenuItem danger onSelect={() => setConfirm('delete')}>
                  {root && thread.messages.length > 1 ? uiText('Delete thread') : uiText('Delete comment')}
                </ChromeMenuItem>
              </>
            ) : null}
          </ChromeMenu>
          {root && commenting ? (
            resolved ? (
              <Tip label={uiText('Reopen')} side="top">
                <ChromeButton
                  square
                  aria-label={uiText('Reopen')}
                  className="size-6 text-chrome-accent"
                  onClick={event => {
                    event.stopPropagation();
                    void resolve(thread.id, false);
                  }}
                >
                  <RotateCcw className="size-3.5" />
                </ChromeButton>
              </Tip>
            ) : (
              <ResolveButton thread={thread} />
            )
          ) : null}
        </div>
      </div>
      <div className="mt-1 pl-[30px]" onClick={editing ? event => event.stopPropagation() : undefined}>
        {editing ? (
          <Composer
            label={uiText('Edit comment')}
            placeholder={uiText('Edit comment')}
            submitLabel={uiText('Save')}
            value={draft}
            onChange={setDraft}
            busy={busy}
            autoFocus
            onSubmit={text => {
              setBusy(true);
              void editMessage(thread.id, message.id, text).finally(() => setBusy(false));
            }}
            onCancel={() => (draft.trim() !== message.text.trim() ? setConfirm('discard') : stopEditing())}
          />
        ) : (
          <>
            <MessageText text={message.text} typed={!agent} lines={open ? 12 : 4} />
            {editWaits ? <WaitingNote /> : null}
          </>
        )}
        <ReactionPills thread={thread.id} message={message} />
      </div>
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={next => !next && setConfirm(null)}
        title={root && thread.messages.length > 1 ? uiText('Delete this thread?') : uiText('Delete this comment?')}
        description={root && thread.messages.length > 1 ? uiText('The comment and its replies will be deleted for everyone.') : uiText('It will be deleted for everyone.')}
        confirmLabel={uiText('Delete')}
        danger
        onConfirm={() => void remove(thread.id, root ? undefined : message.id)}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        onOpenChange={next => !next && setConfirm(null)}
        title={uiText('Discard changes?')}
        description={uiText('What you have typed in this comment will be lost.')}
        confirmLabel={uiText('Discard')}
        danger
        onConfirm={stopEditing}
      />
    </div>
  );
}

/**
 * Resolve on a thread's first message. With a reply typed and not sent it asks first: the reply can go too (and the
 * thread stays open when the reply goes to the agent, which will answer), or the thread is resolved and the reply kept.
 */
function ResolveButton({ thread }: { thread: CommentThread }): ReactNode {
  const pending = docComments.store(state => state.replies[thread.id]);
  const [open, setOpen] = useState(false);
  const button = (
    <ChromeButton
      square
      aria-label={uiText('Resolve')}
      className="size-6 text-chrome-muted hover:text-chrome-accent"
      onClick={event => {
        event.stopPropagation();
        if (!pending?.text.trim()) void resolve(thread.id, true);
      }}
    >
      <Check className="size-4" />
    </ChromeButton>
  );
  if (!pending?.text.trim()) {
    return (
      <Tip label={uiText('Resolve')} side="top">
        {button}
      </Tip>
    );
  }
  const { text, send } = pending;
  return (
    <ChromeMenu open={open} onOpenChange={setOpen} trigger={button} side="top" align="end" tip={{ label: uiText('Resolve') }}>
      {send ? (
        <ChromeMenuItem onSelect={() => void reply(thread.id, text, true)}>{uiText('Send and keep open')}</ChromeMenuItem>
      ) : (
        <ChromeMenuItem onSelect={() => void reply(thread.id, text, false).then(sent => (sent ? resolve(thread.id, true) : undefined))}>{uiText('Send and resolve')}</ChromeMenuItem>
      )}
      <ChromeMenuItem onSelect={() => void resolve(thread.id, true)}>{uiText('Resolve without sending')}</ChromeMenuItem>
    </ChromeMenu>
  );
}

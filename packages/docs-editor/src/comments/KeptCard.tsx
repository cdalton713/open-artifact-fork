/** Comments and replies that wait for the connection: what they say, that they will post, and a button that drops them. */
import { ChromeButton, Tip } from '@openartifactsai/editor-kit/react';
import { cn } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { parseAnchor, shownLabel } from './anchor.ts';
import { Initial } from './Composer.tsx';
import { dropKept } from './kept.ts';
import { MessageText } from './Message.tsx';
import { type KeptComment, type KeptReply, outboxText } from './outbox.ts';
import { myName, useCommentUi } from './store.ts';
import { WaitingNote } from './WaitingNote.tsx';

/** How much of the words a card's name reads out. */
const NAMED_WORDS = 80;

function KeptMessage({ entry }: { entry: KeptComment | KeptReply }): ReactNode {
  const me = myName();
  const text = outboxText(entry);
  return (
    <div data-kept-comment={entry.id}>
      <div className="flex items-center gap-1.5">
        <Initial name={me ?? 'You'} agent={false} size="md" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-chrome-fg">{!me || me === 'You' ? uiText('You') : uiFormat`${me} (you)`}</span>
        <Tip label={uiText('Discard')} side="top">
          <ChromeButton
            square
            aria-label={uiText('Discard')}
            className="size-6"
            onMouseDown={event => event.preventDefault()}
            onClick={event => {
              event.stopPropagation();
              void dropKept(entry.id);
            }}
          >
            <X className="size-3.5" />
          </ChromeButton>
        </Tip>
      </div>
      <div className="mt-1 pl-[30px]">
        <MessageText text={text} typed />
        <WaitingNote />
      </div>
    </div>
  );
}

/** A new comment that waits. `flat`: a row of the comments list, which also shows what the comment is on. */
export function KeptCard({ entry, flat = false }: { entry: KeptComment; flat?: boolean }): ReactNode {
  const { label, anchor } = entry.input;
  return (
    <div
      role="article"
      aria-label={uiFormat`Your unsent comment: ${entry.input.text.trim().slice(0, NAMED_WORDS)}`}
      className={cn('p-3 text-chrome-fg', flat ? 'px-4' : 'pointer-events-auto rounded-[12px] bg-chrome shadow-chrome-popup ring-1 ring-chrome-line')}
    >
      {flat && label ? <div className="mb-2 line-clamp-2 border-l-2 border-chrome-line pl-2 text-[12px] text-chrome-muted">{shownLabel(parseAnchor(anchor), label)}</div> : null}
      <KeptMessage entry={entry} />
    </div>
  );
}

/** A thread's replies that wait, after those it has. */
export function KeptReplies({ thread }: { thread: string }): ReactNode {
  const kept = useCommentUi(state => state.kept);
  const replies = kept.filter((entry): entry is KeptReply => entry.kind === 'reply' && entry.threadId === thread);
  if (!replies.length) return null;
  return (
    <div className="mt-3 flex flex-col gap-3">
      {replies.map(entry => (
        <KeptMessage key={entry.id} entry={entry} />
      ))}
    </div>
  );
}

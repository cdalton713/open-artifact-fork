/** The card of a thread being written: the words it will hang on (what the cells are, on several), and its text box. */
import { annotateWord, announce } from '@openartifactsai/editor-kit';
import { ChromeButton, useAgentTarget } from '@openartifactsai/editor-kit/react';
import { ConfirmDialog } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { PenLine } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useState } from 'react';
import { type ReplyOutcome, replyTooLate, replyTooLateSaid } from '../suggest/reply.ts';
import { useReplyOutcome } from '../suggest/talks.ts';
import { assignableIn, cancelComposer, createThread, mentionsAgent } from './actions.ts';
import { shownLabel } from './anchor.ts';
import { Composer, EDITORS_ONLY_SEND_BOX, type SendBoxSpec, useAssignBox } from './Composer.tsx';
import { annotate, keepMarking, marksWaiting, postWithMarks } from './marks.ts';
import { agentName, agentNeedsEditAccess, canAskAgent, rememberSend, rememberedSend, setCommentUi, useCommentUi } from './store.ts';

/** Long enough for "Suggestion accepted" to be read, and for the server to say how it went. */
const SAID_AFTER = 1200;

/** "Add marks" (with marks, "Marks · 3") at the right of the card's header: it hides the composer and takes up the pen. */
function MarkButton(): ReactNode {
  annotate.store(state => state.history);
  if (!annotate.ready()) return null;
  const count = annotate.marks().length;
  return (
    <ChromeButton className="h-6 shrink-0 gap-1.5 px-2 text-[12px]" data-comment-mark="" data-marks={count} onMouseDown={event => event.preventDefault()} onClick={keepMarking}>
      <PenLine aria-hidden="true" className="size-3" />
      {count === 0 ? annotateWord('addMarks') : annotateWord('markCount', count)}
    </ChromeButton>
  );
}

/** While the picture of the marks is taken, a line saying so; when it could not be, "Try again" and "Post without picture". */
function PictureLine(): ReactNode {
  const picture = annotate.store(state => state.picture);
  if (!annotate.ready() || (picture.status !== 'busy' && picture.status !== 'failed')) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-comment-marks-line="">
      {picture.status === 'busy' ? (
        <div className="text-[12px] text-chrome-muted" role="status">
          {annotateWord('capturing')}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5" role="alert" data-comment-picture-failed={picture.error}>
          <span className="text-[12px] text-red-600 dark:text-red-400">{annotateWord('captureFailed')}</span>
          <div className="flex justify-end gap-1">
            <ChromeButton className="h-6 px-2 text-[12px]" onMouseDown={event => event.preventDefault()} onClick={() => void annotate.retry()}>
              {annotateWord('tryAgain')}
            </ChromeButton>
            <ChromeButton className="h-6 bg-chrome-accent px-2 text-[12px] text-white hover:bg-chrome-accent hover:brightness-110" onMouseDown={event => event.preventDefault()} onClick={() => void annotate.postWithoutPicture()}>
              {annotateWord('postWithout')}
            </ChromeButton>
          </div>
        </div>
      )}
    </div>
  );
}

/** Reads out, once per box, that the suggestion being answered is no longer open: after the decision's own line. */
function useSaidOnce(ended: ReplyOutcome | null, opened: number): void {
  const [said, setSaid] = useState<number | null>(null);
  useEffect(() => {
    if (!ended || said === opened) return;
    const timer = setTimeout(() => {
      setSaid(opened);
      announce(replyTooLateSaid(ended));
    }, SAID_AFTER);
    return () => clearTimeout(timer);
  }, [ended, said, opened]);
}

/** `flat`: a row of the comments list rather than a card beside the text. */
export function NewThreadCard({ cardRef, flat = false }: { cardRef?: Ref<HTMLDivElement>; flat?: boolean }): ReactNode {
  const composer = useCommentUi(state => state.composer);
  useCommentUi(state => state.agent);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  // Whom the person chose for it: that agent's name is the one the words can mention.
  useAgentTarget('new');
  const name = agentName('new');
  const assignBox = useAssignBox(!composer || (canAskAgent() && (mentionsAgent(composer.text, name) || (composer.send ?? rememberedSend()))) ? null : assignableIn(composer.text, name));
  const opened = useCommentUi(state => state.composerOpened);
  // The marks waiting change what the composer may send.
  annotate.store(state => state.history);
  const picturing = annotate.store(state => state.picture.status === 'busy');
  const ended = useReplyOutcome(composer);
  useSaidOnce(ended, opened);
  if (!composer) return null;
  const marked = marksWaiting();
  const setText = (text: string) => {
    const current = useCommentUi.getState().composer;
    if (current) setCommentUi({ composer: { ...current, text } });
  };
  const locked = mentionsAgent(composer.text, name);
  const sendBox: SendBoxSpec | undefined = canAskAgent()
    ? {
        checked: locked || (composer.send ?? rememberedSend()),
        locked,
        tag: true,
        draft: 'new',
        onChange: send => {
          const current = useCommentUi.getState().composer;
          if (current) setCommentUi({ composer: { ...current, send } });
          rememberSend(send);
        },
      }
    : agentNeedsEditAccess()
      ? EDITORS_ONLY_SEND_BOX
      : undefined;
  return (
    <div
      ref={cardRef}
      className={flat ? 'bg-chrome-hover p-3 text-chrome-fg' : 'pointer-events-auto rounded-[12px] bg-chrome p-3 text-chrome-fg shadow-chrome-popup ring-1 ring-chrome-accent/50'}
      data-comment-card="new"
    >
      {composer.clamped ? <div className="mb-2 text-[12px] text-chrome-muted">{uiText('Long selection — your comment will attach to the beginning of it.')}</div> : null}
      {composer.anchor.kind === 'cells' || annotate.ready() ? (
        <div className="mb-2 flex min-w-0 items-center justify-between gap-2" data-comment-header="">
          {composer.anchor.kind === 'cells' ? <div className="min-w-0 truncate border-l-2 border-[rgb(255_196_0/0.8)] pl-2 text-[12px] text-chrome-muted">{shownLabel(composer.anchor, composer.label)}</div> : <span />}
          <MarkButton />
        </div>
      ) : null}
      <Composer
        key={opened}
        autoFocus
        takesHeldKeys
        label={uiText('Add a comment')}
        placeholder={canAskAgent() ? uiText('Comment, or @ to mention someone or the agent') : uiText('Comment, or @ to mention someone')}
        submitLabel={uiText('Comment')}
        value={composer.text}
        onChange={setText}
        busy={busy || picturing}
        sendBox={sendBox}
        assignBox={assignBox?.spec}
        allowEmpty={marked}
        blocked={ended ? replyTooLate(ended) : undefined}
        extra={<PictureLine />}
        onSubmit={text => {
          const current = useCommentUi.getState().composer;
          const send = sendBox?.checked ?? false;
          const assign = assignBox?.spec.checked ? assignBox.spec.who : null;
          setBusy(true);
          const posted = current && marksWaiting() ? postWithMarks(current, text, send, assign) : createThread(text, current, send, assign);
          void posted.finally(() => setBusy(false));
        }}
        onCancel={() => (composer.text.trim() ? setDiscard(true) : cancelComposer())}
      />
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title={uiText('Discard comment?')}
        description={uiText('Your unsent comment will be lost.')}
        confirmLabel={uiText('Discard')}
        danger
        onConfirm={cancelComposer}
      />
    </div>
  );
}

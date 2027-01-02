/**
 * Choosing who gets a comment, on the doc's cards: the agent's name beside the box is the button that opens the Shell's
 * menu, a line under it says what sending does beyond that, the card's header has the same menu, and a comment no
 * session has taken yet says what it waits for (`agent-target.ts` of the editor kit).
 */
import { chooseAgentTarget, openAgentAgain, openFreshAgent, renameMention } from '@openartifactsai/editor-kit';
import { type AgentTargetControl, ChromeButton, Tip, useAgentTarget } from '@openartifactsai/editor-kit/react';
import { cn } from '@openartifactsai/ui';
import { ChevronDown, MessagesSquare } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { agentName, docComments } from './store.ts';

const NAME =
  'inline-flex h-5 min-w-0 max-w-[126px] items-center gap-0.5 rounded-[5px] px-1 text-[12px] outline-none hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-chrome-focus disabled:opacity-60 aria-expanded:bg-chrome-hover';
const LINK = 'rounded-[4px] text-chrome-accent outline-none hover:underline focus-visible:outline-2 focus-visible:outline-chrome-focus';
/** The box under the words keeps them focused until the menu has the focus. */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/** The agent's name as the button of the menu, in place of the name in "Send to {name}". */
export function TargetName({ control, name, disabled, onChoose }: { control: AgentTargetControl; name: string; disabled: boolean; onChoose(button: Element): void }): ReactNode {
  const { offer, target, open } = control;
  if (!offer) return null;
  const label = target?.label ?? name;
  return (
    <Tip label={target ? `${label}. ${offer.choose}` : offer.choose} side="bottom">
      <button
        type="button"
        data-agent-target=""
        data-chosen={target ? target.kind : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}. ${offer.choose}`}
        disabled={disabled}
        className={cn(NAME, target ? 'text-chrome-accent' : 'text-chrome-fg')}
        onMouseDown={keepFocus}
        onClick={event => onChoose(event.currentTarget)}
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
      </button>
    </Tip>
  );
}

/** Under the box: what sending to the choice does, its model where one can be picked, and why the last send failed. */
export function TargetNote({ control, onModel }: { control: AgentTargetControl; onModel(button: Element): void }): ReactNode {
  const { target, failed, open } = control;
  if (!target && !failed) return null;
  return (
    <div data-agent-target-note="" className="mt-2 flex flex-col gap-1 border-t border-chrome-line pt-2 text-[12px] leading-[18px] text-chrome-muted">
      {failed ? (
        <span role="alert" className="text-red-600 dark:text-red-400">
          {failed}
        </span>
      ) : null}
      {target ? (
        <div className="flex min-w-0 items-start gap-1.5">
          <span role="status" className="min-w-0 flex-1">
            {target.note}
          </span>
          {target.model ? (
            <button
              type="button"
              data-agent-target-model=""
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={`${target.model.text}. ${target.model.choose}`}
              disabled={target.model.loading}
              className={cn(NAME, 'shrink-0 text-chrome-fg')}
              onMouseDown={keepFocus}
              onClick={event => onModel(event.currentTarget)}
            >
              <span className="truncate">{target.model.text}</span>
              <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Hands a thread on from its header or its status line: its reply box is ready to send, with or without words. */
function passOn(thread: string, button: Element): void {
  const card = button.closest('[data-comment-card]');
  const from = agentName(`reply:${thread}`);
  void chooseAgentTarget(`reply:${thread}`, button).then(result => {
    if (result.is === 'dismissed') return;
    const { replies, setReply } = docComments.store.getState();
    const text = renameMention(replies[thread]?.text ?? '', from, result.is === 'picked' ? result.target.agentName : agentName());
    setReply(thread, { text, send: result.is === 'picked' || (replies[thread]?.send ?? false) });
    // Drawn with the choice first.
    requestAnimationFrame(() => card?.querySelector<HTMLTextAreaElement>('[data-reply-box] textarea')?.focus({ preventScroll: true }));
  });
}

/** In a card's header: hands the thread to another session. It says which one has the artifact now. */
export function TargetAction({ thread }: { thread: string }): ReactNode {
  const { offer, open } = useAgentTarget(`reply:${thread}`);
  if (!offer) return null;
  const label = offer.now ?? offer.choose;
  return (
    <Tip label={label} side="top">
      <ChromeButton
        square
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-agent-target-action=""
        className="size-6 text-chrome-muted"
        onClick={event => {
          event.stopPropagation();
          passOn(thread, event.currentTarget);
        }}
      >
        <MessagesSquare aria-hidden="true" className="size-3.5" />
      </ChromeButton>
    </Tip>
  );
}

/** Under a comment that no session takes up by itself: what it waits for, and how to go on. */
export function TargetWaiting({ thread }: { thread: string }): ReactNode {
  const { waiting } = useAgentTarget(`reply:${thread}`);
  const [failed, setFailed] = useState<string | null>(null);
  if (!waiting) return null;
  return (
    <div data-agent-target-waiting="" onClick={event => event.stopPropagation()}>
      <span className="block break-words">{waiting.text}</span>
      <span className="flex flex-wrap gap-x-3">
        {waiting.again ? (
          <button type="button" data-agent-go-on="session" className={LINK} onClick={() => void openAgentAgain().then(setFailed)}>
            {waiting.again}
          </button>
        ) : null}
        {waiting.fresh ? (
          <button type="button" data-agent-go-on="fresh" className={LINK} onClick={() => void openFreshAgent().then(setFailed)}>
            {waiting.fresh}
          </button>
        ) : null}
        {waiting.other ? (
          <button type="button" data-agent-go-on="other" className={LINK} aria-haspopup="menu" onClick={event => passOn(thread, event.currentTarget)}>
            {waiting.other}
          </button>
        ) : null}
      </span>
      {failed ? (
        <span role="alert" className="block text-red-600 dark:text-red-400">
          {failed}
        </span>
      ) : null}
    </div>
  );
}

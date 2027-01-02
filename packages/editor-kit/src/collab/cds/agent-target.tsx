/**
 * Choosing who gets a comment, as the comment cards draw it: the agent's name under the box is the button that opens
 * the Shell's menu, a line under it says what sending does beyond that, the card's header has the same menu, and a
 * comment no session has taken yet says what it waits for (`agent-target.ts`).
 */
import { MessagesSquare } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { openAgentAgain, openFreshAgent } from '../agent-target.ts';
import { useAgentTarget, type AgentTargetControl } from '../use-agent-target.tsx';
import { Button, cn, Icon, Tooltip } from './cds.tsx';

const NAME =
  'cds-reset inline-flex h-5 min-w-0 items-center gap-0.5 rounded border-0 bg-transparent px-1 text-start font-sans text-body font-normal outline-none hover:bg-fill-ghost-hover focus-visible:shadow-focus disabled:opacity-disabled aria-expanded:bg-fill-ghost-hover';
const LINK = 'cds-reset inline border-0 bg-transparent p-0 font-sans text-caption font-normal text-accent outline-none hover:underline focus-visible:shadow-focus rounded';

/** The agent's name as the button of the menu, in place of the name in "Send to {name}". */
export function TargetName({ control, name, disabled = false, onChoose }: { control: AgentTargetControl; name: string; disabled?: boolean; onChoose(button: Element): void }): ReactNode {
  const { offer, target, open } = control;
  if (!offer) return null;
  const label = target?.label ?? name;
  return (
    <Tooltip content={target ? `${label}. ${offer.choose}` : offer.choose} disabled={open} side="bottom">
      <button
        type="button"
        data-agent-target=""
        data-chosen={target ? target.kind : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}. ${offer.choose}`}
        disabled={disabled}
        className={cn(NAME, target ? 'text-accent' : 'text-primary')}
        style={{ maxWidth: 'calc(8.5rem * var(--cds-rem-scale,1))' }}
        // The text box keeps the focus until the menu has it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => onChoose(event.currentTarget)}
      >
        <span className="min-w-0 truncate">{label}</span>
        <Icon name="CaretDown" size="xs" className="shrink-0" />
      </button>
    </Tooltip>
  );
}

/** Under the box: what sending to the choice does, its model where one can be picked, and why the last send failed. */
export function TargetNote({ control, onModel }: { control: AgentTargetControl; onModel(button: Element): void }): ReactNode {
  const { target, failed, open } = control;
  if (!target && !failed) return null;
  return (
    <div data-agent-target-note="" className="mt-sm flex flex-col gap-xs border-t pt-sm text-caption text-secondary">
      {failed ? (
        <span role="alert" className="text-danger">
          {failed}
        </span>
      ) : null}
      {target ? (
        <div className="flex min-w-0 items-start gap-sm">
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
              className={cn(NAME, 'shrink-0 text-caption text-primary')}
              style={{ maxWidth: 'calc(8.5rem * var(--cds-rem-scale,1))' }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => onModel(event.currentTarget)}
            >
              <span className="min-w-0 truncate">{target.model.text}</span>
              <Icon name="CaretDown" size="xs" className="shrink-0" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** In a card's header: hands the thread to another session. It says which one has the artifact now. */
export function TargetAction({ draft, className, onChoose }: { draft: string; className?: string; onChoose(button: Element): void }): ReactNode {
  const { offer, open } = useAgentTarget(draft);
  if (!offer) return null;
  const label = offer.now ?? offer.choose;
  return (
    <Tooltip content={label} disabled={open} side="top">
      <Button
        variant="ghost"
        tooltip={false}
        data-agent-target-action=""
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn('px-1', className)}
        onClick={(event) => onChoose(event.currentTarget)}
      >
        <span aria-hidden className="inline-flex items-center gap-0.5">
          <MessagesSquare aria-hidden focusable={false} strokeWidth={1.75} style={{ width: 'calc(1rem * var(--cds-rem-scale,1))', height: 'calc(1rem * var(--cds-rem-scale,1))' }} />
          <Icon name="CaretDown" size="xs" />
        </span>
      </Button>
    </Tooltip>
  );
}

/** Under a comment that no session takes up by itself: what it waits for, and how to go on. */
export function TargetWaiting({ draft, onChoose }: { draft: string; onChoose(button: Element): void }): ReactNode {
  const { waiting } = useAgentTarget(draft);
  const [failed, setFailed] = useState<string | null>(null);
  if (!waiting) return null;
  return (
    <span data-agent-target-waiting="" className="flex flex-col items-start gap-0.5">
      <span>{waiting.text}</span>
      <span className="flex flex-wrap gap-x-sm">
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
          <button type="button" data-agent-go-on="other" className={LINK} aria-haspopup="menu" onClick={(event) => onChoose(event.currentTarget)}>
            {waiting.other}
          </button>
        ) : null}
      </span>
      {failed ? (
        <span role="alert" className="text-danger">
          {failed}
        </span>
      ) : null}
    </span>
  );
}

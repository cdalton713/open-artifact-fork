/**
 * A comment's text box: grows with its text, Enter sends, Shift-Enter or Alt-Enter breaks the line, Escape cancels, `@`
 * offers people and the agent. With a `sendBox`, a "Send to agent" checkbox sits under it; on a new comment, a checked
 * box shows an `@agent` tag in front of the text, which Backspace at the start takes off (and unchecks the box). An
 * `assignBox` takes that checkbox's place while it shows.
 */
import { aroundName, ChromeButton, type SendTarget, Tip, useSendTarget } from '@openartifactsai/editor-kit/react';
import { authorColors, COMMENT_TEXT_MAX, MOD } from '@openartifactsai/editor-kit';
import { cn, isComposingKey } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { ArrowUp, Bot } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { focusBoxField } from '../editor/held-keys.ts';
import { dateLocale } from '../i18n/dates.ts';
import { TargetName, TargetNote } from './AgentTarget.tsx';
import { type MentionCandidate, insertMention, matchCandidates, mentionQuery } from './mentions.ts';
import { agentName, canAskAgent, mentionCandidates, myName, useCommentUi, useThreads } from './store.ts';

/** Who the viewer can @mention now; `name`: the agent, where the comment goes to another than the artifact's. */
export function useMentionCandidates(name?: string): MentionCandidate[] {
  const threads = useThreads(state => state.threads);
  const peers = useCommentUi(state => state.peers);
  const agent = useCommentUi(state => state.agent);
  return useMemo(() => mentionCandidates(threads, peers, myName(), canAskAgent() ? { name: name ?? agentName() } : null), [threads, peers, agent, name]);
}

/** The "Send to agent" checkbox under a composer. */
export interface SendBoxSpec {
  checked: boolean;
  onChange(checked: boolean): void;
  /** The text @mentions the agent: checked, and it stays so until the mention is gone. */
  locked?: boolean;
  /** A checked box shows the `@agent` tag in front of the text (a new comment). */
  tag?: boolean;
  /** The viewer cannot send comments to the agent: unchecked and disabled, and says why. */
  editorsOnly?: boolean;
  /** Which draft it is, where the person can choose who gets it (`agent-target.ts` of the editor kit). */
  draft?: string;
}

/** The send box of a viewer who may comment but not send to the agent. */
export const EDITORS_ONLY_SEND_BOX: SendBoxSpec = { checked: false, onChange: () => {}, editorsOnly: true };

/** "Assign to {who}": the text @mentions one person, and does not go to the agent. */
export interface AssignBoxSpec {
  who: string;
  checked: boolean;
  onChange(checked: boolean): void;
}

export interface ComposerProps {
  value: string;
  onChange(text: string): void;
  onSubmit(text: string): void;
  onCancel(): void;
  label: string;
  placeholder: string;
  submitLabel: string;
  busy?: boolean;
  autoFocus?: boolean;
  /** The box the comment keys open: with the focus it takes what was typed before it was up. */
  takesHeldKeys?: boolean;
  /** Buttons only while it has focus or text (a reply box under a thread). */
  compact?: boolean;
  /** Omitted when no agent can take comments: no checkbox. */
  sendBox?: SendBoxSpec;
  /** "Assign to {who}", in place of "Send to agent" (which is unchecked while it shows). */
  assignBox?: AssignBoxSpec;
  /** It may be sent without words (marks go with it). */
  allowEmpty?: boolean;
  /** Without words it can still hand its thread to a session chosen for it (a reply on an open thread). */
  allowPassOn?: boolean;
  /** Why it can't be sent any more, shown under the field; the words can still be read, changed and copied. */
  blocked?: string;
  /** Shown under the field, over the buttons: the marks that go with the comment. */
  extra?: ReactNode;
}

const MAX_HEIGHT = 240;
/** From here on the composer counts what is left. */
const COUNT_FROM = COMMENT_TEXT_MAX - 500;

export function Composer({ value, onChange, onSubmit, onCancel, label, placeholder, submitLabel, busy = false, autoFocus = false, takesHeldKeys = false, compact = false, sendBox, assignBox, allowEmpty = false, allowPassOn = false, blocked, extra }: ComposerProps): ReactNode {
  const field = useRef<HTMLTextAreaElement>(null);
  const blockedId = useId();
  const tagRef = useRef<HTMLSpanElement>(null);
  const tagged = !!sendBox?.tag && sendBox.checked && !sendBox.locked && !sendBox.editorsOnly;
  const [tagWidth, setTagWidth] = useState(0);
  const target = useSendTarget(sendBox?.draft, agentName(), { value, onChange, onPick: () => sendBox?.onChange(true), field });
  const chosen = target.control.target !== null;
  const candidates = useMentionCandidates(target.name);
  const [caret, setCaret] = useState(value.length);
  const [focused, setFocused] = useState(autoFocus);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  const query = focused ? mentionQuery(value, caret) : null;
  const matches = query && query.start !== dismissed ? matchCandidates(candidates, query.query) : [];
  const listOpen = matches.length > 0;

  // A card is hidden until it has its place.
  useEffect(() => {
    if (!autoFocus) return undefined;
    return focusBoxField(
      takesHeldKeys ? 'comment' : null,
      () => field.current,
      element => element.setSelectionRange(element.value.length, element.value.length),
    );
  }, [autoFocus, takesHeldKeys]);

  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  useEffect(() => setPicked(0), [query?.query, query?.start]);

  // The text starts after the @agent tag.
  useLayoutEffect(() => {
    const tag = tagRef.current;
    if (!tag) return setTagWidth(0);
    const measure = () => setTagWidth(tag.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tag);
    return () => observer.disconnect();
  }, [tagged]);

  const pick = (candidate: MentionCandidate) => {
    if (!query) return;
    const next = insertMention(value, query.start, caret, candidate.name);
    onChange(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const over = value.length > COMMENT_TEXT_MAX;
  // A thread goes to a session just chosen as it is: the reply may have no words.
  const empty = !value.trim() && !allowEmpty && !(allowPassOn && chosen && sendBox?.checked);
  const submit = () => {
    if (busy || empty || over || blocked) return;
    onSubmit(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (isComposingKey(event.nativeEvent)) return;
    if (listOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPicked(index => (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if ((event.key === 'Enter' && !event.metaKey && !event.ctrlKey) || event.key === 'Tab') {
        event.preventDefault();
        pick(matches[picked] ?? matches[0]!);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(query!.start);
        return;
      }
    }
    if (event.key === 'Backspace' && !event.repeat && tagged && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) {
      event.preventDefault();
      sendBox.onChange(false);
      return;
    }
    if (event.key === 'Enter' && event.altKey) {
      event.preventDefault();
      const box = event.currentTarget;
      const caret = box.selectionStart + 1;
      onChange(value.slice(0, box.selectionStart) + '\n' + value.slice(box.selectionEnd));
      requestAnimationFrame(() => box.setSelectionRange(caret, caret));
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // A key still down from before (the Enter that opened the field) is not an answer.
      if (!event.repeat) submit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    }
  };

  // The menu of who gets it is over the page and has the focus; a choice made stays in sight.
  const showButtons = !compact || focused || value.length > 0 || target.control.open || chosen;
  return (
    <div className="relative" data-comment-composer="">
      <textarea
        ref={field}
        aria-label={label}
        placeholder={tagged ? undefined : placeholder}
        value={value}
        rows={1}
        disabled={busy}
        aria-describedby={blocked ? blockedId : undefined}
        onChange={event => {
          onChange(event.target.value);
          setCaret(event.target.selectionStart);
          setDismissed(null);
        }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="block w-full resize-none rounded-[8px] bg-chrome-field px-2.5 py-1.5 text-[13px] leading-5 text-chrome-fg shadow-[inset_0_0_0_1px_var(--color-chrome-ring)] outline-none placeholder:text-chrome-muted focus:shadow-[inset_0_0_0_1px_var(--color-chrome-accent)]"
        style={{ maxHeight: MAX_HEIGHT, ...(tagged ? { textIndent: tagWidth + 4 } : {}) }}
      />
      {tagged ? (
        <span ref={tagRef} aria-hidden data-send-tag="" className="pointer-events-none absolute top-1.5 left-2.5 rounded-[4px] bg-chrome-accent/12 px-1 text-[13px] leading-5 font-medium text-chrome-accent">
          @{target.name}
        </span>
      ) : null}
      {listOpen ? (
        <ul role="listbox" aria-label={uiText('People to mention')} className="absolute top-full left-0 z-20 mt-1 w-full rounded-[10px] bg-chrome p-1 shadow-chrome-popup">
          {matches.map((candidate, index) => (
            <li
              key={candidate.key}
              role="option"
              aria-selected={index === picked}
              onMouseDown={event => {
                event.preventDefault();
                pick(candidate);
              }}
              onMouseEnter={() => setPicked(index)}
              className={cn('flex h-7 cursor-default items-center gap-2 rounded-[6px] px-2 text-[13px]', index === picked && 'bg-chrome-hover')}
            >
              <Initial name={candidate.name} agent={candidate.kind === 'agent'} />
              <span className="truncate">{candidate.name}</span>
              {candidate.kind === 'agent' ? <span className="ml-auto text-[12px] text-chrome-muted">{uiText('Hands the thread to the agent')}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {blocked ? (
        <div id={blockedId} className="mt-1.5 text-[12px] text-chrome-muted" data-comment-blocked="">
          {blocked}
        </div>
      ) : null}
      {extra}
      {showButtons ? (
        <div className="mt-1.5 flex items-center justify-end gap-1">
          {assignBox ? <AssignBox box={assignBox} disabled={busy} /> : sendBox ? <SendBox box={sendBox} disabled={busy} target={target} /> : null}
          {value.length >= COUNT_FROM ? (
            <span className={cn(!sendBox && !assignBox && 'mr-auto', 'text-[12px] tabular-nums', over ? 'text-red-600 dark:text-red-400' : 'text-chrome-muted')} aria-live="polite" data-testid="comment-count">
              {over
                ? uiFormat`${(value.length - COMMENT_TEXT_MAX).toLocaleString(dateLocale())} characters too long`
                : uiFormat`${(COMMENT_TEXT_MAX - value.length).toLocaleString(dateLocale())} characters left`}
            </span>
          ) : null}
          <ChromeButton className="h-6 px-2 text-[13px] text-chrome-muted" onMouseDown={event => event.preventDefault()} onClick={onCancel}>
            {uiText('Cancel')}
          </ChromeButton>
          <Tip label={submitLabel} shortcut={`${MOD}↵`} side="bottom">
            <ChromeButton
              square
              aria-label={submitLabel}
              disabled={busy || empty || over || !!blocked}
              onMouseDown={event => event.preventDefault()}
              onClick={submit}
              className="h-6 w-6 rounded-full bg-chrome-accent text-white hover:bg-chrome-accent hover:brightness-110"
            >
              <ArrowUp className="size-3.5" strokeWidth={2.25} />
            </ChromeButton>
          </Tip>
        </div>
      ) : null}
      {sendBox?.checked || target.control.failed ? <TargetNote control={target.control} onModel={target.chooseModel} /> : null}
    </div>
  );
}

/**
 * The "Assign to {who}" box for `who`, the one person a comment being written @mentions (`null`: none, or it goes to
 * the agent). It starts unchecked; the person's own choice lasts while `who` does.
 */
export function useAssignBox(who: string | null): { spec: AssignBoxSpec; reset(): void } | null {
  const [choice, setChoice] = useState<{ who: string; checked: boolean } | null>(null);
  if (who === null) return null;
  const checked = choice?.who === who && choice.checked;
  return { spec: { who, checked, onChange: next => setChoice({ who, checked: next }) }, reset: () => setChoice(null) };
}

/** A person's first letter on their colour (`authorColors`: the same as on their comments in every editor), or the agent's mark. */
export function Initial({ name, agent = false, size = 'sm' }: { name: string; agent?: boolean; size?: 'sm' | 'md' }): ReactNode {
  const box = size === 'md' ? 'size-6 text-[12px]' : 'size-5 text-[11px]';
  const colors = agent ? null : authorColors(name, false);
  return (
    <span
      aria-hidden="true"
      data-author-fill={colors?.fill}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-medium', box, agent ? 'bg-chrome-pressed text-chrome-pressed-fg' : colors ? null : 'bg-chrome-hover text-chrome-fg')}
      style={colors ? { background: colors.fill, color: colors.ink } : undefined}
    >
      {agent ? <Bot className="size-3.5" /> : (name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** "Assign to Ana": the comment, once sent, assigns its thread to the one person it @mentions. */
function AssignBox({ box, disabled }: { box: AssignBoxSpec; disabled: boolean }): ReactNode {
  return (
    <label
      className={cn('mr-auto flex h-6 min-w-0 items-center gap-1.5 text-[12px] text-chrome-muted select-none', disabled ? 'cursor-default' : 'cursor-pointer hover:text-chrome-fg')}
      onMouseDown={event => event.preventDefault()}
      data-assign-box=""
    >
      <input
        type="checkbox"
        className="size-3.5 shrink-0 accent-[var(--color-chrome-accent)]"
        checked={box.checked}
        disabled={disabled}
        onChange={event => box.onChange(event.target.checked)}
      />
      <span className="truncate">{uiFormat`Assign to ${box.who}`}</span>
    </label>
  );
}

/** "Send to agent": while the text @mentions the agent it is checked and locked, and says why. */
function SendBox({ box, disabled, target }: { box: SendBoxSpec; disabled: boolean; target: SendTarget }): ReactNode {
  const { name } = target;
  const choice = target.control.offer !== null && !box.editorsOnly;
  // "Send to {name}", the name a button of its own.
  const around = choice ? aroundName(who => uiFormat`Send to ${who}`) : null;
  const control = (
    <label className={cn(choice ? 'shrink-0' : 'mr-auto min-w-0', 'flex h-6 items-center gap-1.5 text-[12px] text-chrome-muted select-none', box.locked || box.editorsOnly || disabled ? 'cursor-default' : 'cursor-pointer hover:text-chrome-fg')}
      // The text box keeps the focus (a reply box hides its buttons without it).
      onMouseDown={event => event.preventDefault()}
      data-send-to-agent=""
    >
      <input
        type="checkbox"
        className="size-3.5 shrink-0 accent-[var(--color-chrome-accent)]"
        aria-label={around ? uiFormat`Send to ${name}` : undefined}
        checked={box.checked}
        disabled={disabled || box.locked || box.editorsOnly}
        onChange={event => box.onChange(event.target.checked)}
      />
      {around ? around.before && <span className="shrink-0">{around.before}</span> : <span className="truncate">{uiFormat`Send to ${name}`}</span>}
    </label>
  );
  const checkbox =
    box.editorsOnly || box.locked ? (
    <Tip label={box.editorsOnly ? uiFormat`Only people with edit access can send a comment to ${name}.` : uiFormat`Your comment mentions @${name}. Remove the mention to uncheck.`} side="bottom">
      {control}
    </Tip>
  ) : (
    control
  );
  if (!around) return checkbox;
  return (
    <span className="mr-auto flex min-w-0 items-center gap-0.5 text-[12px] text-chrome-muted">
      {checkbox}
      <TargetName control={target.control} name={name} disabled={disabled} onChoose={target.choose} />
      {around.after ? <span className="shrink-0">{around.after}</span> : null}
    </span>
  );
}

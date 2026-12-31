/**
 * The mark by the tabs while the page can't reach its server: that the edits are kept here, then that they are on
 * their way and saved. On a phone, and inside another artifact, it floats over the page's top right corner. What it
 * means opens on hover or a press.
 */
import { Popover } from '@base-ui/react/popover';
import { announce } from '@openartifactsai/editor-kit';
import { watchPopupBack } from '@openartifactsai/ui';
import { Check, CloudOff, CloudUpload } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { inCard } from '../app/embedded.ts';
import { PHONE_QUERY, useMedia } from '../app/media.ts';
import { useDocs } from '../app/store.ts';
import { ChangesButton, useChangesHere } from './ChangesButton.tsx';
import { pillFacts, useConnection } from './connection.ts';
import { cutOff } from './face.ts';
import { useForm } from './form.ts';
import { type PillFacts, type PillForm, pillDetails, pillWords } from './words.ts';

/** How long the page has been cut off before a screen reader hears what that means. */
const SETTLED_MS = 8_000;
const TIP_DELAY_MS = 300;

export function usePillFacts(): PillFacts | null {
  const connection = useConnection();
  return pillFacts(connection, useDocs(state => state.commentable));
}

/** Whether the mark floats over the page: on a phone, and inside another artifact, where the page has no bars. */
const useFloats = (): boolean => useMedia(PHONE_QUERY) || inCard;

export function OfflinePill(): ReactNode {
  return useFloats() ? null : <Mark least={0} />;
}

export function FloatingOfflinePill(): ReactNode {
  if (!useFloats()) return null;
  return (
    <div className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(6px,env(safe-area-inset-top))] z-30 flex max-w-[60%] justify-end empty:hidden">
      <Mark least={1} />
    </div>
  );
}

/** The pill, or once the edits have arrived, what others changed meanwhile. */
function Mark({ least }: { least: PillForm }): ReactNode {
  const facts = usePillFacts();
  const caught = useChangesHere();
  if (caught && (!facts || facts.face === 'synced')) return <ChangesButton caught={caught} synced={facts} least={least} />;
  return facts ? <Pill facts={facts} least={least} /> : null;
}

function Pill({ facts, least }: { facts: PillFacts; least: PillForm }): ReactNode {
  const words = pillWords(facts);
  const { form, words: box } = useForm(words, least);
  const shown = form === 3 ? null : pillWords(facts, form);
  const details = pillDetails(facts).filter(line => line !== words);
  const off = cutOff(facts.face);
  useSpokenDetails(facts, details);
  const Icon = off ? CloudOff : facts.face === 'synced' ? Check : CloudUpload;
  return (
    <Popover.Root>
      <Popover.Trigger
        type="button"
        openOnHover
        delay={TIP_DELAY_MS}
        data-testid="offline-pill"
        data-face={facts.face}
        aria-label={shown === words ? undefined : shown && !words.toLowerCase().includes(shown.toLowerCase()) ? `${shown} · ${words}` : words}
        className="ms-1 flex h-7 min-w-0 shrink items-center gap-1.5 rounded-full border border-chrome-line bg-chrome px-2 text-xs text-chrome-muted outline-none hover:bg-chrome-hover focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Icon aria-hidden className="size-3.5 flex-none" />
        {shown === null ? null : (
          <span ref={box} className="min-w-0 overflow-hidden whitespace-nowrap">
            {shown}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align={least ? 'end' : 'start'} sideOffset={6} collisionPadding={8} className="z-[1000]">
          <Popover.Popup ref={watchPopupBack} aria-label={words} className="max-w-[min(20rem,calc(100vw-16px))] rounded-md bg-fg px-2.5 py-2 text-xs text-surface shadow-popup outline-none">
            {(shown === null || !details.length ? [words, ...details] : details).map(line => (
              <p key={line} className="[&+p]:mt-1">
                {line}
              </p>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Says once, some time into a break, what becomes of the edits (or that nothing new shows). */
function useSpokenDetails(facts: PillFacts, details: readonly string[]): void {
  const due = facts.face === 'reading' || (facts.face === 'kept' && facts.edited);
  const latest = useRef(details);
  latest.current = details;
  useEffect(() => {
    if (!due) return undefined;
    const timer = setTimeout(() => announce(latest.current.join(' ')), SETTLED_MS);
    return () => clearTimeout(timer);
  }, [due]);
}

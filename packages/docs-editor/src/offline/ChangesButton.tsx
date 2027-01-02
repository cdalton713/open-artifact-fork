/** What others changed while the page was cut off: the pill turns into a button that lists it, each change a press away. */
import { announce } from '@openartifactsai/editor-kit';
import { Popover } from '@openartifactsai/ui';
import { Check, History } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useDocs } from '../app/store.ts';
import { followDocLink } from '../selbar/navigate.ts';
import { type CaughtUpTab, changesList, changesTitle, useCaughtUp } from './caught-up.ts';
import type { Changes } from './changes.ts';
import { useForm } from './form.ts';
import { type PillFacts, type PillForm, caughtUpWords, pillDetails } from './words.ts';

/** The changes of the tab the page shows. */
export function useChangesHere(): CaughtUpTab | null {
  const tab = useDocs(state => state.activeTab);
  return useCaughtUp(state => (tab ? (state.tabs[tab] ?? null) : null));
}

const said = new WeakSet<Changes>();

export function ChangesButton({ caught, synced, least }: { caught: CaughtUpTab; synced: PillFacts | null; least: PillForm }): ReactNode {
  const { changes, names } = caught;
  const tab = useDocs(state => state.activeTab);
  const title = changesTitle(names);
  const full = caughtUpWords(title, synced, 0)!;
  const { form, words: box } = useForm(full, least);
  const words = caughtUpWords(title, synced, form);
  const { rows, below } = changesList(changes);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (said.has(changes)) return;
    said.add(changes);
    announce(title);
  }, [changes, title]);
  useEffect(() => {
    useCaughtUp.setState({ open });
    return () => useCaughtUp.setState({ open: false });
  }, [open]);
  return (
    <Popover
      side="bottom"
      align={least ? 'end' : 'start'}
      open={open}
      onOpenChange={setOpen}
      initialFocus={by => by === 'keyboard'}
      className="flex max-w-[min(22rem,calc(100vw-16px))] flex-col p-1 text-xs"
      trigger={
        <button
          type="button"
          data-testid="offline-pill"
          data-face={synced ? 'synced' : 'changes'}
          aria-label={words?.includes(title) ? undefined : [words, title].filter(Boolean).join(' · ')}
          className="ms-1 flex h-7 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-xs text-accent outline-none hover:bg-chrome-hover focus-visible:ring-2 focus-visible:ring-accent"
        >
          {synced && !form ? null : synced && form < 3 ? <Check aria-hidden className="size-3.5 flex-none" /> : <History aria-hidden className="size-3.5 flex-none" />}
          {words === null ? null : (
            <span ref={box} className="min-w-0 overflow-hidden whitespace-nowrap">
              {words}
            </span>
          )}
          {synced && !form ? <Check aria-hidden className="size-3.5 flex-none" /> : null}
        </button>
      }
    >
      <div role="group" aria-label={title} data-testid="offline-changes">
        {rows.length && words?.includes(title) ? null : <p className="px-2 py-1 text-fg-muted">{title}</p>}
        {rows.length ? (
          <ul>
            {rows.map(({ block, words }, index) => (
              <li key={index}>
                {block && tab ? (
                  <button
                    type="button"
                    className="w-full rounded-md px-2 py-1 text-start leading-5 wrap-anywhere outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => {
                      setOpen(false);
                      followDocLink(`#${tab}.${block}`);
                    }}
                  >
                    {words}
                  </button>
                ) : (
                  <p className="px-2 py-1 leading-5 wrap-anywhere">{words}</p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {[...below, ...(synced ? pillDetails(synced) : [])].map(line => (
          <p key={line} className="px-2 py-1 text-fg-muted">
            {line}
          </p>
        ))}
      </div>
    </Popover>
  );
}
